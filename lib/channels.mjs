import { decrypt, encrypt, randomId, safeEqual } from './security.mjs';
import { command, getJson, listJson, putJson } from './store.mjs';

const index = 'channels';
const channelKey = id => `channel:${id}`;
function appUrl(path) {
  if (!process.env.APP_URL) throw new Error('APP_URL is not configured');
  return new URL(path, process.env.APP_URL).toString();
}

export async function channels() {
  return (await listJson(index, 'channel:')).map(publicChannel);
}
export function publicChannel(item) {
  const { secret, ...rest } = item;
  return { ...rest, connected: Boolean(secret) && item.enabled !== false };
}
export async function getChannel(id) { return getJson(channelKey(id)); }
export async function saveChannel(item) {
  await putJson(channelKey(item.id), item);
  await command('SADD', index, item.id);
  return publicChannel(item);
}
export async function disableChannel(id) {
  const item = await getChannel(id);
  if (!item) return null;
  item.enabled = false;
  item.mode = 'shadow';
  item.secret = null;
  await saveChannel(item);
  return publicChannel(item);
}

async function telegramCall(token, method, data = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(`Telegram ${method}: ${result.description || response.status}`);
  return result.result;
}

export async function sendTelegramDirect(channel, chatId, text) {
  if (channel?.type !== 'telegram' || !channel.enabled || !channel.secret) throw new Error('Telegram alert bot is disconnected');
  return telegramCall(decrypt(channel.secret).token, 'sendMessage', { chat_id: chatId, text });
}

export async function getTelegramBusinessConnection(channel) {
  if (channel?.type !== 'telegram' || !channel.enabled || !channel.secret || !channel.businessConnectionId) {
    throw new Error('Telegram Business connection is unavailable');
  }
  return telegramCall(decrypt(channel.secret).token, 'getBusinessConnection', {
    business_connection_id: channel.businessConnectionId,
  });
}

export async function connectTelegram(token, name, businessOnly = true) {
  let appBase;
  try { appBase = new URL(process.env.APP_URL); } catch { throw new Error('APP_URL must be a valid HTTPS URL before connecting Telegram'); }
  if (appBase.protocol !== 'https:') throw new Error('APP_URL must be HTTPS before connecting Telegram');
  const bot = await telegramCall(token, 'getMe');
  const id = randomId();
  const webhookSecret = randomId();
  await telegramCall(token, 'setWebhook', {
    url: appUrl('/api/webhooks/telegram/' + id),
    secret_token: webhookSecret,
    allowed_updates: ['message', 'business_connection', 'business_message'],
    drop_pending_updates: false,
  });
  return saveChannel({ id, type: 'telegram', name: name || `@${bot.username}`, identity: bot.username,
    businessOnly: Boolean(businessOnly), businessEnabled: false,
    enabled: true, mode: 'shadow', createdAt: new Date().toISOString(),
    secret: encrypt({ token, webhookSecret }) });
}

export async function connectWhatsapp({ name, phoneNumberId, accessToken }) {
  if (!/^\d+$/.test(String(phoneNumberId))) throw new Error('Phone number ID must be numeric');
  if (!process.env.WHATSAPP_APP_SECRET) throw new Error('WHATSAPP_APP_SECRET must be set on the server');
  if (!process.env.WHATSAPP_VERIFY_TOKEN) throw new Error('WHATSAPP_VERIFY_TOKEN must be set on the server');
  if (!accessToken) throw new Error('WhatsApp Cloud API token is required');
  const version = process.env.WHATSAPP_GRAPH_VERSION || 'v23.0';
  const verified = await fetch('https://graph.facebook.com/' + version + '/' + phoneNumberId + '?fields=display_phone_number,verified_name', {
    headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(15000),
  });
  if (!verified.ok) throw new Error('WhatsApp credentials could not be verified (' + verified.status + ')');
  const id = randomId();
  return saveChannel({ id, type: 'whatsapp', name: name || 'WhatsApp Business', identity: String(phoneNumberId),
    enabled: true, mode: 'shadow', createdAt: new Date().toISOString(),
    secret: encrypt({ accessToken }) });
}

export async function findWhatsApp(phoneNumberId) {
  const all = await listJson(index, 'channel:');
  return all.find(c => c.type === 'whatsapp' && c.enabled && c.identity === String(phoneNumberId));
}

export async function sendNative(channel, conversation, text) {
  if (!channel?.enabled || !channel.secret) throw new Error('Channel is disconnected');
  if (typeof text !== 'string' || !text.trim() || text.length > 1500) throw new Error('Reply must be 1–1500 characters');
  const secret = decrypt(channel.secret);
  if (channel.type === 'telegram') {
    if (channel.businessOnly && (!channel.businessEnabled || !conversation.businessConnectionId)) {
      throw new Error('Telegram Business connection with reply permission is not active');
    }
    if (conversation.businessConnectionId && Date.now() - new Date(conversation.lastInboundAt).getTime() > 24 * 3600000) {
      throw new Error('Telegram Business reply window has ended; reply in Telegram manually');
    }
    return telegramCall(secret.token, 'sendMessage', {
      ...(conversation.businessConnectionId ? { business_connection_id: conversation.businessConnectionId } : {}),
      chat_id: conversation.externalId, text: text.trim(),
    });
  }
  if (channel.type === 'whatsapp') {
    if (Date.now() - new Date(conversation.lastInboundAt).getTime() > 24 * 3600000) {
      throw new Error('WhatsApp 24-hour customer-service window has ended; use an approved template in WhatsApp Manager');
    }
    const version = process.env.WHATSAPP_GRAPH_VERSION || 'v23.0';
    const response = await fetch(`https://graph.facebook.com/${version}/${channel.identity}/messages`, {
      method: 'POST', headers: { Authorization: `Bearer ${secret.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: conversation.externalId, type: 'text', text: { body: text.trim() } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`WhatsApp send failed (${response.status})`);
    return response.json();
  }
  if (channel.type === 'gmail') return sendGmailReply(channel, conversation, text);
  throw new Error('Unsupported channel');
}

export function gmailAuthUrl(state) {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  if (!clientId) throw new Error('GOOGLE_CLIENT_ID is not configured');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', appUrl('/api/oauth/google/callback'));
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('scope', 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send');
  url.searchParams.set('state', state);
  return url.toString();
}

export async function finishGmailOAuth(code) {
  const form = new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET,
    redirect_uri: appUrl('/api/oauth/google/callback'), grant_type: 'authorization_code' });
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
  const result = await response.json();
  if (!response.ok || !result.refresh_token) throw new Error('Google did not return an offline refresh token');
  const profile = await gmailRequest(result.access_token, 'profile');
  const id = randomId();
  return saveChannel({ id, type: 'gmail', name: profile.emailAddress, identity: profile.emailAddress,
    enabled: true, mode: 'shadow', createdAt: new Date().toISOString(),
    secret: encrypt({ refreshToken: result.refresh_token }) });
}

async function gmailToken(channel) {
  const refreshToken = decrypt(channel.secret).refreshToken;
  const form = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID,
    client_secret: process.env.GOOGLE_CLIENT_SECRET, refresh_token: refreshToken, grant_type: 'refresh_token' });
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: form, signal: AbortSignal.timeout(15000) });
  const result = await response.json();
  if (!response.ok) throw new Error(`Google token refresh failed (${response.status})`);
  return result.access_token;
}
async function gmailRequest(token, path, options = {}) {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    ...options, headers: { Authorization: `Bearer ${token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Gmail API failed (${response.status})`);
  return response.json();
}
export async function fetchGmailInbox(channel, max = 15) {
  const token = await gmailToken(channel);
  const list = await gmailRequest(token, `messages?q=${encodeURIComponent('in:inbox newer_than:7d -category:promotions -category:social')}&maxResults=${max}`);
  const messages = [];
  for (const item of list.messages || []) {
    const full = await gmailRequest(token, `messages/${item.id}?format=full`);
    const h = Object.fromEntries((full.payload?.headers || []).map(x => [x.name.toLowerCase(), x.value]));
    if (!h.from || !h['message-id'] || h['list-id'] || /bulk|list|junk/i.test(h.precedence || '') || /auto-replied|auto-generated/i.test(h['auto-submitted'] || '')) continue;
    messages.push({ id: full.id, threadId: full.threadId, from: h.from, subject: h.subject || '(no subject)',
      rfcMessageId: h['message-id'], references: h.references || '',
      text: decodeGmailBody(full.payload) || full.snippet || '', timestamp: Number(full.internalDate) || Date.now() });
  }
  return messages;
}
function decodeGmailBody(part) {
  if (part?.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 6000);
  for (const child of part?.parts || []) { const value = decodeGmailBody(child); if (value) return value; }
  return '';
}
function address(from) {
  const match = String(from).match(/<([^<>\s]+@[^<>\s]+)>/) || String(from).match(/\b([^\s<>]+@[^\s<>]+)\b/);
  return match?.[1] || null;
}
export async function sendGmailReply(channel, conversation, text) {
  const token = await gmailToken(channel);
  const to = address(conversation.externalId);
  if (!to || /[\r\n]/.test(to)) throw new Error('Invalid email recipient');
  const subject = String(conversation.subject || '').replace(/[\r\n]/g, ' ').slice(0, 180);
  const original = String(conversation.rfcMessageId || '').replace(/[\r\n]/g, '');
  const lines = [`From: ${channel.identity}`, `To: ${to}`, `Subject: ${/^re:/i.test(subject) ? subject : `Re: ${subject}`}`,
    ...(original ? [`In-Reply-To: ${original}`, `References: ${original}`] : []),
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', text.trim()];
  return gmailRequest(token, 'messages/send', { method: 'POST', body: JSON.stringify({ threadId: conversation.threadId,
    raw: Buffer.from(lines.join('\r\n')).toString('base64url') }) });
}

export function verifyTelegramSecret(channel, header) {
  return channel?.secret && safeEqual(decrypt(channel.secret).webhookSecret, header);
}

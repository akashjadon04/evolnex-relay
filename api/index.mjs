import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assertSameOrigin, decrypt, getCookie, makeSession, passwordMatches, randomId, safeEqual, validSession } from '../lib/security.mjs';
import { command, getJson } from '../lib/store.mjs';
import { channels, connectTelegram, connectWhatsapp, disableChannel, fetchGmailInbox,
  findWhatsApp, finishGmailOAuth, getChannel, getTelegramBusinessConnection, gmailAuthUrl, publicChannel, saveChannel,
  verifyTelegramSecret } from '../lib/channels.mjs';
import { deleteConversation, drainPendingTelegram, getConversation, getKnowledge, getMessages, humanReply, ingestInbound,
  listConversations, listEvents, markConversationRead, noteOwnerReply, setConversationStatus, setKnowledge } from '../lib/engine.mjs';
import { consumeOwnerLinkMessage, createOwnerLinkCode, notificationStatus, sendOwnerTestAlert } from '../lib/notifications.mjs';
import { addMeetingSlot, listMeetingSlots, removeMeetingSlot } from '../lib/meetings.mjs';
import { getAvailability, setAvailability } from '../lib/availability.mjs';

function json(res, status, value) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}
async function rawBody(req) {
  // For signed webhooks the raw stream is essential; never reconstruct signed JSON.
  let body = '';
  for await (const chunk of req) {
    body += chunk.toString();
    if (body.length > 1024 * 1024) throw Object.assign(new Error('Payload too large'), { status: 413 });
  }
  return body;
}
async function body(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  const raw = await rawBody(req);
  try { return raw ? JSON.parse(raw) : {}; }
  catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}
function requireAdmin(req) {
  if (!validSession(getCookie(req, 'evolnex_session'))) throw Object.assign(new Error('Sign in required'), { status: 401 });
}
function pathOf(req) {
  const url = new URL(req.url, process.env.APP_URL || 'http://localhost:3000');
  const rewritten = url.searchParams.get('route') || req.query?.route;
  return rewritten ? `/api/${rewritten}` : url.pathname.replace(/\.mjs$/, '');
}
function safeUrl(path) { return new URL(path, process.env.APP_URL).toString(); }
function verifyMeta(raw, signature) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(String(signature || ''))) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(`sha256=${expected}`, signature);
}
function fromAddress(raw) { return String(raw).match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] || String(raw).match(/([^\s<>]+@[^\s<>]+)/)?.[1] || raw; }

async function syncGmail() {
  const active = (await channels()).filter(c => c.type === 'gmail' && c.enabled);
  let count = 0;
  for (const publicItem of active) {
    const channel = await getChannel(publicItem.id);
    const messages = await fetchGmailInbox(channel, 20);
    for (const item of messages) {
      // Automated, bulk and self-sent mail must not be treated as a customer conversation.
      const sender = fromAddress(item.from);
      if (sender.toLowerCase() === channel.identity.toLowerCase() || /no-?reply|mailer-daemon/i.test(sender)) continue;
      const result = await ingestInbound({ channelId: channel.id, externalId: item.from,
        externalMessageId: item.id, text: item.text, displayName: item.from,
        at: new Date(item.timestamp).toISOString(), subject: item.subject,
        threadId: item.threadId, rfcMessageId: item.rfcMessageId });
      if (!result.ignored) count++;
    }
  }
  return { scannedAccounts: active.length, newMessages: count };
}

export default async function handler(req, res) {
  const path = pathOf(req);
  const method = req.method || 'GET';
  try {
    if (path === '/api/health') return json(res, 200, { ok: true, storageConfigured: Boolean(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL),
      aiConfigured: Boolean(process.env.OPENROUTER_API_KEY || process.env.GROQ_API_KEY || (process.env.VERCEL && !process.env.DISABLE_AI)), cloud: Boolean(process.env.VERCEL) });

    if (path === '/api/private/workspace' && method === 'GET') {
      if (!validSession(getCookie(req, 'evolnex_session'))) {
        res.statusCode = 302;
        const caseId = new URL(req.url, process.env.APP_URL || 'http://localhost:3000').searchParams.get('case');
        res.setHeader('Location', caseId && /^[a-f0-9]{32}$/.test(caseId) ? `/?case=${caseId}` : '/');
        res.setHeader('Cache-Control', 'no-store');
        return res.end();
      }
      const html = await readFile(new URL('../private/workspace.html', import.meta.url), 'utf8');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
      res.setHeader('X-Frame-Options', 'DENY');
      return res.end(html);
    }

    if (path.startsWith('/api/webhooks/telegram/') && method === 'POST') {
      const channel = await getChannel(path.split('/').pop());
      if (!channel?.enabled || channel.type !== 'telegram' || !verifyTelegramSecret(channel, req.headers['x-telegram-bot-api-secret-token'])) return json(res, 403, { error: 'Forbidden' });
      const update = await body(req);
      if (update.business_connection) {
        const connection = update.business_connection;
        channel.businessEnabled = Boolean(connection.is_enabled && connection.rights?.can_reply);
        channel.businessConnectionId = channel.businessEnabled ? connection.id : null;
        channel.businessOwnerId = channel.businessEnabled ? String(connection.user?.id || '') : null;
        await saveChannel(channel);
      }
      const message = update.business_message || update.message;
      if (update.message && await consumeOwnerLinkMessage(channel, update.message)) return json(res, 200, { ok: true });
      // Telegram also forwards messages written by the Business account owner. They are
      // not customer enquiries; treating them as inbound can cause self-reply loops.
      if (update.business_message && channel.businessEnabled && !channel.businessOwnerId) {
        const connection = await getTelegramBusinessConnection(channel);
        channel.businessOwnerId = String(connection.user?.id || '');
        if (!channel.businessOwnerId) throw new Error('Business account owner could not be verified');
        await saveChannel(channel);
      }
      if (update.business_message && channel.businessEnabled && message?.chat?.id &&
          message.business_connection_id === channel.businessConnectionId &&
          String(message.from?.id || '') === channel.businessOwnerId) {
        // Telegram's own away/greeting and scheduled messages are not proof
        // that Akash is online. Only a message he actually wrote can pause
        // the assistant globally.
        if (message.is_from_offline) return json(res, 200, { ok: true });
        await noteOwnerReply(channel.id, String(message.chat.id));
        return json(res, 200, { ok: true });
      }
      const permittedBusinessMessage = Boolean(update.business_message && channel.businessEnabled &&
        message?.business_connection_id === channel.businessConnectionId &&
        message.from?.id &&
        String(message.from?.id || '') !== channel.businessOwnerId);
      const permittedDirectMessage = Boolean(update.message && !channel.businessOnly && message.chat?.type === 'private');
      if (message?.chat?.id && !message.from?.is_bot && (permittedBusinessMessage || permittedDirectMessage)) {
        await ingestInbound({ channelId: channel.id, externalId: String(message.chat.id),
          externalMessageId: String(update.update_id), text: message.text || message.caption || '',
          displayName: [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || 'Telegram customer',
          businessConnectionId: message.business_connection_id || null,
          at: new Date((message.date || Date.now() / 1000) * 1000).toISOString() });
      }
      return json(res, 200, { ok: true });
    }
    if (path === '/api/webhooks/whatsapp' && method === 'GET') {
      const url = new URL(req.url, process.env.APP_URL);
      if (process.env.WHATSAPP_VERIFY_TOKEN && url.searchParams.get('hub.mode') === 'subscribe' && safeEqual(url.searchParams.get('hub.verify_token'), process.env.WHATSAPP_VERIFY_TOKEN)) {
        res.statusCode = 200; return res.end(url.searchParams.get('hub.challenge') || '');
      }
      return json(res, 403, { error: 'Forbidden' });
    }
    if (path === '/api/webhooks/whatsapp' && method === 'POST') {
      const raw = await rawBody(req);
      if (!verifyMeta(raw, req.headers['x-hub-signature-256'])) return json(res, 403, { error: 'Forbidden' });
      const payload = JSON.parse(raw);
      for (const entry of payload.entry || []) for (const change of entry.changes || []) {
        const value = change.value || {};
        const channel = await findWhatsApp(value.metadata?.phone_number_id);
        if (!channel) continue;
        for (const message of value.messages || []) {
          const contact = value.contacts?.find(x => x.wa_id === message.from);
          await ingestInbound({ channelId: channel.id, externalId: message.from,
            externalMessageId: message.id, text: message.text?.body || '',
            displayName: contact?.profile?.name || message.from,
            at: new Date(Number(message.timestamp || Date.now() / 1000) * 1000).toISOString() });
        }
      }
      return json(res, 200, { ok: true });
    }
    if (path === '/api/cron/gmail' && method === 'GET') {
      if (!process.env.CRON_SECRET || !safeEqual(req.headers.authorization, `Bearer ${process.env.CRON_SECRET}`)) return json(res, 401, { error: 'Unauthorized' });
      return json(res, 200, await syncGmail());
    }
    if (path === '/api/oauth/google/callback' && method === 'GET') {
      const url = new URL(req.url, process.env.APP_URL);
      const state = url.searchParams.get('state');
      if (!state || !await command('GET', `oauth:${state}`)) return json(res, 403, { error: 'OAuth state invalid or expired' });
      await command('DEL', `oauth:${state}`);
      if (url.searchParams.get('error')) throw new Error(`Google authorization: ${url.searchParams.get('error')}`);
      await finishGmailOAuth(url.searchParams.get('code'));
      res.statusCode = 302; res.setHeader('Location', safeUrl('/?connected=gmail')); return res.end();
    }

    if (path === '/api/login' && method === 'POST') {
      assertSameOrigin(req);
      const input = await body(req);
      if (!passwordMatches(input.password)) return json(res, 401, { error: 'Wrong password' });
      res.setHeader('Set-Cookie', `evolnex_session=${makeSession()}; HttpOnly; ${process.env.LOCAL_DEV === '1' ? '' : 'Secure; '}SameSite=Lax; Path=/; Max-Age=43200`);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/logout' && method === 'POST') {
      assertSameOrigin(req);
      res.setHeader('Set-Cookie', `evolnex_session=; HttpOnly; ${process.env.LOCAL_DEV === '1' ? '' : 'Secure; '}SameSite=Lax; Path=/; Max-Age=0`);
      return json(res, 200, { ok: true });
    }
    requireAdmin(req);
    if (!['GET', 'HEAD'].includes(method)) assertSameOrigin(req);
    if (path === '/api/session' && method === 'GET') return json(res, 200, { ok: true });
    if (path === '/api/state' && method === 'GET') return json(res, 200, {
      channels: await channels(), conversations: await listConversations(), events: await listEvents(),
      knowledge: await getKnowledge(), aiConfigured: Boolean(process.env.GROQ_API_KEY),
      gmailOAuthConfigured: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      cloud: Boolean(process.env.VERCEL), storageConfigured: Boolean(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL),
      notificationOwner: await notificationStatus(),
      availability: await getAvailability(),
      meetings: await listMeetingSlots(),
    });
    if (path === '/api/availability' && method === 'POST') {
      const input = await body(req);
      const availability = await setAvailability(input.mode);
      const recovery = availability.mode === 'away' ? await drainPendingTelegram() : null;
      return json(res, 200, { availability, recovery });
    }
    if (path === '/api/meetings/slots' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { slot: await addMeetingSlot(input.startsAt) });
    }
    if (path.startsWith('/api/meetings/slots/') && method === 'DELETE') {
      return json(res, 200, await removeMeetingSlot(path.split('/').pop()));
    }
    if (path === '/api/notifications/telegram/link-code' && method === 'POST') {
      const input = await body(req);
      const active = (await channels()).find(c => c.type === 'telegram' && c.enabled && (!input.channelId || c.id === input.channelId));
      if (!active) throw new Error('Add a Telegram bot first');
      return json(res, 200, await createOwnerLinkCode(active.id));
    }
    if (path === '/api/notifications/telegram/test' && method === 'POST') {
      return json(res, 200, await sendOwnerTestAlert());
    }
    if (path.startsWith('/api/conversations/') && method === 'GET') {
      const id = path.split('/').pop();
      const item = await getConversation(id);
      return item ? json(res, 200, { conversation: item, messages: await getMessages(id) }) : json(res, 404, { error: 'Not found' });
    }
    if (path.startsWith('/api/conversations/') && path.endsWith('/read') && method === 'POST') {
      const id = path.split('/').at(-2);
      return json(res, 200, { conversation: await markConversationRead(id) });
    }
    if (path.startsWith('/api/conversations/') && method === 'DELETE') {
      return json(res, 200, await deleteConversation(path.split('/').pop()));
    }
    if (path === '/api/reply' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { conversation: await humanReply(input.conversationId, String(input.text || '')) });
    }
    if (path === '/api/status' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { conversation: await setConversationStatus(input.conversationId, input.status) });
    }
    if (path === '/api/knowledge' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { knowledge: await setKnowledge(Array.isArray(input.items) ? input.items : []) });
    }
    if (path === '/api/channels/telegram' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { channel: await connectTelegram(String(input.token || ''), String(input.name || ''), input.businessOnly !== false) });
    }
    if (path === '/api/channels/whatsapp' && method === 'POST') {
      const input = await body(req);
      return json(res, 200, { channel: await connectWhatsapp(input) });
    }
    if (path === '/api/channels/gmail/start' && method === 'GET') {
      const state = randomId();
      await command('SET', `oauth:${state}`, '1', 'EX', 600);
      res.statusCode = 302; res.setHeader('Location', gmailAuthUrl(state)); return res.end();
    }
    if (path === '/api/channels/mode' && method === 'POST') {
      const input = await body(req);
      const channel = await getChannel(input.id);
      if (!channel || !channel.enabled) throw Object.assign(new Error('Channel not found'), { status: 404 });
      if (!['shadow', 'draft', 'auto_faq'].includes(input.mode)) throw new Error('Invalid mode');
      if (input.mode === 'auto_faq' && channel.type === 'gmail') throw new Error('Automatic Gmail replies are not enabled; use reviewed drafts and human send');
      if (input.mode === 'auto_faq' && channel.type === 'telegram' && channel.businessOnly && !channel.businessEnabled) {
        throw new Error('Connect Telegram Business with reply permission before enabling automatic answers');
      }
      if (input.mode === 'auto_faq' && !(await getKnowledge()).some(x => x.approved)) {
        throw new Error('At least one owner-approved answer is required for automatic FAQ replies');
      }
      channel.mode = input.mode;
      return json(res, 200, { channel: await saveChannel(channel) });
    }
    if (path.startsWith('/api/channels/') && method === 'DELETE') {
      const id = path.split('/').pop();
      const channel = await getChannel(id);
      if (!channel) return json(res, 404, { error: 'Not found' });
      if (channel.type === 'telegram') {
        try {
          const token = decrypt(channel.secret).token;
          await fetch(`https://api.telegram.org/bot${token}/deleteWebhook`, { method: 'POST', signal: AbortSignal.timeout(10000) });
        } catch { /* Disable locally even if remote bot is unavailable. */ }
      }
      return json(res, 200, { channel: await disableChannel(id) });
    }
    if (path === '/api/gmail/sync' && method === 'POST') return json(res, 200, await syncGmail());
    return json(res, 404, { error: 'Not found' });
  } catch (error) {
    // Do not leak tokens or upstream response bodies to clients.
    return json(res, error.status || 400, { error: String(error.message || 'Request failed').slice(0, 200) });
  }
}

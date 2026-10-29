import { createHash } from 'node:crypto';
import { getChannel, sendTelegramDirect } from './channels.mjs';
import { randomId, safeEqual } from './security.mjs';
import { command, getJson, putJson } from './store.mjs';

const ownerKey = 'notification-owner';
const hash = value => createHash('sha256').update(String(value)).digest('hex');

export async function notificationStatus() {
  const owner = await getJson(ownerKey);
  if (!owner) return { linked: false };
  const channel = await getChannel(owner.channelId);
  return { linked: Boolean(channel?.enabled && channel.secret), username: owner.username || null,
    linkedAt: owner.linkedAt, channelId: owner.channelId };
}

export async function createOwnerLinkCode(channelId) {
  const channel = await getChannel(channelId);
  if (channel?.type !== 'telegram' || !channel.enabled || !channel.secret) throw new Error('Active Telegram bot required');
  const code = randomId();
  await command('SET', `notification-link:${channelId}`, hash(code), 'EX', 600);
  return { code, botUsername: channel.identity, expiresMinutes: 10 };
}

export async function consumeOwnerLinkMessage(channel, message) {
  const match = String(message?.text || '').trim().match(/^\/link\s+([a-f0-9]{32})$/i);
  if (!match || message?.chat?.type !== 'private' || !message.from?.id ||
      String(message.chat.id) !== String(message.from.id)) return false;
  const stored = await command('GET', `notification-link:${channel.id}`);
  if (!stored || !safeEqual(stored, hash(match[1]))) return false;
  await command('DEL', `notification-link:${channel.id}`);
  await putJson(ownerKey, { channelId: channel.id, chatId: String(message.chat.id),
    userId: String(message.from.id), username: String(message.from.username || '').slice(0, 80),
    linkedAt: new Date().toISOString() });
  await sendTelegramDirect(channel, message.chat.id,
    'Evolnex Relay owner alerts are linked. Only review-needed alerts will be sent here; customer messages stay in the protected Relay workspace.');
  return true;
}

export async function notifyOwner(conversation) {
  const owner = await getJson(ownerKey);
  if (!owner) return false;
  const bot = await getChannel(owner.channelId);
  if (bot?.type !== 'telegram' || !bot.enabled || !bot.secret) return false;
  // A direct request for Akash must not be suppressed by an earlier generic alert.
  const cooldownKind = conversation.reason || 'review';
  const cooldownKey = `notification-cooldown:${conversation.id}:${cooldownKind}`;
  if (!await command('SET', cooldownKey, '1', 'NX', 'EX', 300)) return true;
  const reason = conversation.reason === 'sensitive_request' ? 'Sensitive request - you must decide' :
    conversation.reason === 'requested_human' ? 'Customer requested a person' :
    conversation.reason === 'owner_available' ? 'New enquiry while you are available; Relay has not replied' :
    conversation.reason === 'ai_unavailable' ? 'No reliable answer available' : 'Answer needs review';
  const name = String(conversation.displayName || 'Customer').replace(/[\r\n]/g, ' ').slice(0, 80);
  const base = process.env.APP_URL || 'https://evolnex-relay.vercel.app/';
  const caseUrl = new URL('/workspace', base);
  caseUrl.searchParams.set('case', conversation.id);
  const text = `Evolnex Relay: review needed\nChat: ${name} (${conversation.channelType})\nReason: ${reason}\nOpen this chat: ${caseUrl}`;
  try { await sendTelegramDirect(bot, owner.chatId, text); return true; }
  catch (error) { await command('DEL', cooldownKey); throw error; }
}

export async function sendOwnerTestAlert() {
  const owner = await getJson(ownerKey);
  if (!owner) throw new Error('Owner alerts are not linked');
  const bot = await getChannel(owner.channelId);
  await sendTelegramDirect(bot, owner.chatId, 'Evolnex Relay test alert. Owner notifications are working from the cloud.');
  return { sent: true };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { randomBytes, scryptSync } from 'node:crypto';
import handler from '../api/index.mjs';
import { encrypt } from '../lib/security.mjs';
import { saveChannel } from '../lib/channels.mjs';
import { getAvailability, setAvailability } from '../lib/availability.mjs';

process.env.LOCAL_DEV = '1';
process.env.APP_URL = 'http://localhost:4199';
process.env.MASTER_KEY = randomBytes(32).toString('base64');
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
const salt = randomBytes(16).toString('hex');
process.env.ADMIN_PASSWORD_HASH = `${salt}:${scryptSync('test-password', salt, 64).toString('hex')}`;

async function request(method, path, input, headers = {}) {
  const raw = input == null ? '' : JSON.stringify(input);
  const req = Readable.from(raw ? [raw] : []);
  req.method = method; req.url = path; req.headers = { ...headers };
  const response = { statusCode: 200, headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
    end(value = '') { this.body = value; } };
  await handler(req, response);
  return { status: response.statusCode, headers: response.headers,
    body: response.headers['content-type']?.includes('json') ? JSON.parse(response.body) : response.body };
}

test('private state requires authentication and login checks origin', async () => {
  assert.equal((await request('GET', '/api/state')).status, 401);
  assert.equal((await request('POST', '/api/login', { password: 'test-password' })).status, 403);
  assert.equal((await request('POST', '/api/login', { password: 'wrong' }, { origin: process.env.APP_URL })).status, 401);
});

test('workspace HTML is served only after password sign-in', async () => {
  const anonymous = await request('GET', '/api/private/workspace');
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.location, '/');
  assert.equal((await request('GET', '/api/session')).status, 401);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const authorised = await request('GET', '/api/private/workspace', null, { cookie });
  assert.equal(authorised.status, 200);
  assert.match(authorised.headers['content-type'], /^text\/html/);
  assert.match(authorised.body, /Relay Workspace/);
  assert.equal((await request('GET', '/api/session', null, { cookie })).status, 200);
});

test('Away control is authenticated and protected from cross-site changes', async () => {
  assert.equal((await request('POST', '/api/availability', { mode: 'away' })).status, 401);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const cookie = login.headers['set-cookie'].split(';')[0];
  assert.equal((await request('POST', '/api/availability', { mode: 'away' }, { cookie })).status, 403);
  const changed = await request('POST', '/api/availability', { mode: 'away' }, { cookie, origin: process.env.APP_URL });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.availability.mode, 'away');
  assert.equal((await request('GET', '/api/state', null, { cookie })).body.availability.mode, 'away');
  await request('POST', '/api/availability', { mode: 'available' }, { cookie, origin: process.env.APP_URL });
});

test('Telegram webhook verifies secret, stores one actual inbound event and deduplicates', async () => {
  await saveChannel({ id: 'tg-api-test', type: 'telegram', name: 'Test Bot', identity: 'testbot',
    businessOnly: true, enabled: true, mode: 'shadow', secret: encrypt({ token: 'test', webhookSecret: 'unit-secret' }) });
  const update = { update_id: 190, business_message: { chat: { id: 555 }, message_id: 55,
    date: Math.floor(Date.now() / 1000), business_connection_id: 'business-1',
    from: { id: 555, first_name: 'Nina' }, text: 'Hello, can someone help?' } };
  const path = '/api/webhooks/telegram/tg-api-test';
  assert.equal((await request('POST', path, update)).status, 403);
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'wrong' })).status, 403);
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'unit-secret' })).status, 200);
  assert.equal((await request('POST', path, { update_id: 189, business_connection: { id: 'business-1', is_enabled: true,
    user: { id: 777, first_name: 'Owner' }, rights: { can_reply: true } } }, { 'x-telegram-bot-api-secret-token': 'unit-secret' })).status, 200);
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'unit-secret' })).status, 200);
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'unit-secret' })).status, 200);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const state = await request('GET', '/api/state', null, { cookie });
  assert.equal(state.status, 200);
  assert.equal(state.body.conversations.length, 1);
  assert.equal(state.body.conversations[0].displayName, 'Nina');
  const id = state.body.conversations[0].id;
  const conversation = await request('GET', `/api/conversations/${id}`, null, { cookie });
  assert.equal(conversation.body.messages.length, 1);
  assert.equal(conversation.body.messages[0].text, update.business_message.text);
});

test('Telegram Business owner messages cannot become customer conversations', async () => {
  await setAvailability('away');
  const path = '/api/webhooks/telegram/tg-api-test';
  const header = { 'x-telegram-bot-api-secret-token': 'unit-secret' };
  const result = await request('POST', path, { update_id: 191, business_message: {
    chat: { id: 555, type: 'private' }, from: { id: 777, first_name: 'Owner' },
    business_connection_id: 'business-1', text: 'My own outgoing message',
    date: Math.floor(Date.now() / 1000) } }, header);
  assert.equal(result.status, 200);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const state = await request('GET', '/api/state', null, { cookie: login.headers['set-cookie'].split(';')[0] });
  assert.equal(state.body.conversations.some(c => c.displayName === 'Owner'), false);
  assert.equal(state.body.conversations.find(c => c.displayName === 'Nina').status, 'human_active');
  assert.equal(state.body.conversations.find(c => c.displayName === 'Nina').reason, 'owner_replied_in_telegram');
  assert.equal((await getAvailability()).mode, 'available');
});

test('Telegram-sent away messages never count as owner activity', async () => {
  await setAvailability('away');
  const result = await request('POST', '/api/webhooks/telegram/tg-api-test', {
    update_id: 192, business_message: {
      chat: { id: 555, type: 'private' }, from: { id: 777, first_name: 'Owner' },
      business_connection_id: 'business-1', is_from_offline: true,
      text: 'Telegram automatic away reply', date: Math.floor(Date.now() / 1000),
    },
  }, { 'x-telegram-bot-api-secret-token': 'unit-secret' });
  assert.equal(result.status, 200);
  assert.equal((await getAvailability()).mode, 'away');
});

test('Business-only Telegram ignores ordinary bot chats and messages from other connections', async () => {
  const path = '/api/webhooks/telegram/tg-api-test';
  const headers = { 'x-telegram-bot-api-secret-token': 'unit-secret' };
  await request('POST', path, { update_id: 800, message: { chat: { id: 888, type: 'private' },
    from: { first_name: 'Unrelated' }, text: 'hello' } }, headers);
  await request('POST', path, { update_id: 801, business_message: { chat: { id: 889 },
    from: { first_name: 'Other connection' }, business_connection_id: 'not-ours', text: 'hello' } }, headers);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const state = await request('GET', '/api/state', null, { cookie: login.headers['set-cookie'].split(';')[0] });
  assert.equal(state.body.conversations.some(c => ['Unrelated', 'Other connection'].includes(c.displayName)), false);
});

test('ordinary Telegram private bot chats enter the same review queue', async () => {
  await saveChannel({ id: 'tg-direct-test', type: 'telegram', name: 'Direct Bot', identity: 'directbot',
    enabled: true, mode: 'shadow', secret: encrypt({ token: 'test', webhookSecret: 'direct-secret' }) });
  const path = '/api/webhooks/telegram/tg-direct-test';
  const update = { update_id: 391, message: { chat: { id: 7731, type: 'private' },
    from: { first_name: 'Asha', is_bot: false }, text: 'I need a refund', date: Math.floor(Date.now() / 1000) } };
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'direct-secret' })).status, 200);
  assert.equal((await request('POST', path, update, { 'x-telegram-bot-api-secret-token': 'direct-secret' })).status, 200);
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const state = await request('GET', '/api/state', null, { cookie });
  const item = state.body.conversations.find(c => c.displayName === 'Asha');
  assert.equal(item.status, 'needs_human');
  assert.equal(item.reason, 'sensitive_request');
  assert.equal(item.businessConnectionId, null);
  const detail = await request('GET', `/api/conversations/${item.id}`, null, { cookie });
  assert.equal(detail.body.messages.length, 1);
});

test('mutation endpoints require same-origin protection', async () => {
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const result = await request('POST', '/api/knowledge', { items: [{ id: 'x', question: 'Hi', answer: 'Hello', approved: true }] }, { cookie });
  assert.equal(result.status, 403);
});

test('WhatsApp verification fails closed without configured token', async () => {
  delete process.env.WHATSAPP_VERIFY_TOKEN;
  const result = await request('GET', '/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=&hub.challenge=x');
  assert.equal(result.status, 403);
});

test('owner alerts link by one-time code and notify without copying customer text', async () => {
  const channelId = 'tg-alert-test';
  const secretHeader = 'owner-alert-secret';
  await saveChannel({ id: channelId, type: 'telegram', name: 'Alert bot', identity: 'alertbot',
    businessOnly: true, enabled: true, mode: 'shadow',
    secret: encrypt({ token: 'test-token', webhookSecret: secretHeader }) });
  const login = await request('POST', '/api/login', { password: 'test-password' }, { origin: process.env.APP_URL });
  const auth = { cookie: login.headers['set-cookie'].split(';')[0], origin: process.env.APP_URL };
  const link = await request('POST', '/api/notifications/telegram/link-code', { channelId }, auth);
  assert.equal(link.status, 200);
  assert.match(link.body.code, /^[a-f0-9]{32}$/);
  const sent = [];
  const originalFetch = global.fetch;
  global.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const webhook = `/api/webhooks/telegram/${channelId}`;
    const header = { 'x-telegram-bot-api-secret-token': secretHeader };
    const ownerMessage = { update_id: 9100, message: { chat: { id: 700, type: 'private' },
      from: { id: 700, username: 'owner' }, text: `/link ${link.body.code}` } };
    assert.equal((await request('POST', webhook, ownerMessage, header)).status, 200);
    assert.equal((await request('GET', '/api/state', null, auth)).body.notificationOwner.linked, true);
    assert.equal(sent.length, 1);
    await request('POST', webhook, { update_id: 9101, business_connection: { id: 'alert-business',
      is_enabled: true, user: { id: 700 }, rights: { can_reply: true } } }, header);
    await request('POST', webhook, { update_id: 9102, business_message: { chat: { id: 701 },
      from: { id: 701, first_name: 'Test Customer' }, business_connection_id: 'alert-business',
      text: 'Refund my secret payment reference 123', date: Math.floor(Date.now() / 1000) } }, header);
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /Test Customer/);
    assert.doesNotMatch(sent[1].text, /secret payment reference 123/);
    assert.equal((await request('POST', '/api/notifications/telegram/test', {}, auth)).status, 200);
    assert.equal(sent.length, 3);
  } finally { global.fetch = originalFetch; }
});

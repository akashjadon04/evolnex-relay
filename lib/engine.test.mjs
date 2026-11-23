import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, scryptSync } from 'node:crypto';
import { encrypt, decrypt, makeSession, validSession, passwordMatches } from './security.mjs';
import { saveChannel, getChannel, publicChannel, disableChannel, verifyTelegramSecret } from './channels.mjs';
import { drainPendingTelegram, ingestInbound, getConversation, getMessages, listConversations,
  getKnowledge, setKnowledge, setConversationStatus, deleteConversation, noteOwnerReply, markConversationRead } from './engine.mjs';
import { command, putJson } from './store.mjs';
import { getAvailability, setAvailability } from './availability.mjs';

process.env.LOCAL_DEV = '1';
process.env.MASTER_KEY = randomBytes(32).toString('base64');
process.env.SESSION_SECRET = randomBytes(32).toString('hex');
const salt = randomBytes(16).toString('hex');
process.env.ADMIN_PASSWORD_HASH = `${salt}:${scryptSync('correct-horse', salt, 64).toString('hex')}`;

test('secrets are encrypted and never appear in public channel data', async () => {
  const value = encrypt({ token: 'secret-bot-token', webhookSecret: 'known' });
  assert.equal(decrypt(value).token, 'secret-bot-token');
  assert.ok(!value.includes('secret-bot-token'));
  const channel = await saveChannel({ id: 'unit-tg', type: 'telegram', name: 'Test', identity: 'testbot',
    enabled: true, mode: 'shadow', secret: value });
  assert.equal(channel.secret, undefined);
  assert.equal(verifyTelegramSecret({ secret: value }, 'known'), true);
  assert.equal(verifyTelegramSecret({ secret: value }, 'wrong'), false);
});

test('session and password checks reject tampering', () => {
  assert.equal(passwordMatches('correct-horse'), true);
  assert.equal(passwordMatches('wrong'), false);
  const session = makeSession();
  assert.equal(validSession(session), true);
  assert.equal(validSession(session + 'x'), false);
});

test('a personal Telegram reply pauses auto-assist for that chat', async () => {
  await setAvailability('away');
  assert.equal(await noteOwnerReply('unit-tg', 'owner-new-chat'), false);
});

test('an owner reply arriving during AI processing prevents the queued auto-reply', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([{ id: 'language', question: 'Can you speak Hindi?',
    answer: 'Yes, we can help in Hindi or English.', approved: true }]);
  await setAvailability('away');
  process.env.GROQ_API_KEY = 'test-only';
  const previousFetch = globalThis.fetch;
  let sent = 0;
  globalThis.fetch = async url => {
    if (String(url).includes('api.groq.com')) {
      await noteOwnerReply('unit-tg', 'ai-race-customer');
      return { ok: true, json: async () => ({ choices: [{ message: {
        content: '{"id":"language","confidence":"high"}' } }] }) };
    }
    sent++;
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent } }) };
  };
  try {
    const result = await ingestInbound({ channelId: 'unit-tg', externalId: 'ai-race-customer',
      externalMessageId: 'ai-race-1', text: 'Do you support Hindi?',
      displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(result.status, 'human_active');
    assert.equal(sent, 0);
  } finally {
    globalThis.fetch = previousFetch;
    delete process.env.GROQ_API_KEY;
    await setAvailability('available');
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('inbound messages persist, deduplicate, and send no shadow-mode reply', async () => {
  const input = { channelId: 'unit-tg', externalId: '245', externalMessageId: 'update-1',
    text: 'Hello, what can you do?', displayName: 'Aanya', businessConnectionId: 'biz-1' };
  const first = await ingestInbound(input);
  assert.equal(first.status, 'needs_human');
  assert.equal((await getConversation(first.conversationId)).displayName, 'Aanya');
  assert.equal((await getMessages(first.conversationId)).length, 1);
  assert.deepEqual(await ingestInbound(input), { ignored: 'duplicate' });
  assert.equal((await getMessages(first.conversationId)).length, 1);
  assert.equal((await listConversations()).some(x => x.id === first.conversationId), true);
});

test('payment and refund conversations always require a human', async () => {
  await setKnowledge([{ id: 'faq-1', question: 'Can you reply in Hindi?', answer: 'Yes, Hindi is available.', approved: true }]);
  assert.equal((await getKnowledge()).length, 1);
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: '246', externalMessageId: 'update-2',
    text: 'I need a refund and my password', displayName: 'Kabir', businessConnectionId: 'biz-1' });
  assert.equal(result.reason, 'sensitive_request');
  const changed = await setConversationStatus(result.conversationId, 'human_active');
  assert.equal(changed.status, 'human_active');
  const followup = await ingestInbound({ channelId: 'unit-tg', externalId: '246', externalMessageId: 'update-3',
    text: 'Any update?', displayName: 'Kabir', businessConnectionId: 'biz-1' });
  assert.equal(followup.status, 'human_active');
});

test('game account trading requests are routed to a human, never answered from a FAQ', async () => {
  await assert.rejects(setKnowledge([{ id: 'trade', question: 'Can I buy an account?',
    answer: 'We sell BGMI game accounts.', approved: true }]));
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: '249', externalMessageId: 'update-trade',
    text: 'I want to sell my BGMI ID', displayName: 'Customer', businessConnectionId: 'biz-1' });
  assert.equal(result.status, 'needs_human');
  assert.equal(result.reason, 'sensitive_request');
  assert.equal((await getConversation(result.conversationId)).suggestedReply, null);
  const romanized = await ingestInbound({ channelId: 'unit-tg', externalId: '2491', externalMessageId: 'update-trade-romanized',
    text: 'ID chahiye', displayName: 'Customer', businessConnectionId: 'biz-1' });
  assert.equal(romanized.reason, 'sensitive_request');
});

test('an exact approved FAQ becomes a draft without an AI key', async () => {
  delete process.env.GROQ_API_KEY;
  await setKnowledge([{ id: 'language', question: 'Can you speak Hindi?',
    answer: 'Yes, we can help in Hindi or English.', approved: true }]);
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: '250', externalMessageId: 'update-exact-faq',
    text: 'Can you speak Hindi?!', displayName: 'Amit', businessConnectionId: 'biz-1' });
  assert.equal(result.status, 'draft_ready');
  assert.equal((await getConversation(result.conversationId)).suggestedReply,
    "I'm Relay, Akash's assistant. Yes, we can help in Hindi or English.");
});

test('automatic FAQ identifies Relay and a request for Akash triggers handoff', async () => {
  await setAvailability('away');
  const channel = await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'),
    mode: 'auto_faq', businessEnabled: true });
  assert.equal(channel.mode, 'auto_faq');
  await setKnowledge([{ id: 'language', question: 'Can you speak Hindi?',
    answer: 'Yes, we can help in Hindi or English.', approved: true }]);
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const faq = await ingestInbound({ channelId: 'unit-tg', externalId: '252', externalMessageId: 'auto-faq-1',
      text: 'Can you speak Hindi?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(faq.status, 'agent_replied');
    assert.equal(sent[0].text, "I'm Relay, Akash's assistant. Yes, we can help in Hindi or English.");
    const handoff = await ingestInbound({ channelId: 'unit-tg', externalId: '253', externalMessageId: 'auto-handoff-1',
      text: 'Where is Akash?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(handoff.reason, 'requested_human');
    assert.equal(handoff.status, 'needs_human');
    assert.match(sent[1].text, /I'm Relay, Akash's assistant/);
    assert.match(sent[1].text, /saved your request for him/);
    assert.match(sent[1].text, /help with general questions/);
    const sensitive = await ingestInbound({ channelId: 'unit-tg', externalId: '254', externalMessageId: 'auto-sensitive-1',
      text: 'Can I get a refund?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(sensitive.reason, 'sensitive_request');
    assert.equal(sent.length, 3);
    assert.match(sent[2].text, /saved your request for him/);
  } finally {
    globalThis.fetch = originalFetch;
    await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('an okay in an existing Telegram chat gets a normal reply, not an owner alert', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([]);
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Ordinary acknowledgement must not need AI');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'long-standing-chat',
      externalMessageId: 'long-standing-chat-1', text: 'Okayyyyy', displayName: 'Friend', businessConnectionId: 'biz-1' });
    assert.equal(first.status, 'agent_replied');
    assert.equal(first.reason, 'concierge_replied');
    assert.match(sent[0].text, /Is there anything else I can help with/);
    assert.doesNotMatch(sent[0].text, /notified Akash|saved your request|reply here when he can/i);
    const followup = await ingestInbound({ channelId: 'unit-tg', externalId: 'long-standing-chat',
      externalMessageId: 'long-standing-chat-2', text: 'Hello', displayName: 'Friend', businessConnectionId: 'biz-1' });
    assert.equal(followup.status, 'agent_replied');
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('after a real handoff Relay keeps answering ordinary follow-ups without clearing the owner request', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([]);
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const handoff = await ingestInbound({ channelId: 'unit-tg', externalId: 'handoff-chat',
      externalMessageId: 'handoff-chat-1', text: 'Can I speak to Akash?', displayName: 'Friend', businessConnectionId: 'biz-1' });
    assert.equal(handoff.status, 'needs_human');
    assert.equal(handoff.reason, 'requested_human');
    assert.match(sent[0].text, /Akash isn't available|He isn't available/);
    const followup = await ingestInbound({ channelId: 'unit-tg', externalId: 'handoff-chat',
      externalMessageId: 'handoff-chat-2', text: 'Okayyyyy', displayName: 'Friend', businessConnectionId: 'biz-1' });
    assert.equal(followup.status, 'needs_human');
    assert.equal((await getConversation(followup.conversationId)).reason, 'requested_human');
    assert.match(sent[1].text, /general questions/);
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('several media attachments in one chat receive only one handoff acknowledgement', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'media-burst',
      externalMessageId: 'media-burst-1', text: '', displayName: 'Customer', businessConnectionId: 'biz-1' });
    const second = await ingestInbound({ channelId: 'unit-tg', externalId: 'media-burst',
      externalMessageId: 'media-burst-2', text: '', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(first.reason, 'unsupported_media');
    assert.equal(second.reason, 'unsupported_media');
    assert.equal(sent.length, 1);
    assert.equal((await getMessages(first.conversationId)).filter(x => x.direction === 'in').length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('approved Hinglish answers stay in Hinglish and sensitive handoffs do not promise actions', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([{ id: 'help', question: 'What can you do?',
    answer: 'I can answer approved support questions.',
    answerHinglish: 'Main approved support questions ka jawab de sakta hoon.', approved: true }]);
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.groq.com')) return { ok: true, json: async () => ({ choices: [{ message: {
      content: JSON.stringify({ id: 'help', confidence: 'high' }) } }] }) };
    if (String(url).includes('api.telegram.org')) {
      sent.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
    }
    throw new Error('Unexpected network request');
  };
  process.env.GROQ_API_KEY = 'test-only-key';
  try {
    const faq = await ingestInbound({ channelId: 'unit-tg', externalId: 'hinglish-faq',
      externalMessageId: 'hinglish-faq-1', text: 'Bhai tum kya kar sakte ho?',
      displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(faq.status, 'agent_replied');
    assert.match(sent[0].text, /Main Relay hoon/);
    assert.match(sent[0].text, /approved support questions/);
    const sensitive = await ingestInbound({ channelId: 'unit-tg', externalId: 'hinglish-faq',
      externalMessageId: 'hinglish-faq-2', text: 'Bhai id buy karni hai',
      displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(sensitive.reason, 'sensitive_request');
    assert.match(sent[1].text, /abhi chat mein available nahi hain/);
    assert.doesNotMatch(sent[1].text, /QR|UPI|payment|password/i);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.GROQ_API_KEY;
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('repeatable Telegram lifecycle: AI may select only approved wording, human takeover pauses it, closing resumes it', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([{ id: 'hindi-help', question: 'Can I write in Hindi?',
    answer: 'Yes, you can write in Hindi or English.', approved: true }]);
  process.env.GROQ_API_KEY = 'test-only-key';
  const originalFetch = globalThis.fetch;
  const telegramMessages = [];
  const modelInputs = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.groq.com')) {
      modelInputs.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ id: 'hindi-help', confidence: 'high' }) } }] }) };
    }
    if (String(url).includes('api.telegram.org')) {
      telegramMessages.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: telegramMessages.length } }) };
    }
    throw new Error('Unexpected network request');
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'repeatable-tester',
      externalMessageId: 'repeatable-1', text: 'May I message in Hindi?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(first.status, 'agent_replied');
    assert.equal(modelInputs.length, 1);
    assert.equal(telegramMessages[0].text, "I'm Relay, Akash's assistant. Yes, you can write in Hindi or English.");
    assert.equal(telegramMessages[0].business_connection_id, 'biz-1');
    await setConversationStatus(first.conversationId, 'human_active');
    const held = await ingestInbound({ channelId: 'unit-tg', externalId: 'repeatable-tester',
      externalMessageId: 'repeatable-2', text: 'Can I write in Hindi?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(held.status, 'human_active');
    assert.equal(telegramMessages.length, 1);
    await setConversationStatus(first.conversationId, 'closed');
    const resumed = await ingestInbound({ channelId: 'unit-tg', externalId: 'repeatable-tester',
      externalMessageId: 'repeatable-3', text: 'Can I write in Hindi?', displayName: 'Tester', businessConnectionId: 'biz-1' });
    assert.equal(resumed.status, 'agent_replied');
    assert.equal(telegramMessages.length, 2);
    assert.deepEqual(await ingestInbound({ channelId: 'unit-tg', externalId: 'repeatable-tester',
      externalMessageId: 'repeatable-3', text: 'Can I write in Hindi?', displayName: 'Tester', businessConnectionId: 'biz-1' }), { ignored: 'duplicate' });
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.GROQ_API_KEY;
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('Hinglish request for Akash is a human handoff, not an AI-selected FAQ', async () => {
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: 'hinglish-handoff',
    externalMessageId: 'hinglish-handoff-1', text: 'Mereko Akash se baat karni hai',
    displayName: 'Tester', businessConnectionId: 'biz-1' });
  assert.equal(result.status, 'needs_human');
  assert.equal(result.reason, 'requested_human');
});

test('customer conversation records are encrypted and can be erased', async () => {
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: '251', externalMessageId: 'update-delete',
    text: 'Please help', displayName: 'Delete test', businessConnectionId: 'biz-1' });
  const raw = await command('GET', `conversation:${result.conversationId}`);
  assert.ok(raw.startsWith('enc:'));
  assert.ok(!raw.includes('Delete test'));
  assert.deepEqual(await deleteConversation(result.conversationId), { deleted: true });
  assert.equal(await getConversation(result.conversationId), null);
  assert.deepEqual(await getMessages(result.conversationId), []);
  assert.equal((await listConversations()).some(x => x.id === result.conversationId), false);
});

test('wellness symptoms in Hindi are escalated instead of answered automatically', async () => {
  const result = await ingestInbound({ channelId: 'unit-tg', externalId: '248', externalMessageId: 'update-health',
    text: 'मुझे दवा से एलर्जी हो रही है', displayName: 'Priya', businessConnectionId: 'biz-1' });
  assert.equal(result.status, 'needs_human');
  assert.equal(result.reason, 'sensitive_request');
});

test('Away immediately resumes an owner-handled Telegram chat on its next incoming message', async () => {
  await setAvailability('available');
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([]);
  delete process.env.GROQ_API_KEY;
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'away-customer',
      externalMessageId: 'away-1', text: 'Hello', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(first.status, 'agent_replied');
    assert.equal(sent.length, 1);
    assert.equal(await noteOwnerReply('unit-tg', 'away-customer'), true);
    assert.equal((await getConversation(first.conversationId)).status, 'human_active');
    assert.equal((await getConversation(first.conversationId)).unread, 0);

    // Immediate customer message while owner is active (< 3 min) -> held for owner
    const held = await ingestInbound({ channelId: 'unit-tg', externalId: 'away-customer',
      externalMessageId: 'away-2', text: 'Okayyyyy', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(held.status, 'human_active');
    assert.equal(sent.length, 1);

    // When Away is set, Relay resumes assisting immediately
    await setAvailability('away');
    const resumed = await ingestInbound({ channelId: 'unit-tg', externalId: 'away-customer',
      externalMessageId: 'away-3', text: 'Okayyyyy', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(resumed.status, 'agent_replied');
    assert.equal(sent.length, 2);
    assert.match(sent[1].text, /anything else I can help/);
    assert.equal((await markConversationRead(first.conversationId)).unread, 0);

    // Manual pause holds auto-replies
    await setConversationStatus(first.conversationId, 'human_active');
    const manuallyPaused = await ingestInbound({ channelId: 'unit-tg', externalId: 'away-customer',
      externalMessageId: 'away-4', text: 'Hi', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(manuallyPaused.status, 'human_active');
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await setAvailability('available');
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('Relay automatically resumes assisting after owner has been idle', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([]);
  delete process.env.GROQ_API_KEY;
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'idle-customer',
      externalMessageId: 'idle-1', text: 'Hello', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(first.status, 'agent_replied');
    assert.equal(sent.length, 1);
    await noteOwnerReply('unit-tg', 'idle-customer');

    // Simulate 6 minutes of owner idle (past the 5-min threshold)
    const item = await getConversation(first.conversationId);
    item.lastOwnerAt = new Date(Date.now() - 6 * 60000).toISOString();
    await putJson(`conversation:${first.conversationId}`, item);

    const resumed = await ingestInbound({ channelId: 'unit-tg', externalId: 'idle-customer',
      externalMessageId: 'idle-2', text: 'Okayyyyy', displayName: 'Customer', businessConnectionId: 'biz-1' });
    assert.equal(resumed.status, 'agent_replied');
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await setAvailability('available');
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('personal reply in one chat does not pause auto-assist in other chats', async () => {
  const { getChannel } = await import('./channels.mjs');
  await saveChannel({ ...await getChannel('unit-tg'), mode: 'auto_faq', businessEnabled: true });
  await setKnowledge([]);
  delete process.env.GROQ_API_KEY;
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const first = await ingestInbound({ channelId: 'unit-tg', externalId: 'chat-a',
      externalMessageId: 'a-1', text: 'Hi', displayName: 'Customer A', businessConnectionId: 'biz-1' });
    assert.equal(first.status, 'agent_replied');
    assert.equal(sent.length, 1);

    // Owner replies in chat A
    await noteOwnerReply('unit-tg', 'chat-a');

    // Chat A is paused for owner
    const heldA = await ingestInbound({ channelId: 'unit-tg', externalId: 'chat-a',
      externalMessageId: 'a-2', text: 'Okay', displayName: 'Customer A', businessConnectionId: 'biz-1' });
    assert.equal(heldA.status, 'human_active');
    assert.equal(sent.length, 1);

    // Chat B arrives from a different contact -> Relay answers Chat B!
    const replyB = await ingestInbound({ channelId: 'unit-tg', externalId: 'chat-b',
      externalMessageId: 'b-1', text: 'Hello', displayName: 'Customer B', businessConnectionId: 'biz-1' });
    assert.equal(replyB.status, 'agent_replied');
    assert.equal(sent.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await setAvailability('available');
    await saveChannel({ ...await getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('Away recovers a recent message in a reopened chat, but respects manual pause and never duplicates it', async () => {
  await setAvailability('available');
  await saveChannel({ id: 'recovery-tg', type: 'telegram', name: 'Recovery', identity: 'recoverybot',
    businessOnly: true, businessEnabled: true, enabled: true, mode: 'shadow',
    secret: encrypt({ token: 'recovery-token', webhookSecret: 'recovery-secret' }) });
  await setKnowledge([]);
  delete process.env.GROQ_API_KEY;
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (!String(url).includes('api.telegram.org/')) throw new Error('Unexpected network request');
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const reopened = await ingestInbound({ channelId: 'recovery-tg', externalId: 'reopened',
      externalMessageId: 'recover-1', text: 'Hello', businessConnectionId: 'biz-1' });
    await setConversationStatus(reopened.conversationId, 'closed');
    await ingestInbound({ channelId: 'recovery-tg', externalId: 'reopened',
      externalMessageId: 'recover-2', text: 'Hi', businessConnectionId: 'biz-1' });
    const paused = await ingestInbound({ channelId: 'recovery-tg', externalId: 'paused',
      externalMessageId: 'recover-3', text: 'Hello', businessConnectionId: 'biz-1' });
    await setConversationStatus(paused.conversationId, 'human_active');
    await ingestInbound({ channelId: 'recovery-tg', externalId: 'paused',
      externalMessageId: 'recover-4', text: 'Hi', businessConnectionId: 'biz-1' });
    assert.equal((await getConversation(paused.conversationId)).reason, 'manual_pause');
    assert.equal(sent.length, 0);

    // Turn on auto_faq and Away mode to drain
    await saveChannel({ ...await getChannel('recovery-tg'), mode: 'auto_faq' });
    await setAvailability('away');
    await drainPendingTelegram();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chat_id, 'reopened');
    assert.equal((await getMessages(reopened.conversationId)).length, 3);
    assert.equal((await getConversation(reopened.conversationId)).status, 'agent_replied');
    await drainPendingTelegram();
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await setAvailability('available');
    await saveChannel({ ...await getChannel('recovery-tg'), mode: 'shadow' });
  }
});

test('disconnect erases token and prevents new ingestion', async () => {
  const result = await disableChannel('unit-tg');
  assert.equal(result.connected, false);
  assert.equal(result.secret, undefined);
  const inbound = await ingestInbound({ channelId: 'unit-tg', externalId: '247', externalMessageId: 'update-4', text: 'Hi' });
  assert.deepEqual(inbound, { ignored: 'channel_disabled' });
});

test('commercial project inquiries trigger AI assistance, alert owner with snippet, and do not repeat intro on follow up', async () => {
  const { saveChannel } = await import('./channels.mjs');
  const value = encrypt({ token: 'test-token', webhookSecret: 'secret' });
  await saveChannel({ id: 'lead-tg', type: 'telegram', name: 'Lead Test', identity: 'leadbot',
    enabled: true, mode: 'auto_faq', businessEnabled: true, secret: value });
  await setKnowledge([]);
  const originalFetch = globalThis.fetch;
  const sentTelegram = [];
  let aiCalls = 0;
  globalThis.fetch = async (url, options) => {
    const urlStr = String(url);
    if (urlStr.includes('api.telegram.org')) {
      sentTelegram.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: sentTelegram.length } }) };
    }
    if (urlStr.includes('api.groq.com')) {
      aiCalls++;
      const body = JSON.parse(options.body);
      const isSecondTurn = body.messages[1].content.includes('assistant');
      const reply = isSecondTurn
        ? 'We deliver Flutter apps in 4-6 week sprint milestones. Could you share what features you need?'
        : "Hi, I'm Relay, Akash's assistant at Evolnex. We can certainly build your mobile app on milestone sprints.";
      return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ reply }) } }] }) };
    }
    throw new Error('Unexpected network request: ' + urlStr);
  };
  process.env.GROQ_API_KEY = 'test-key';
  try {
    const first = await ingestInbound({ channelId: 'lead-tg', externalId: 'lead-test-chat',
      externalMessageId: 'lead-msg-1', text: 'Can you build a Flutter app? What is your pricing?', displayName: 'Potential Client', businessConnectionId: 'biz-1' });
    assert.equal(first.reason, 'lead_inquiry');
    assert.equal(first.status, 'needs_human');
    assert.equal(aiCalls, 1);
    assert.match(sentTelegram[0].text, /Relay, Akash's assistant/);

    const second = await ingestInbound({ channelId: 'lead-tg', externalId: 'lead-test-chat',
      externalMessageId: 'lead-msg-2', text: 'We need real-time tracking and auth', displayName: 'Potential Client', businessConnectionId: 'biz-1' });
    assert.equal(second.status, 'needs_human');
    assert.equal(aiCalls, 2);
    assert.doesNotMatch(sentTelegram[1].text, /^I'm Relay|^Hi, I'm Relay/);
    assert.match(sentTelegram[1].text, /Flutter apps in 4-6 week sprint milestones/);
  } finally {
    globalThis.fetch = originalFetch;
    delete process.env.GROQ_API_KEY;
  }
});

test('important messages from friends/contacts alert Akash bot and mark needs_human', async () => {
  await setAvailability('away');
  const { encrypt } = await import('./security.mjs');
  const channel = await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'),
    enabled: true, mode: 'auto_faq', businessEnabled: true,
    secret: encrypt({ token: 'test-token', webhookSecret: 'secret' }) });
  assert.equal(channel.mode, 'auto_faq');

  // Link owner alert bot
  const { command, putJson } = await import('./store.mjs');
  await putJson('notification-owner', { channelId: 'unit-tg', chatId: '99999', userId: '99999', linkedAt: new Date().toISOString() });

  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.telegram.org/')) {
      sent.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
    }
    throw new Error('Unexpected network call: ' + url);
  };

  try {
    const res = await ingestInbound({
      channelId: 'unit-tg',
      externalId: 'friend-chat-123',
      externalMessageId: 'friend-msg-1',
      text: 'bhai urgent kaam hai please call me ASAP',
      displayName: 'Rahul Sharma',
      businessConnectionId: 'biz-1',
    });

    assert.equal(res.status, 'needs_human');
    assert.equal(res.reason, 'important_message');

    // Verify 2 telegram messages sent: 1 alert to Akash bot (chat_id 99999), 1 reply to customer (chat_id friend-chat-123)
    assert.equal(sent.length, 2);
    const ownerAlert = sent.find(s => String(s.chat_id) === '99999');
    const friendReply = sent.find(s => String(s.chat_id) !== '99999');

    assert.ok(ownerAlert, 'Owner bot alert should be dispatched');
    assert.match(ownerAlert.text, /Important message for Akash/);
    assert.match(ownerAlert.text, /bhai urgent kaam hai/);
    assert.match(ownerAlert.text, /Rahul Sharma/);

    assert.ok(friendReply, 'Friend should receive a personal assistant confirmation');
    assert.match(friendReply.text, /alert|Akash|update|notify/i);
    assert.doesNotMatch(friendReply.text, /Evolnex Technologies/i);
  } finally {
    globalThis.fetch = originalFetch;
    await (await import('./store.mjs')).command('DEL', 'notification-owner');
    await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'), mode: 'shadow' });
  }
});

test('urgent messages that ask for Akash prioritize important_message alert over requested_human', async () => {
  await setAvailability('away');
  const { encrypt } = await import('./security.mjs');
  const channel = await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'),
    enabled: true, mode: 'auto_faq', businessEnabled: true,
    secret: encrypt({ token: 'test-token', webhookSecret: 'secret' }) });

  const { command, putJson } = await import('./store.mjs');
  await putJson('notification-owner', { channelId: 'unit-tg', chatId: '99999', userId: '99999', linkedAt: new Date().toISOString() });

  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.telegram.org/')) {
      sent.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
    }
    throw new Error('Unexpected network call: ' + url);
  };

  try {
    const res = await ingestInbound({
      channelId: 'unit-tg',
      externalId: 'friend-chat-urgent-akash',
      externalMessageId: 'urgent-akash-msg-1',
      text: 'urgent akash ko bolo call kare turant',
      displayName: 'Vikram',
      businessConnectionId: 'biz-1',
    });

    assert.equal(res.status, 'needs_human');
    assert.equal(res.reason, 'important_message');

    const ownerAlert = sent.find(s => String(s.chat_id) === '99999');
    assert.ok(ownerAlert, 'Owner bot alert should be dispatched');
    assert.match(ownerAlert.text, /Important message for Akash/);
    assert.match(ownerAlert.text, /urgent akash ko bolo call kare/);
  } finally {
    globalThis.fetch = originalFetch;
    await (await import('./store.mjs')).command('DEL', 'notification-owner');
    await saveChannel({ ...await (await import('./channels.mjs')).getChannel('unit-tg'), mode: 'shadow' });
  }
});

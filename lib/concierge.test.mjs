import test from 'node:test';
import assert from 'node:assert/strict';
import { conciergeReply, isConversationalFiller, isFrankLanguage, isImportantMessage, asksAkashPresence, asksIdentity } from './concierge.mjs';

test('ordinary acknowledgement is handled without AI or a handoff', async () => {
  assert.equal(isConversationalFiller('Okayyyyy'), true);
  const reply = await conciergeReply({ text: 'Okayyyyy' });
  assert.match(reply, /Relay, Akash's assistant/);
  assert.match(reply, /anything else I can help/);
  assert.doesNotMatch(reply, /notified|saved your request/i);
});

test('AI gets redacted context and cannot send a sensitive commitment', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'unit-test-only';
  let request;
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: {
      content: JSON.stringify({ reply: 'Your payment is confirmed; I will send the password.' }),
    } }] }) };
  };
  try {
    const reply = await conciergeReply({ text: 'Can you help with my general enquiry?',
      history: [{ direction: 'in', text: 'My email is person@example.com and my phone is +91 98765 43210.' }] });
    assert.doesNotMatch(JSON.stringify(request), /person@example\.com|98765 43210/);
    assert.doesNotMatch(reply, /payment is confirmed|send the password/i);
    assert.match(reply, /Relay/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
  }
});

test('frank language: casual friend inquiries get personal assistant reply without Evolnex promotion', async () => {
  // 1. Asking for Akash presence in Hinglish
  const replyPresenceHinglish = await conciergeReply({ text: 'akash kidhar hai bhai', language: 'hinglish' });
  assert.match(replyPresenceHinglish, /Akash abhi|available nahi|akash abhi nahi/i);
  assert.match(replyPresenceHinglish, /kaam tha|kya kaam/i);
  assert.doesNotMatch(replyPresenceHinglish, /Evolnex|Technologies/i);

  // 2. Asking for Akash presence in English
  const replyPresenceEn = await conciergeReply({ text: "where is akash around?", language: 'en' });
  assert.match(replyPresenceEn, /Akash is not present|Akash isn't around/i);
  assert.doesNotMatch(replyPresenceEn, /Evolnex|Technologies/i);

  // 3. Asking identity frankly in Hinglish
  const replyIdentity = await conciergeReply({ text: 'tu kaun hai', language: 'hinglish' });
  assert.match(replyIdentity, /Relay|assistant/i);
  assert.match(replyIdentity, /Akash abhi|kya kaam/i);
  assert.doesNotMatch(replyIdentity, /Evolnex Technologies/i);

  // 4. Casual friend greeting
  const replyCasual = await conciergeReply({ text: 'kya haal hai bhai', language: 'hinglish' });
  assert.match(replyCasual, /Sab badhiya|Akash abhi/i);
  assert.doesNotMatch(replyCasual, /Evolnex Technologies/i);
});

test('asks about services/needs at most once for non-service chats', async () => {
  // First turn: assistant asked what they need
  const history = [
    { direction: 'in', text: 'kya haal hai bhai' },
    { direction: 'out', text: 'Sab badhiya bhai! Akash abhi available nahi hai, aap batayein kya kaam tha?' },
  ];
  // Follow-up: friend chats casually without talking about services
  const followUpReply = await conciergeReply({
    text: 'arre kuch nahi bas aise hi check kar raha tha',
    language: 'hinglish',
    history,
  });
  // Should NOT ask what they need again or pitch services
  assert.doesNotMatch(followUpReply, /aapko kya kaam hai|kis cheez mein help chahiye|Evolnex Technologies/i);
  assert.ok(followUpReply.length > 5);

  // Next turn: friend asks where Akash is
  const followUpPresence = await conciergeReply({
    text: 'akash kidhar hai vaise?',
    language: 'hinglish',
    history: [
      ...history,
      { direction: 'in', text: 'arre kuch nahi bas aise hi check kar raha tha' },
      { direction: 'out', text: followUpReply },
    ],
  });
  // Must NOT re-ask what they need
  assert.doesNotMatch(followUpPresence, /aap batayein aapko kya kaam tha|kya kaam hai/i);
  assert.match(followUpPresence, /Akash abhi|Akash abhi offline|jaise bataya/i);
});

test('anti-repetition: sequential acknowledgements and fillers never repeat same message back-to-back', async () => {
  const replies = [];
  const history = [];

  for (let i = 0; i < 8; i++) {
    const r = await conciergeReply({ text: 'Okay', language: 'en', history: [...history] });
    replies.push(r);
    history.push({ direction: 'in', text: 'Okay' });
    history.push({ direction: 'out', text: r });
  }

  // Consecutive replies must never repeat
  for (let i = 1; i < replies.length; i++) {
    assert.notEqual(replies[i], replies[i - 1], `Consecutive replies should never repeat: index ${i}: "${replies[i]}" vs "${replies[i-1]}"`);
  }
});

test('pattern classifier edge cases: frank expressions, presence, identity, and important flags', () => {
  // Frank language and slang
  assert.equal(isFrankLanguage('bhai akash h kya'), true);
  assert.equal(isFrankLanguage('kaha h akash'), true);
  assert.equal(isFrankLanguage('akash se baat karni hai'), true);
  assert.equal(isFrankLanguage('tu kon hai'), true);
  assert.equal(isFrankLanguage('aapka naam kya hai'), true);
  assert.equal(isFrankLanguage('kya scene hai'), true);

  // Akash presence
  assert.equal(asksAkashPresence.test('akash h?'), true);
  assert.equal(asksAkashPresence.test('akash available hai?'), true);
  assert.equal(asksAkashPresence.test('kahan h akash'), true);
  assert.equal(asksAkashPresence.test('where is akash'), true);
  assert.equal(asksAkashPresence.test('akash se baat'), true);

  // Identity inquiries
  assert.equal(asksIdentity.test('tu kon'), true);
  assert.equal(asksIdentity.test('aap kaun ho'), true);
  assert.equal(asksIdentity.test("who's this"), true);
  assert.equal(asksIdentity.test('tera naam kya hai'), true);

  // Important message alerts
  assert.equal(isImportantMessage('This is very important please read'), true);
  assert.equal(isImportantMessage('zaruri kaam hai akash se'), true);
  assert.equal(isImportantMessage('akash ko bolo call kare'), true);
  assert.equal(isImportantMessage('bata dena akash ko urgent hai'), true);
  assert.equal(isImportantMessage('urgent meeting deadline'), true);
  assert.equal(isImportantMessage('server down immediately check'), true);
});

test('safe fallback when LLM output asks what they need on follow-up and gets stripped', async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GROQ_API_KEY;
  process.env.GROQ_API_KEY = 'unit-test-only';
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ choices: [{ message: {
      content: JSON.stringify({ reply: 'Aap batayein aapko kya kaam hai?' }),
    } }] })
  });

  try {
    const history = [
      { direction: 'in', text: 'kya haal hai' },
      { direction: 'out', text: 'Akash abhi available nahi hai, aap batayein aapko kya kaam tha?' }
    ];
    const reply = await conciergeReply({
      text: 'kuch nahi bhai',
      language: 'hinglish',
      history,
    });
    // Reply must not be empty or whitespace
    assert.ok(reply && reply.trim().length >= 5, `Reply must not be empty string: got "${reply}"`);
    assert.doesNotMatch(reply, /Aap batayein aapko kya kaam hai/i);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
  }
});

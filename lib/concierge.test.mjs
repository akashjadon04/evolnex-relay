import test from 'node:test';
import assert from 'node:assert/strict';
import { conciergeReply, isConversationalFiller } from './concierge.mjs';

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

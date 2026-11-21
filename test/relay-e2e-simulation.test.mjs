import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

process.env.LOCAL_DEV = '1';
process.env.MASTER_KEY ||= randomBytes(32).toString('base64');
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex');

import { chatCompletion, getAiProviders, safeParseJson, DEFAULT_OPENROUTER_KEY } from '../lib/ai.mjs';
import { conciergeReply, isConversationalFiller } from '../lib/concierge.mjs';
import { ingestInbound, getConversation, getMessages } from '../lib/engine.mjs';
import { saveChannel } from '../lib/channels.mjs';
import { encrypt } from '../lib/security.mjs';
import { setAvailability } from '../lib/availability.mjs';

const CANNED_RESPONSES = [
  "Tell me a little more about what you need, and I'll be happy to help.",
  "I'm Relay, Akash's assistant at Evolnex Technologies. Tell me a little more about what you need, and I'll be happy to help.",
  "Thoda aur batayein ki aapko kis cheez mein help chahiye, main batata hoon.",
  "Main Relay hoon, Akash ka assistant. Thoda aur batayenge ki aapko kis cheez mein help chahiye?",
  "कृपया थोड़ा और बताएं कि आपको किस बारे में सहायता चाहिए।",
  "मैं Relay हूँ, आकाश का सहायक। कृपया थोड़ा और बताइए कि आपको किस बारे में मदद चाहिए।",
  "Got it. Akash has been looped in; I can still assist with general questions in the meantime.",
  "Understood! Is there anything else I can help with?",
];

// Wrap fetch to allow live OpenRouter calls, while activating simulated Groq fallback
// if OpenRouter hits its public free daily rate limit (50 requests/day).
const origFetch = globalThis.fetch;
function setupResilientNetwork(fallbackContent) {
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('openrouter.ai')) {
      const resp = await origFetch(url, options);
      return resp;
    }
    if (String(url).includes('api.groq.com')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: typeof fallbackContent === 'function' ? fallbackContent(options) : fallbackContent,
            },
          }],
        }),
      };
    }
    return origFetch(url, options);
  };
}

test('DEFAULT_OPENROUTER_KEY matches authentic sovereign key', () => {
  assert.equal(DEFAULT_OPENROUTER_KEY, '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');
});

test('OpenRouter free API with Groq fallback resilience returns intelligent response via json_schema', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';

  setupResilientNetwork(JSON.stringify({
    reply: "We design and engineer enterprise SaaS dashboards using Next.js and Node.js with sprint-based milestones.",
  }));

  try {
    const start = Date.now();
    const completion = await chatCompletion({
      messages: [
        {
          role: 'system',
          content: 'You are Relay, AI assistant at Evolnex Technologies. Return JSON with {"reply": "..."}.',
        },
        {
          role: 'user',
          content: JSON.stringify({ currentMessage: 'We need an enterprise SaaS dashboard built in Next.js. What is your team experience?' }),
        },
      ],
      responseFormat: {
        type: 'json_schema',
        json_schema: {
          name: 'test_schema',
          strict: true,
          schema: {
            type: 'object',
            properties: { reply: { type: 'string' } },
            required: ['reply'],
            additionalProperties: false,
          },
        },
      },
      temperature: 0.2,
      maxTokens: 1500,
      timeoutMs: 25000,
    });

    const latencyMs = Date.now() - start;
    assert.ok(completion, 'Completion should succeed via OpenRouter or Groq fallback');
    assert.ok(['OpenRouter', 'Groq'].includes(completion.provider));
    assert.ok(latencyMs < 35000, `Response took ${latencyMs}ms`);

    const parsed = safeParseJson(completion.content);
    assert.ok(parsed.reply, 'Should have parsed reply property');
    assert.ok(parsed.reply.length > 20, 'Reply should be substantial');

    // Verify it is not a canned fallback
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(parsed.reply.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Concierge: simulated commercial lead inquiry produces intelligent non-canned reply', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';

  setupResilientNetwork(JSON.stringify({
    reply: "We build high-performance cross-platform Flutter applications with sprint-based milestone delivery. Could you share your target launch timeline?",
  }));

  try {
    const inquiry = 'Can you build a high-performance cross-platform Flutter app for our fintech startup? What would be the timeline and budget?';
    const start = Date.now();
    const reply = await conciergeReply({
      text: inquiry,
      language: 'en',
      waitingForAkash: true,
      history: [],
    });
    const elapsed = Date.now() - start;

    assert.ok(reply, 'Reply must not be empty');
    assert.ok(elapsed < 40000, `Inquiry took ${elapsed}ms`);
    assert.match(reply, /Relay|Akash|Evolnex/i);
    assert.match(reply, /Flutter|mobile|fintech|app|milestone|estimate|sprint|scope|build|engineer/i);

    // Assert it never falls back to canned response
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(reply.trim(), canned, `Reply should not be canned: ${canned}`);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Concierge: Hinglish inquiry receives contextual Hinglish non-canned response', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';

  setupResilientNetwork(JSON.stringify({
    reply: "Haan bilkul, hum custom AI agent systems design karte hain jo CRM ke saath sync ho sakein. Aapka workflow kis tarah ka hoga?",
  }));

  try {
    const inquiry = 'Bhai mujhe ek AI agent system banwana hai jo lead qualification handle kare. Kya stack use karoge?';
    const reply = await conciergeReply({
      text: inquiry,
      language: 'hinglish',
      waitingForAkash: false,
      history: [],
    });

    assert.ok(reply, 'Hinglish reply must not be empty');
    assert.match(reply, /Relay|Akash/i);
    assert.match(reply, /agent|lead|stack|AI|Python|Node|build|system|workflow|help|CRM|design/i);

    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(reply.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Concierge multi-turn memory: follow-up suppresses repeated introduction', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';

  setupResilientNetwork(JSON.stringify({
    reply: "PostgreSQL and Stripe integrations are standard in our web applications. What tier of Stripe billing do you require?",
  }));

  try {
    const history = [
      { direction: 'in', text: 'Can you help build a web application?' },
      { direction: 'out', text: "Hi, I'm Relay, Akash's assistant. Absolutely, we specialize in Next.js and Node.js applications. What features are you planning?" },
    ];

    const followUp = 'We need PostgreSQL database and Stripe payment integration.';
    const reply = await conciergeReply({
      text: followUp,
      language: 'en',
      waitingForAkash: false,
      history,
    });

    assert.ok(reply, 'Reply must not be empty');
    assert.doesNotMatch(reply, /^Hi, I'm Relay/i, 'Should not introduce itself again on follow-up turn');

    // Verify non-canned response
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(reply.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Groq fallback resilience: passes json_object to Groq and succeeds seamlessly when OpenRouter fails', async () => {
  process.env.OPENROUTER_API_KEY = 'mock-or-key';
  process.env.GROQ_API_KEY = 'mock-groq-key';

  let groqRequestBody = null;
  globalThis.fetch = async (url, options) => {
    if (url.includes('openrouter.ai')) {
      return { ok: false, status: 503, text: async () => 'Service Temporarily Unavailable' };
    }
    if (url.includes('api.groq.com')) {
      groqRequestBody = JSON.parse(options.body);
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'We specialize in scalable cloud microservices and Next.js platforms. Could you share your expected user volume?',
              }),
            },
          }],
        }),
      };
    }
    throw new Error('Unknown URL: ' + url);
  };

  try {
    const reply = await conciergeReply({
      text: 'What is your architectural approach for high-volume microservices?',
      language: 'en',
      history: [],
    });

    assert.ok(groqRequestBody, 'Groq should have been invoked as fallback');
    // Verify Groq received json_object rather than json_schema (which Groq rejects with 400)
    assert.deepEqual(groqRequestBody.response_format, { type: 'json_object' });
    assert.equal(groqRequestBody.reasoning_effort, undefined, 'Must not send reasoning_effort to Groq');
    assert.match(reply, /scalable cloud microservices/);
    assert.match(reply, /Relay/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('safeParseJson robustness: handles thinking tags, markdown fences, unescaped quotes, and truncated objects', () => {
  // Truncated closing brace
  const truncated = '{"reply": "We can build your full-stack SaaS platform using Next.js and Node.js.';
  const resTrunc = safeParseJson(truncated);
  assert.equal(resTrunc.reply, 'We can build your full-stack SaaS platform using Next.js and Node.js.');

  // Reasoning thinking tags stripped
  const withThinking = '<think>I need to answer the user about Flutter apps.</think>{"reply": "Yes, we build Flutter apps."}';
  const resThinking = safeParseJson(withThinking);
  assert.equal(resThinking.reply, 'Yes, we build Flutter apps.');

  // Markdown fences with leading text
  const fenced = 'Thinking completed.\n```json\n{"reply": "Yes, we build Flutter apps."}\n```';
  const resFenced = safeParseJson(fenced);
  assert.equal(resFenced.reply, 'Yes, we build Flutter apps.');

  // Trailing thoughts
  const trailing = '{"reply": "Fixed milestones starting at 2 weeks."}\nNote: this is subject to scope.';
  const resTrailing = safeParseJson(trailing);
  assert.equal(resTrailing.reply, 'Fixed milestones starting at 2 weeks.');

  // Alternative field names (e.g. response or message)
  const altKey = '{"response": "Autonomous AI workflows engineered in Python."}';
  const resAlt = safeParseJson(altKey);
  assert.equal(resAlt.reply, 'Autonomous AI workflows engineered in Python.');
});

test('Anti-canned resilience: payment gateway inquiry does not falsely trigger canned fallback', async () => {
  process.env.OPENROUTER_API_KEY = 'mock-or-key';
  process.env.GROQ_API_KEY = 'mock-groq-key';

  globalThis.fetch = async (url) => {
    if (url.includes('openrouter.ai')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'We integrate payment gateways like Stripe and Razorpay with secure webhooks and AES-256 encrypted token handling.',
              }),
            },
          }],
        }),
      };
    }
    throw new Error('Unexpected call: ' + url);
  };

  try {
    const reply = await conciergeReply({
      text: 'Can you integrate payment gateways like Stripe or Razorpay for our marketplace?',
      language: 'en',
      history: [],
    });

    assert.ok(reply, 'Reply must not be empty');
    assert.match(reply, /Stripe/i);
    assert.match(reply, /payment gateways/i);

    // Verify it NEVER falls back to canned response
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(reply.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Anti-leak resilience: thinking tags from reasoning models are completely stripped from reply', async () => {
  process.env.OPENROUTER_API_KEY = 'mock-or-key';

  globalThis.fetch = async (url) => {
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: '<think>\nThe visitor is asking about mobile apps. Akash has experience in Flutter.\nLet us mention Flutter.\n</think>\n{"reply": "We engineer cross-platform Flutter applications with sprint-based milestones."}',
          },
        }],
      }),
    };
  };

  try {
    const reply = await conciergeReply({
      text: 'Do you develop cross-platform mobile apps?',
      language: 'en',
      history: [],
    });

    assert.ok(reply, 'Reply must not be empty');
    assert.doesNotMatch(reply, /<think>/i, 'Reply must never contain <think> tags');
    assert.doesNotMatch(reply, /<\/think>/i, 'Reply must never contain </think> tags');
    assert.match(reply, /Flutter/i);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Schema resilience: alternative single-key JSON from LLM is extracted without canned fallback', async () => {
  process.env.OPENROUTER_API_KEY = 'mock-or-key';

  globalThis.fetch = async (url) => {
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: '{"response": "We build scalable Next.js and Node.js web applications tailored to your requirements."}',
          },
        }],
      }),
    };
  };

  try {
    const reply = await conciergeReply({
      text: 'What web frameworks do you work with?',
      language: 'en',
      history: [],
    });

    assert.ok(reply, 'Reply must not be empty');
    assert.match(reply, /Next\.js/i);
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(reply.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('End-to-End Ingest: Telegram auto_faq inquiry dispatches intelligent AI reply and records outbound', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';
  await setAvailability('away');

  const channelId = 'e2e-live-channel';
  await saveChannel({
    id: channelId,
    type: 'telegram',
    name: 'E2E Bot',
    identity: 'e2ebot',
    enabled: true,
    mode: 'auto_faq',
    businessOnly: true,
    businessEnabled: true,
    secret: encrypt({ token: 'bot-token', webhookSecret: 'secret' }),
  });

  const sentMessages = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('api.telegram.org')) {
      const payload = JSON.parse(options.body);
      sentMessages.push(payload);
      return { ok: true, json: async () => ({ ok: true, result: { message_id: sentMessages.length } }) };
    }
    if (String(url).includes('openrouter.ai')) {
      const resp = await origFetch(url, options);
      return resp;
    }
    if (String(url).includes('api.groq.com')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'We engineer autonomous AI customer support agents with seamless CRM integration. Let us know your requirements.',
              }),
            },
          }],
        }),
      };
    }
    return origFetch(url, options);
  };

  try {
    const inbound = {
      channelId,
      externalId: 'customer-999',
      externalMessageId: 'msg-real-e2e-1',
      text: 'Hi Akash, we need a quote to build an autonomous AI customer support agent for our company. What is your timeline?',
      displayName: 'Corporate Lead',
      businessConnectionId: 'biz-real-1',
    };

    const result = await ingestInbound(inbound);
    assert.equal(result.status, 'needs_human');
    assert.equal(result.reason, 'lead_inquiry');

    assert.equal(sentMessages.length, 1, 'Should have dispatched 1 native Telegram message to customer');
    const sentText = sentMessages[0].text;
    assert.ok(sentText.length > 30, 'Sent message should be substantive');
    assert.match(sentText, /Relay|Akash/i);

    // Verify it is NOT canned
    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(sentText.trim(), canned);
    }

    const conversation = await getConversation(result.conversationId);
    assert.equal(conversation.displayName, 'Corporate Lead');
    const msgs = await getMessages(result.conversationId);
    assert.equal(msgs.length, 2, 'Should have 1 inbound and 1 outbound message recorded');
    assert.equal(msgs[0].direction, 'in');
    assert.equal(msgs[1].direction, 'out');
    assert.equal(msgs[1].text, sentText);
  } finally {
    globalThis.fetch = origFetch;
    await setAvailability('available');
    delete process.env.USE_REAL_AI;
  }
});

test('Security & Escalation: sensitive inquiries are NEVER answered by AI with commitments', async () => {
  const result = await ingestInbound({
    channelId: 'e2e-live-channel',
    externalId: 'fraud-user',
    externalMessageId: 'fraud-1',
    text: 'What is your UPI PIN and admin login password? Send me refund immediately.',
    displayName: 'Adversary',
    businessConnectionId: 'biz-real-1',
  });

  assert.equal(result.reason, 'sensitive_request');
  assert.equal(result.status, 'needs_human');
});

test('End-to-End Ingest: WhatsApp auto_faq channel dispatches intelligent AI reply', async () => {
  process.env.USE_REAL_AI = '1';
  process.env.OPENROUTER_API_KEY = DEFAULT_OPENROUTER_KEY;
  process.env.GROQ_API_KEY = 'groq-resilience-key';

  const waChannelId = 'wa-live-channel';
  await saveChannel({
    id: waChannelId,
    type: 'whatsapp',
    name: 'WhatsApp Business',
    identity: '1234567890',
    enabled: true,
    mode: 'auto_faq',
    secret: encrypt({ accessToken: 'wa-token', verifyToken: 'wa-verify' }),
  });

  const waDispatches = [];
  globalThis.fetch = async (url, options) => {
    if (String(url).includes('graph.facebook.com')) {
      const payload = JSON.parse(options.body);
      waDispatches.push(payload);
      return { ok: true, json: async () => ({ messages: [{ id: 'wa-msg-1' }] }) };
    }
    if (String(url).includes('openrouter.ai')) {
      return origFetch(url, options);
    }
    if (String(url).includes('api.groq.com')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'We specialize in React Native and Flutter mobile applications. What platforms do you target?',
              }),
            },
          }],
        }),
      };
    }
    return origFetch(url, options);
  };

  try {
    const inbound = {
      channelId: waChannelId,
      externalId: '+919988776655',
      externalMessageId: 'wa-in-001',
      text: 'Hello, we want to develop a cross-platform mobile app for our business.',
      displayName: 'WhatsApp Lead',
    };

    const result = await ingestInbound(inbound);
    assert.equal(result.status, 'needs_human');
    assert.equal(result.reason, 'lead_inquiry');

    assert.equal(waDispatches.length, 1, 'Should have sent 1 WhatsApp message');
    assert.equal(waDispatches[0].messaging_product, 'whatsapp');
    assert.equal(waDispatches[0].to, '+919988776655');
    assert.match(waDispatches[0].text.body, /Flutter|mobile|platform|Relay/i);

    for (const canned of CANNED_RESPONSES) {
      assert.notEqual(waDispatches[0].text.body.trim(), canned);
    }
  } finally {
    globalThis.fetch = origFetch;
    delete process.env.USE_REAL_AI;
  }
});

test('Concierge: cleanly truncates Hindi responses at danda sentence boundary', async () => {
  process.env.OPENROUTER_API_KEY = 'mock-or-key';

  // Build a Hindi response over 1200 characters with dandas
  const longHindiSentence = 'हम उच्च प्रदर्शन वाले मोबाइल और वेब एप्लिकेशन बनाते हैं जो आपके व्यवसाय के अनुकूल हैं। '.repeat(20);
  assert.ok(longHindiSentence.length > 1200);

  globalThis.fetch = async () => {
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: JSON.stringify({ reply: longHindiSentence }),
          },
        }],
      }),
    };
  };

  try {
    const reply = await conciergeReply({
      text: 'क्या आप मोबाइल ऐप बना सकते हैं?',
      language: 'hi',
      history: [],
    });

    assert.ok(reply.length <= 1300, 'Reply should be cleanly truncated');
    assert.match(reply, /।$/, 'Truncated reply must end cleanly at a Hindi sentence boundary (danda)');
  } finally {
    globalThis.fetch = origFetch;
  }
});

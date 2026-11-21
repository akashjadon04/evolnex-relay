import test from 'node:test';
import assert from 'node:assert/strict';
import { chatCompletion, getAiProviders, safeParseJson, DEFAULT_OPENROUTER_KEY } from './ai.mjs';

test('DEFAULT_OPENROUTER_KEY matches expected free key', () => {
  assert.equal(DEFAULT_OPENROUTER_KEY, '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');
});

test('safeParseJson correctly handles valid JSON, markdown fences, and mixed text', () => {
  // Pure JSON
  assert.deepEqual(safeParseJson('{"reply":"Hello"}'), { reply: 'Hello' });
  assert.deepEqual(safeParseJson('{"id":"faq-1","confidence":"high"}'), { id: 'faq-1', confidence: 'high' });

  // Markdown code blocks
  assert.deepEqual(safeParseJson('```json\n{"reply":"Hello fenced"}\n```'), { reply: 'Hello fenced' });
  assert.deepEqual(safeParseJson('```\n{"reply":"No lang fenced"}\n```'), { reply: 'No lang fenced' });

  // Leading/trailing conversational text
  assert.deepEqual(safeParseJson('Here is the JSON answer:\n{"reply":"Mixed"}\nHope this helps!'), { reply: 'Mixed' });

  // Empty or non-JSON
  assert.deepEqual(safeParseJson(''), {});
  assert.deepEqual(safeParseJson(null), {});
  assert.deepEqual(safeParseJson(undefined), {});
  assert.deepEqual(safeParseJson('not a json object at all'), {});
});

test('getAiProviders prioritizes OpenRouter and configures openrouter/free by default', () => {
  const origOR = process.env.OPENROUTER_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origORModel = process.env.OPENROUTER_MODEL;
  const origGroqModel = process.env.GROQ_MODEL;

  const origVERCEL = process.env.VERCEL;
  const origNODE_ENV = process.env.NODE_ENV;

  try {
    // Both configured
    process.env.OPENROUTER_API_KEY = 'or-test-key';
    process.env.GROQ_API_KEY = 'groq-test-key';
    delete process.env.OPENROUTER_MODEL;
    delete process.env.GROQ_MODEL;

    const providers = getAiProviders();
    assert.equal(providers.length, 2);
    assert.equal(providers[0].name, 'OpenRouter');
    assert.equal(providers[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(providers[0].model, 'openrouter/free');
    assert.equal(providers[0].headers.Authorization, 'Bearer or-test-key');
    assert.equal(providers[0].headers['HTTP-Referer'], 'https://evolnex.digital');
    assert.equal(providers[0].headers['X-Title'], 'Evolnex Relay');

    assert.equal(providers[1].name, 'Groq');
    assert.equal(providers[1].url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(providers[1].model, 'qwen/qwen3.8-27b');
    assert.equal(providers[1].headers.Authorization, 'Bearer groq-test-key');

    // Only Groq configured (e.g. In existing Groq unit tests) -> does not inject default OpenRouter
    delete process.env.OPENROUTER_API_KEY;
    const groqOnly = getAiProviders();
    assert.equal(groqOnly.length, 1);
    assert.equal(groqOnly[0].name, 'Groq');

    // Neither configured in non-production -> empty
    delete process.env.GROQ_API_KEY;
    delete process.env.VERCEL;
    delete process.env.NODE_ENV;
    const noProviders = getAiProviders();
    assert.equal(noProviders.length, 0);

    // In production without explicit key -> uses default free OpenRouter key
    process.env.VERCEL = '1';
    const prodProviders = getAiProviders();
    assert.equal(prodProviders.length, 1);
    assert.equal(prodProviders[0].name, 'OpenRouter');
    assert.equal(prodProviders[0].headers.Authorization, `Bearer ${DEFAULT_OPENROUTER_KEY}`);
  } finally {
    if (origOR !== undefined) process.env.OPENROUTER_API_KEY = origOR; else delete process.env.OPENROUTER_API_KEY;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq; else delete process.env.GROQ_API_KEY;
    if (origORModel !== undefined) process.env.OPENROUTER_MODEL = origORModel; else delete process.env.OPENROUTER_MODEL;
    if (origGroqModel !== undefined) process.env.GROQ_MODEL = origGroqModel; else delete process.env.GROQ_MODEL;
    if (origVERCEL !== undefined) process.env.VERCEL = origVERCEL; else delete process.env.VERCEL;
    if (origNODE_ENV !== undefined) process.env.NODE_ENV = origNODE_ENV; else delete process.env.NODE_ENV;
  }
});

test('chatCompletion succeeds with OpenRouter when primary', async () => {
  const origOR = process.env.OPENROUTER_API_KEY;
  const origFetch = globalThis.fetch;
  process.env.OPENROUTER_API_KEY = 'mock-or-key';

  let capturedBody;
  let capturedHeaders;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    capturedHeaders = options.headers;
    capturedBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: '{"reply":"Response from OpenRouter free"}' } }],
      }),
    };
  };

  const origVERCEL = process.env.VERCEL;
  const origNODE_ENV = process.env.NODE_ENV;

  try {
    const result = await chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
      maxTokens: 1500,
    });
    assert.equal(result.provider, 'OpenRouter');
    assert.equal(result.content, '{"reply":"Response from OpenRouter free"}');
    assert.equal(capturedBody.model, 'openrouter/free');
    assert.equal(capturedBody.max_completion_tokens, 1500);
    assert.equal(capturedHeaders.Authorization, 'Bearer mock-or-key');
  } finally {
    globalThis.fetch = origFetch;
    if (origOR !== undefined) process.env.OPENROUTER_API_KEY = origOR; else delete process.env.OPENROUTER_API_KEY;
  }
});

test('chatCompletion falls back gracefully from OpenRouter to Groq when OpenRouter fails', async () => {
  const origOR = process.env.OPENROUTER_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origFetch = globalThis.fetch;
  const origError = console.error;

  process.env.OPENROUTER_API_KEY = 'mock-or-key';
  process.env.GROQ_API_KEY = 'mock-groq-key';

  const errorsLogged = [];
  console.error = (...args) => errorsLogged.push(args.join(' '));

  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(url);
    if (url.includes('openrouter.ai')) {
      return {
        ok: false,
        status: 429,
        text: async () => 'Rate limit exceeded',
      };
    }
    if (url.includes('api.groq.com')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: '{"reply":"Response from Groq fallback"}' } }],
        }),
      };
    }
    throw new Error('Unexpected url: ' + url);
  };

  const origVERCEL = process.env.VERCEL;
  const origNODE_ENV = process.env.NODE_ENV;

  try {
    const result = await chatCompletion({
      messages: [{ role: 'user', content: 'Hello' }],
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0], 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(calls[1], 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(result.provider, 'Groq');
    assert.equal(result.content, '{"reply":"Response from Groq fallback"}');
    assert.equal(errorsLogged.some(e => e.includes('OpenRouter completion failed: HTTP 429')), true);
  } finally {
    globalThis.fetch = origFetch;
    console.error = origError;
    if (origOR !== undefined) process.env.OPENROUTER_API_KEY = origOR; else delete process.env.OPENROUTER_API_KEY;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq; else delete process.env.GROQ_API_KEY;
  }
});

test('conciergeReply uses OpenRouter when configured and strips markdown fences', async () => {
  const { conciergeReply } = await import('./concierge.mjs');
  const origOR = process.env.OPENROUTER_API_KEY;
  const origFetch = globalThis.fetch;

  process.env.OPENROUTER_API_KEY = 'test-or-key';
  let capturedBody;
  let capturedUrl;

  globalThis.fetch = async (url, options) => {
    capturedUrl = url;
    capturedBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{
          message: {
            content: '```json\n{\n  "reply": "We can build your full-stack SaaS platform using Next.js and Node.js."\n}\n```',
          },
        }],
      }),
    };
  };

  try {
    const reply = await conciergeReply({ text: 'Can you develop a full stack SaaS platform?' });
    assert.equal(capturedUrl, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(capturedBody.model, 'openrouter/free');
    assert.equal(capturedBody.max_completion_tokens, 1500);
    assert.match(reply, /Relay/);
    assert.match(reply, /full-stack SaaS platform using Next\.js/);
  } finally {
    globalThis.fetch = origFetch;
    if (origOR !== undefined) process.env.OPENROUTER_API_KEY = origOR; else delete process.env.OPENROUTER_API_KEY;
  }
});

test('conciergeReply gracefully falls back from OpenRouter error to Groq', async () => {
  const { conciergeReply } = await import('./concierge.mjs');
  const origOR = process.env.OPENROUTER_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origFetch = globalThis.fetch;
  const origError = console.error;

  process.env.OPENROUTER_API_KEY = 'test-or-key';
  process.env.GROQ_API_KEY = 'test-groq-key';

  const errors = [];
  console.error = (...args) => errors.push(args.join(' '));

  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push(url);
    if (url.includes('openrouter.ai')) {
      return { ok: false, status: 500, text: async () => 'OpenRouter upstream error' };
    }
    if (url.includes('api.groq.com')) {
      return {
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ reply: 'We build native and cross-platform apps.' }) } }],
        }),
      };
    }
    throw new Error('Unexpected URL: ' + url);
  };

  try {
    const reply = await conciergeReply({ text: 'Do you make mobile apps?' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0], 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(calls[1], 'https://api.groq.com/openai/v1/chat/completions');
    assert.match(reply, /native and cross-platform apps/);
    assert.equal(errors.some(e => e.includes('OpenRouter completion failed: HTTP 500')), true);
  } finally {
    globalThis.fetch = origFetch;
    console.error = origError;
    if (origOR !== undefined) process.env.OPENROUTER_API_KEY = origOR; else delete process.env.OPENROUTER_API_KEY;
    if (origGroq !== undefined) process.env.GROQ_API_KEY = origGroq; else delete process.env.GROQ_API_KEY;
  }
});



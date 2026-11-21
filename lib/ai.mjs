export const DEFAULT_OPENROUTER_KEY = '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';

export function getAiProviders() {
  const providers = [];
  // Use explicitly configured key, or default key in production environments.
  // In local test environments without explicit AI keys, do not default to prevent unwanted external network calls.
  const isProduction = Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production');
  const openRouterKey = process.env.OPENROUTER_API_KEY || (isProduction ? DEFAULT_OPENROUTER_KEY : null);
  const groqKey = process.env.GROQ_API_KEY;

  if (openRouterKey) {
    providers.push({
      name: 'OpenRouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${openRouterKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://evolnex.digital',
        'X-Title': 'Evolnex Relay',
      },
      model: process.env.OPENROUTER_MODEL || 'openrouter/free',
    });
  }

  if (groqKey) {
    providers.push({
      name: 'Groq',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${groqKey}`,
        'Content-Type': 'application/json',
      },
      model: process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
    });
  }

  return providers;
}

export function safeParseJson(raw) {
  if (!raw || typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const cleaned = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      const match = trimmed.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return JSON.parse(match[0]);
        } catch {}
      }
    }
  }
  return {};
}

export async function chatCompletion({ messages, responseFormat, temperature = 0, maxTokens = 1500, timeoutMs = 15000 }) {
  const providers = getAiProviders();
  if (!providers.length) return null;

  let lastError = null;
  for (const provider of providers) {
    try {
      const body = {
        model: provider.model,
        messages,
        temperature,
        max_completion_tokens: maxTokens,
      };
      if (responseFormat) {
        body.response_format = responseFormat;
      }
      if (provider.name === 'Groq') {
        body.reasoning_effort = 'low';
      }

      const response = await fetch(provider.url, {
        method: 'POST',
        headers: provider.headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw new Error(`HTTP ${response.status}: ${errText.slice(0, 300)}`);
      }

      const result = await response.json();
      const content = result.choices?.[0]?.message?.content;
      if (content !== undefined && content !== null) {
        return { content, provider: provider.name };
      }
      throw new Error('Empty completion choices');
    } catch (err) {
      lastError = err;
      console.error(`[Relay AI] ${provider.name} completion failed:`, err.message);
    }
  }

  if (lastError) {
    console.error('[Relay AI] All AI providers exhausted');
  }
  return null;
}

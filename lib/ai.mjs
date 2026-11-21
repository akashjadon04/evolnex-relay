export const DEFAULT_OPENROUTER_KEY = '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';

export function getAiProviders() {
  const providers = [];
  // Use explicitly configured key, or default key in production environments or when USE_REAL_AI is enabled.
  // In local test environments without explicit AI keys, do not default to prevent unwanted external network calls.
  const isProduction = Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production' || process.env.USE_REAL_AI);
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
  // Strip reasoning / thinking tags from reasoning models before processing JSON
  const cleanedThinking = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const trimmed = cleanedThinking;

  const normalize = obj => {
    if (obj && typeof obj === 'object') {
      if (!obj.reply) {
        const alt = obj.response || obj.message || obj.answer || obj.text;
        if (typeof alt === 'string') obj.reply = alt;
      }
    }
    return obj;
  };

  try {
    return normalize(JSON.parse(trimmed));
  } catch {
    const cleaned = trimmed
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return normalize(JSON.parse(cleaned));
    } catch {
      const match = trimmed.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return normalize(JSON.parse(match[0]));
        } catch {}
      }
      // If closing brace or quotes were truncated by model output limits, attempt repair
      const partialMatch = trimmed.match(/\{[\s\S]*/);
      if (partialMatch) {
        try { return normalize(JSON.parse(partialMatch[0] + '}')); } catch {}
        try { return normalize(JSON.parse(partialMatch[0] + '"}')); } catch {}
      }
      // Extract reply string directly via regex if JSON object parsing failed
      const replyMatch = trimmed.match(/"(?:reply|response|message|text|answer)"\s*:\s*"((?:[^"\\]|\\.)*)/i);
      if (replyMatch && replyMatch[1]) {
        try {
          return { reply: JSON.parse(`"${replyMatch[1]}"`) };
        } catch {
          return { reply: replyMatch[1] };
        }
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
    for (let attempt = 0; attempt <= 1; attempt++) {
      try {
        if (attempt > 0) {
          await new Promise(r => setTimeout(r, 1000));
        }
        const body = {
          model: provider.model,
          messages,
          temperature,
          max_completion_tokens: maxTokens,
        };
        if (responseFormat) {
          // Groq only supports json_object; OpenRouter supports json_schema
          if (provider.name === 'Groq' && responseFormat.type === 'json_schema') {
            body.response_format = { type: 'json_object' };
          } else {
            body.response_format = responseFormat;
          }
        }

        const response = await fetch(provider.url, {
          method: 'POST',
          headers: provider.headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          const error = new Error(`HTTP ${response.status}: ${errText.slice(0, 300)}`);
          error.status = response.status;
          throw error;
        }

        const result = await response.json();
        if (result.error) {
          throw new Error(`API error: ${result.error.message || JSON.stringify(result.error)}`);
        }
        const content = result.choices?.[0]?.message?.content;
        if (content !== undefined && content !== null && content !== '') {
          return { content, provider: provider.name };
        }
        if (result.choices?.[0]?.text) {
          return { content: result.choices[0].text, provider: provider.name };
        }
        throw new Error(`Empty completion choices: ${JSON.stringify(result).slice(0, 150)}`);
      } catch (err) {
        lastError = err;
        if (attempt === 0 && (err.status === 502 || err.status === 503 || err.status === 504)) {
          continue;
        }
        console.error(`[Relay AI] ${provider.name} completion failed:`, err.message);
        break;
      }
    }
  }

  if (lastError) {
    console.error('[Relay AI] All AI providers exhausted');
  }
  return null;
}

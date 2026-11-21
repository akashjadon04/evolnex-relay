import { chatCompletion, getAiProviders, safeParseJson } from './ai.mjs';

const acknowledgement = /^(?:ok+ay*|ok+y+|k+|alright+|fine|sure|yes|yep|yeah|thanks?|thank you|got it|done|hmm+|h(aa|an)+|th[ie]k(?: hai)?|ach+a+|acha+|theek|👍+|👌+)\s*[.!?]*$/i;
const greeting = /^(?:h+i+|hello+|hey+|good\s+(?:morning|afternoon|evening)|namaste|namaskar|h+[ae]llo+|नमस्ते|हेलो|हाय)\s*[!.?]*$/i;
const riskyOutput = /\b(?:refund|payment\s+(?:is\s+|has\s+been\s+)?(?:confirmed|received|verified|processed|successful|done|completed)|(?:confirm|verify|process|send|receive|make)\s+(?:the\s+|your\s+|a\s+)?payment|paid|upi|qr|password|credential|account transfer|bgmi|game account|gaming account|order confirmed|access granted|i am akash|i'm akash|i have approved|guarantee|guaranteed)\b|रिफंड|भुगतान\s+(?:सफल|प्राप्त|हो\s+गया)|पासवर्ड|ओटीपी|खाता\s+ट्रांसफर|गेम\s+आईडी/i;

export const isConversationalFiller = text => {
  const str = String(text || '').trim();
  if (str.split(/\s+/).length > 3) return false;
  return acknowledgement.test(str) || greeting.test(str);
};

function scrub(value) {
  return String(value || '').slice(0, 800)
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, '[phone or number]')
    .replace(/https?:\/\/\S+/g, '[link]');
}

function wording(language, kind, hasSpoken = false) {
  const variants = {
    en: {
      hello: hasSpoken ? "Hello! How can I help you?" : "Hi! I'm Relay, AI assistant to Akash Jadon at Evolnex Technologies. How can I help you today?",
      okay: hasSpoken ? "Understood! Is there anything else I can help with?" : "Understood! I'm Relay, Akash's assistant at Evolnex. Is there anything else I can help with?",
      waiting: hasSpoken ? "Got it. Akash has been looped in; I can still assist with general questions in the meantime. What would you like to know?" : "I'm Relay, Akash's assistant. Akash has been notified to review this; I'm here to assist with general questions in the meantime. What can I help with?",
      clarify: hasSpoken ? "Tell me a little more about what you need, and I'll be happy to help." : "I'm Relay, Akash's assistant at Evolnex Technologies. Tell me a little more about what you need, and I'll be happy to help.",
    },
    hinglish: {
      hello: hasSpoken ? 'Hi! Main aapki kaise help kar sakta hoon?' : 'Hi! Main Relay hoon, Akash Jadon ka AI assistant (Evolnex Technologies). Main aapki kaise help kar sakta hoon?',
      okay: hasSpoken ? 'Theek hai! Aur kuch poochhna ho toh batayein.' : 'Theek hai! Main Relay hoon, Akash ka assistant. Aur kuch poochhna ho toh batayein.',
      waiting: hasSpoken ? 'Theek hai. Akash ko inform kar diya hai; tab tak main aapke sawaalon mein help kar sakta hoon. Aur kya batana chahenge?' : 'Main Relay hoon, Akash ka assistant. Akash ko aapke message ke baare mein notify kar diya hai; tab tak main general sawaalon mein help kar sakta hoon.',
      clarify: hasSpoken ? 'Thoda aur batayein ki aapko kis cheez mein help chahiye, main batata hoon.' : 'Main Relay hoon, Akash ka assistant. Thoda aur batayenge ki aapko kis cheez mein help chahiye?',
    },
    hi: {
      hello: hasSpoken ? 'नमस्ते! बताइए, मैं आपकी कैसे मदद कर सकता हूँ?' : 'नमस्ते! मैं Relay हूँ, आकाश जादौन (Evolnex Technologies) का AI सहायक। मैं आपकी क्या मदद कर सकता हूँ?',
      okay: hasSpoken ? 'ठीक है! अगर कुछ और पूछना हो तो बताएं।' : 'ठीक है! मैं Relay हूँ, आकाश का सहायक। क्या मैं किसी और बात में मदद कर सकता हूँ?',
      waiting: hasSpoken ? 'ठीक है। आकाश को सूचना दे दी गई है; तब तक मैं आपके सवालों में मदद कर सकता हूँ।' : 'मैं Relay हूँ, आकाश का सहायक। आकाश को सूचित कर दिया गया है; तब तक मैं आपकी मदद के लिए यहाँ हूँ।',
      clarify: hasSpoken ? 'कृपया थोड़ा और बताएं कि आपको किस बारे में सहायता चाहिए।' : 'मैं Relay हूँ, आकाश का सहायक। कृपया थोड़ा और बताइए कि आपको किस बारे में मदद चाहिए।',
    },
  };
  return (variants[language] || variants.en)[kind];
}

export async function conciergeReply({ text, language = 'en', waitingForAkash = false, history = [], knowledge = [] }) {
  const message = String(text || '').trim();
  const hasPriorAssistantReply = history.some(item => item.direction === 'out');

  if (acknowledgement.test(message) && message.split(/\s+/).length <= 3) {
    return wording(language, waitingForAkash ? 'waiting' : 'okay', hasPriorAssistantReply);
  }
  if (greeting.test(message) && message.split(/\s+/).length <= 3) {
    return wording(language, 'hello', hasPriorAssistantReply);
  }
  const providers = getAiProviders();
  if (!providers.length) {
    return wording(language, waitingForAkash ? 'waiting' : 'clarify', hasPriorAssistantReply);
  }

  const recent = history.slice(-8).map(item => ({
    who: item.direction === 'out' ? 'Relay (assistant)' : 'visitor',
    text: scrub(item.text)
  }));
  const knowledgeSummary = Array.isArray(knowledge) && knowledge.length
    ? `\nApproved business facts:\n${knowledge.slice(0, 10).map(k => `- ${k.question}: ${k.answer}`).join('\n')}`
    : '';

  try {
    const completion = await chatCompletion({
      messages: [
        { role: 'system', content: `You are Relay, the intelligent AI assistant to Akash Jadon at Evolnex Technologies (evolnex.digital).
You communicate in ${language === 'hi' ? 'Hindi' : language === 'hinglish' ? 'Hinglish' : 'English'}.

About Evolnex Technologies:
- Premium digital engineering and AI systems studio founded by Akash Jadon.
- Core capabilities: Full-stack web applications (React, Next.js, Node.js, Python), Cross-platform mobile apps (Flutter, Kotlin, iOS/Android), Autonomous AI integrations & agent workflows, and UI/UX design.
- Flagship products & proofs: AstraQuote (B2B Lead Engine & real-time quotation automation), Evolnex Relay (omnichannel edge routing gateway with AES-256-GCM encryption), and multi-agent collective frameworks.
- Delivery Model: Sprint-based fixed milestones, transparent updates, and production-grade architecture.
${knowledgeSummary}

Conversational Guidelines:
- Act as an intelligent, warm, and highly capable assistant.
- ${hasPriorAssistantReply ? "You have ALREADY introduced yourself earlier in this chat. DO NOT say 'I am Relay' or introduce yourself again. Speak directly and naturally to continue the conversation." : "Briefly introduce yourself on this first message as Relay, Akash's assistant at Evolnex."}
- If the visitor describes a project or asks for help: Enthusiastically discuss how Evolnex can build it, mention relevant tech (e.g. Flutter for mobile, Next.js for web, AI APIs), and ask 1 specific question about their requirements or timeline.
- If the visitor asks about past work, portfolio, or case studies: Highlight AstraQuote and Evolnex Relay, and offer to share relevant technical architecture or demo walkthroughs.
- If the visitor asks about pricing, rates, or hiring: Explain that we work on fixed-price milestones tailored to scope, let them know you have alerted Akash with their inquiry, and ask for details so Akash can share an accurate estimate.
- ${waitingForAkash ? "Akash has been alerted and will review this chat directly. Reassure the visitor that Akash is looped in, and continue being helpful with any other details they share." : ""}
- Keep replies concise and natural (2 to 3 sentences, around 40 to 80 words).
- Security rules: Never ask for or give passwords, OTPs, or financial secrets. Never promise binding contracts or legal guarantees. Never claim you are Akash himself.
Return JSON with only {"reply": "..."}.` },
        { role: 'user', content: JSON.stringify({ recent, currentMessage: scrub(message) }) },
      ],
      responseFormat: {
        type: 'json_schema',
        json_schema: {
          name: 'relay_concierge',
          strict: true,
          schema: { type: 'object', properties: { reply: { type: 'string' } }, required: ['reply'], additionalProperties: false },
        },
      },
      temperature: 0.3,
      maxTokens: 1500,
      timeoutMs: 15000,
    });

    if (!completion) {
      return wording(language, waitingForAkash ? 'waiting' : 'clarify', hasPriorAssistantReply);
    }

    const parsed = safeParseJson(completion.content);
    let reply = String(parsed.reply || parsed.response || parsed.message || parsed.answer || parsed.text || '').trim();
    if (!reply && typeof parsed === 'object' && parsed !== null) {
      const vals = Object.values(parsed);
      if (vals.length === 1 && typeof vals[0] === 'string') {
        reply = vals[0].trim();
      }
    }
    if (!reply && typeof completion.content === 'string') {
      const rawWithoutThink = completion.content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      const unquoted = rawWithoutThink.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      if (unquoted && !unquoted.startsWith('{') && unquoted.length <= 1500) {
        reply = unquoted;
      }
    }

    reply = reply.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    if (!reply || riskyOutput.test(reply)) {
      return wording(language, waitingForAkash ? 'waiting' : 'clarify', hasPriorAssistantReply);
    }

    // Never discard an intelligent response for length; cleanly truncate if it exceeds 1200 characters
    if (reply.length > 1200) {
      const truncated = reply.slice(0, 1200);
      const lastSentence = Math.max(
        truncated.lastIndexOf('. '),
        truncated.lastIndexOf('? '),
        truncated.lastIndexOf('! '),
        truncated.lastIndexOf('। '),
        truncated.lastIndexOf('।\n')
      );
      reply = lastSentence > 200 ? truncated.slice(0, lastSentence + 1) : truncated;
    }

    // Only introduce if it's the very first assistant turn and the LLM didn't mention it
    if (!hasPriorAssistantReply && !/relay|रिले/i.test(reply)) {
      const intro = language === 'hi' ? 'नमस्ते, मैं Relay हूँ, आकाश का सहायक।' :
        language === 'hinglish' ? 'Hi, main Relay hoon, Akash ka assistant.' : "Hi, I'm Relay, Akash's assistant.";
      reply = `${intro} ${reply}`;
    }
    return reply;
  } catch (err) {
    console.error('[Relay AI] Concierge error:', err.message);
    return wording(language, waitingForAkash ? 'waiting' : 'clarify', hasPriorAssistantReply);
  }
}

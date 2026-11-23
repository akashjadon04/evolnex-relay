import { chatCompletion, getAiProviders, safeParseJson } from './ai.mjs';

const acknowledgement = /^(?:ok+ay*|ok+y+|k+|alright+|fine|sure|yes|yep|yeah|thanks?|thank you|got it|done|hmm+|h(aa|an)+|th[ie]k(?: hai)?|ach+a+|acha+|theek|theek hai|thik hai|sahi hai|👍+|👌+)\s*[.!?]*$/i;
const greeting = /^(?:h+i+|hello+|hey+|good\s+(?:morning|afternoon|evening)|namaste|namaskar|h+[ae]llo+|नमस्ते|हेलो|हाय|yo|sup)\s*[!.?]*$/i;
const riskyOutput = /\b(?:refund|payment\s+(?:is\s+|has\s+been\s+)?(?:confirmed|received|verified|processed|successful|done|completed)|(?:confirm|verify|process|send|receive|make)\s+(?:the\s+|your\s+|a\s+)?payment|paid|upi|qr|password|credential|account transfer|bgmi|game account|gaming account|order confirmed|access granted|i am akash|i'm akash|i have approved|guarantee|guaranteed)\b|रिफंड|भुगतान\s+(?:सफल|प्राप्त|हो\s+गया)|पासवर्ड|ओटीपी|खाता\s+ट्रांसफर|गेम\s+आईडी/i;

export const frankLanguagePattern = /\b(bhai|bro|yaar|dost|kya haal|kaisa hai|kaise ho|kaha hai|kidhar hai|sun|bol|free hai|kya kar raha|kya chal raha|oye|arre|scene|kuch nahi|akash hai|akash kidhar|akash kahan|akash abhi|akash bro|akash bhai|tu kaun|tu kon|kaun hai|who are you|who this|naam kya|tera naam|who r u|ur name|your name|bot hai|bot ho|dude|man|sup|whats up|what's up|wazzup|yo|hmu|ping me|phone kar|call kar)\b/i;

export const importantMessagePattern = /\b(urgent|urgently|emergency|asap|critical|priority|crucial|immediate|immediately)\b|\b(?:call\s+(?:me|back|karo|kar|karna)|phone\s+(?:karo|kar|karna|uthana|utha)|ring\s+me)\b|\b(?:bol\s+(?:dena|diyo)|bata\s+dena|kehna|inform|tell)\s+(?:akash|him|unhe|usko)\b|\b(?:akash|him|unhe|usko)\s+(?:bolna|kehna|bata\s+dena|ko\s+bol|se\s+bol)\b|\b(zaroori|jaruri|turant|jaldi)\s+(?:kaam|baat|hai|message)?\b|\b(?:contract|agreement|payment\s+received|deal|invoice|server\s+down|bug|production|partnership|press|media|interview)\b|\b(?:message\s+(?:for|to)\s+akash|akash\s+ke\s+liye\s+message)\b/i;

export const serviceInquiryPattern = /\b(price|pricing|quote|quotation|cost|rate|rates|budget|hire|hiring|project|develop|development|website|web app|mobile app|android|ios|flutter|build|create|redesign|contract|timeline|estimate|services|automation|agent|software|app|saas|tech stack|stack|mvp|consulting)\b|प्राइस|खर्च|वेबसाइट|ऐप|बनाना|काम/i;

export const asksAkashPresence = /\b(akash\s+(?:abhi\s+)?(?:hai|kahan|kidhar|free)|kahan\s+hai\s+akash|kidhar\s+hai\s+akash|where(?:\s+is|'s)\s+akash|is\s+akash\s+(?:around|there|free|available))\b/i;

export const asksIdentity = /\b(tu\s+kaun|tu\s+kon|kaun\s+hai\s+tu|tera\s+naam\s+kya|naam\s+kya\s+hai|who\s+are\s+you|who\s+is\s+this|who\s+this|who\s+r\s+u|what\s+is\s+your\s+name|what's\s+your\s+name|bot\s+hai|bot\s+ho)\b/i;

export const isFrankLanguage = text => frankLanguagePattern.test(String(text || ''));
export const isImportantMessage = text => importantMessagePattern.test(String(text || ''));
export const isServiceInquiry = text => serviceInquiryPattern.test(String(text || ''));

export const isConversationalFiller = text => {
  const str = String(text || '').trim();
  if (str.split(/\s+/).length > 3) return false;
  return acknowledgement.test(str) || greeting.test(str);
};

export function hasAskedWhatTheyNeed(history) {
  return history.some(item =>
    item.direction === 'out' &&
    /\b(aap(?:ko)?\s+(?:kya\s+)?kaam|kya\s+kaam\s+hai|how\s+can\s+i\s+help|what\s+(?:can|would)\s+you\s+like|what\s+(?:do\s+)?you\s+need|anything\s+else\s+i\s+can\s+help|help\s+kar\s+sakta|help\s+chahiye|batayein\s+kya\s+kaam)\b/i.test(item.text)
  );
}

export function normalizeForDedupe(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^\w\s\u0900-\u097f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isDuplicateOfRecent(reply, recentOutbounds) {
  const normReply = normalizeForDedupe(reply);
  if (!normReply) return false;
  for (const prev of recentOutbounds) {
    const normPrev = normalizeForDedupe(prev);
    if (!normPrev) continue;
    if (normReply === normPrev) return true;
    if (normReply.length > 20 && normPrev.length > 20) {
      if (normReply.includes(normPrev) || normPrev.includes(normReply)) {
        const ratio = Math.min(normReply.length, normPrev.length) / Math.max(normReply.length, normPrev.length);
        if (ratio > 0.8) return true;
      }
    }
  }
  return false;
}

export function pickNonRepeating(candidates, recentOutbound = []) {
  const normPast = recentOutbound.map(normalizeForDedupe);
  for (const cand of candidates) {
    if (!normPast.includes(normalizeForDedupe(cand))) {
      return cand;
    }
  }
  return candidates[candidates.length - 1];
}

function scrub(value) {
  return String(value || '').slice(0, 800)
    .replace(/\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\+?\d[\d\s().-]{8,}\d/g, '[phone or number]')
    .replace(/https?:\/\/\S+/g, '[link]');
}

const wordingPools = {
  en: {
    hello: [
      "Hi! I'm Relay, Akash's assistant. How can I help you?",
      "Hello! How can I help you?",
      "Hey again! What can I do for you?",
      "Still here! Let me know if something comes up."
    ],
    okay: [
      "Understood! Is there anything else I can help with?",
      "Got it! Let me know if you need anything.",
      "All good! I'm here if anything comes up.",
      "Noted! Feel free to reach out anytime.",
      "👍"
    ],
    waiting: [
      "Got it. Akash has been looped in; I can still assist with general questions in the meantime. What would you like to know?",
      "Akash will review this as soon as he can. Let me know if you want to leave any more details for him in the meantime.",
      "Noted. I'll make sure Akash sees this.",
      "All set, Akash has the update."
    ],
    clarify: [
      "Tell me a little more about what you need, and I'll be happy to help.",
      "Let me know what you need assistance with, and I'll take care of it.",
      "How can I help you out today?"
    ],
    frank_presence: [
      "Akash is not present at the moment. Let me know what you need or what's up!",
      "Akash isn't around right now. If you want to leave a note or message for him, just let me know!",
      "As mentioned, Akash is away right now. Happy to take a message for him!"
    ],
    frank_identity: [
      "I'm Relay, Akash's personal AI assistant! Akash is not present at the moment, let me know what's up.",
      "I'm Akash's assistant bot! What can I help you with?"
    ],
    frank_casual: [
      "All good! Akash is not present at the moment, let me know what you need.",
      "Haha all good! Let me know if you have a message for Akash.",
      "Cool! I'm here if you need anything."
    ],
    important: [
      "Got it! I've alerted Akash with your message right away so he can get back to you as soon as possible.",
      "Noted, I've sent an urgent notification to Akash so he sees this promptly."
    ]
  },
  hinglish: {
    hello: [
      "Hi! Main Relay hoon, Akash ka AI assistant. Main aapki kaise help kar sakta hoon?",
      "Hi! Main aapki kaise help kar sakta hoon?",
      "Haanji batayein, koi help chahiye thi?",
      "Yahin hoon, batayein kya update hai."
    ],
    okay: [
      "Theek hai! Aur kuch poochhna ho toh batayein.",
      "Theek hai bhai, koi aur baat ho toh batana.",
      "Samajh gaya! Yahin hoon agar kuch kaam ho.",
      "Noted bhai, all good!",
      "👍"
    ],
    waiting: [
      "Theek hai. Akash ko inform kar diya hai; tab tak main aapke sawaalon mein help kar sakta hoon. Aur kya batana chahenge?",
      "Maine Akash ko update bhej diya hai; jaise hi unhe time milega check kar lenge. Tab tak koi aur baat ho toh batayein.",
      "Noted! Akash tak baat pahuncha di hai."
    ],
    clarify: [
      "Thoda aur batayein ki aapko kis cheez mein help chahiye, main batata hoon.",
      "Aap batayein aapko kya kaam hai, main help karta hoon."
    ],
    frank_presence: [
      "Akash abhi available nahi hai. Aap batayein aapko kya kaam tha?",
      "Bhai jaise bataya, Akash abhi bahar ya busy hai. Koi zaroori message ho toh bata do, unhe forward kar dunga.",
      "Akash abhi offline hai bhai. Koi baat un tak pahunchani ho toh batana."
    ],
    frank_identity: [
      "Main Relay hoon, Akash ka AI assistant. Akash abhi available nahi hai, aap batayein kya kaam hai?",
      "Main Akash ka personal assistant bot hoon! Koi message dena ho toh batao."
    ],
    frank_casual: [
      "Sab badhiya bhai! Akash abhi available nahi hai, aap batayein kya kaam tha?",
      "Haha theek hai bhai! Koi message dena ho Akash ko toh bata dena.",
      "Badiya! Yahin hoon agar kuch chahiye ho."
    ],
    important: [
      "Theek hai bhai, maine Akash ko alert bhej diya hai! Woh dekhte hi update karenge.",
      "Noted! Maine Akash ko turant notification bhej diya hai."
    ]
  },
  hi: {
    hello: [
      "नमस्ते! मैं Relay हूँ, आकाश जादौन का AI सहायक। मैं आपकी क्या मदद कर सकता हूँ?",
      "नमस्ते! बताइए, क्या काम था?",
      "हाँजी बताइए, कैसे मदद करूँ?",
      "मैं यहीं हूँ, बताइए क्या बात है।"
    ],
    okay: [
      "ठीक है! अगर कुछ और पूछना हो तो बताएं।",
      "जी ठीक है, कोई और बात हो तो जरूर बताइएगा।",
      "बिल्कुल! मैं यहीं हूँ अगर कुछ सहायता चाहिए।",
      "समझ गया! जब भी जरूरत हो बताएं।",
      "👍"
    ],
    waiting: [
      "ठीक है। आकाश को सूचना दे दी गई है; तब तक मैं आपके सवालों में मदद कर सकता हूँ।",
      "आकाश को सूचित कर दिया गया है; वे मौका मिलते ही देखेंगे। तब तक मैं आपकी मदद के लिए यहाँ हूँ।"
    ],
    clarify: [
      "कृपया थोड़ा और बताएं कि आपको किस बारे में सहायता चाहिए।",
      "आप बताएं आपको क्या सहायता चाहिए, मैं मदद करूँगा।"
    ],
    frank_presence: [
      "आकाश अभी उपलब्ध नहीं हैं। आप बताएं आपको क्या काम है?",
      "आकाश अभी व्यस्त हैं। कोई जरूरी संदेश हो तो बताइए, मैं उन तक पहुंचा दूंगा।"
    ],
    frank_identity: [
      "मैं Relay हूँ, आकाश का AI सहायक। आकाश अभी उपलब्ध नहीं हैं, आप बताएं क्या काम है?"
    ],
    frank_casual: [
      "सब बढ़िया! आकाश अभी उपलब्ध नहीं हैं। आप बताएं आपको क्या काम है?",
      "जी बिल्कुल! कोई संदेश हो तो बताएं।"
    ],
    important: [
      "ठीक है, मैंने आकाश को तुरंत सूचित कर दिया है! वे देखते ही संपर्क करेंगे।"
    ]
  }
};

function wording(language, kind, hasSpoken = false, recentOutbound = []) {
  const langKey = wordingPools[language] ? language : 'en';
  const pool = wordingPools[langKey][kind] || wordingPools.en[kind] || wordingPools.en.clarify;
  if (!hasSpoken && recentOutbound.length === 0) {
    if (kind === 'okay') {
      return langKey === 'hi' ? "ठीक है! मैं Relay हूँ, आकाश का सहायक। क्या मैं किसी और बात में मदद कर सकता हूँ?" :
        langKey === 'hinglish' ? "Theek hai! Main Relay hoon, Akash ka assistant. Aur kuch poochhna ho toh batayein." :
        "Understood! I'm Relay, Akash's assistant. Is there anything else I can help with?";
    }
    if (kind === 'hello') {
      return pool[0];
    }
    if (kind === 'clarify') {
      return langKey === 'hi' ? "मैं Relay हूँ, आकाश का सहायक। कृपया थोड़ा और बताइए कि आपको किस बारे में मदद चाहिए।" :
        langKey === 'hinglish' ? "Main Relay hoon, Akash ka assistant. Thoda aur batayenge ki aapko kis cheez mein help chahiye?" :
        "I'm Relay, Akash's assistant. Tell me a little more about what you need, and I'll be happy to help.";
    }
    if (kind === 'waiting') {
      return langKey === 'hi' ? "मैं Relay हूँ, आकाश का सहायक। आकाश को सूचित कर दिया गया है; तब तक मैं आपकी मदद के लिए यहाँ हूँ।" :
        langKey === 'hinglish' ? "Main Relay hoon, Akash ka assistant. Akash ko aapke message ke baare mein notify kar diya hai; tab tak main general sawaalon mein help kar sakta hoon." :
        "I'm Relay, Akash's assistant. Akash has been notified to review this; I'm here to assist with general questions in the meantime. What can I help with?";
    }
  }
  return pickNonRepeating(pool, recentOutbound);
}

function getFallbackReply(message, language, waitingForAkash, isImportant, isLead, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds) {
  const langKey = wordingPools[language] ? language : 'en';
  const pools = wordingPools[langKey] || wordingPools.en;

  if (isImportant) {
    return pickNonRepeating(pools.important, recentOutbound);
  }
  if (asksAkashPresence.test(message)) {
    return pickNonRepeating(pools.frank_presence, recentOutbound);
  }
  if (asksIdentity.test(message)) {
    return pickNonRepeating(pools.frank_identity, recentOutbound);
  }
  if (isFrankLanguage(message)) {
    if (alreadyAskedNeeds) {
      return pickNonRepeating(pools.frank_casual.slice(1), recentOutbound);
    }
    return pickNonRepeating(pools.frank_casual, recentOutbound);
  }
  return wording(language, waitingForAkash ? 'waiting' : 'clarify', hasPriorAssistantReply, recentOutbound);
}

export async function conciergeReply({ text, language = 'en', waitingForAkash = false, history = [], knowledge = [], isImportant = false, isLead = false }) {
  const message = String(text || '').trim();
  const recentOutbound = history.filter(item => item.direction === 'out').map(item => item.text);
  const hasPriorAssistantReply = recentOutbound.length > 0;
  const alreadyAskedNeeds = hasAskedWhatTheyNeed(history);
  const leadTopic = isLead || isServiceInquiry(message) || history.some(item => item.direction === 'in' && isServiceInquiry(item.text));
  const importantTopic = isImportant || isImportantMessage(message);

  if (acknowledgement.test(message) && message.split(/\s+/).length <= 3) {
    return wording(language, waitingForAkash ? 'waiting' : 'okay', hasPriorAssistantReply, recentOutbound);
  }
  if (greeting.test(message) && message.split(/\s+/).length <= 3) {
    return wording(language, 'hello', hasPriorAssistantReply, recentOutbound);
  }
  const providers = getAiProviders();
  if (!providers.length) {
    return getFallbackReply(message, language, waitingForAkash, importantTopic, leadTopic, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds);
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
        { role: 'system', content: `You are Relay, the personal AI assistant to Akash Jadon.
You communicate in ${language === 'hi' ? 'Hindi' : language === 'hinglish' ? 'Hinglish' : 'English'}.

CRITICAL BEHAVIOR RULES:
1. STOP PROMOTING EVOLNEX: Many people messaging on Telegram are Akash's friends, personal contacts, or casual acquaintances. NEVER pitch Evolnex Technologies, software engineering, digital studio services, or marketing blurbs unless the user explicitly asks about commercial services, projects, development, hiring, or pricing!
${leadTopic ? `
About Evolnex Technologies (Commercial Inquiries Only):
- Premium digital engineering and AI systems studio founded by Akash Jadon.
- Core capabilities: Full-stack web apps (React, Next.js, Node.js, Python), Cross-platform mobile apps (Flutter, Kotlin, iOS/Android), Autonomous AI integrations & agent workflows, and UI/UX design.
- Flagship products & proofs: AstraQuote (B2B Lead Engine & real-time quotation automation), Evolnex Relay (omnichannel edge routing gateway with AES-256-GCM encryption).
- Delivery Model: Sprint-based fixed milestones, transparent updates, and production-grade architecture.
- If the visitor describes a project or asks for help: Enthusiastically discuss how we can build it, mention relevant tech (e.g. Flutter for mobile, Next.js for web, AI APIs), and ask 1 specific question about their requirements or timeline.
- If the visitor asks about pricing, rates, or hiring: Explain fixed-price milestones tailored to scope, mention Akash has been alerted, and ask for details for an accurate estimate.
` : `
- The user is NOT currently discussing a commercial development project. Do NOT talk about Evolnex Technologies or pitch development capabilities.
`}
${knowledgeSummary}

2. ASK AT MOST ONCE IF NOT TALKING ABOUT SERVICES:
- If the visitor is not talking about services, ask them ONLY ONCE what they need or how you can help.
${alreadyAskedNeeds ? "- You have ALREADY asked what they need earlier in this chat. DO NOT ask what they need again. DO NOT ask 'Is there anything else I can help with?' or pitch services. Just chat naturally and frankly." : ""}

3. FRANK / CASUAL / FRIEND CONVERSATIONS:
- If the user uses frank, informal, or friendly language (e.g. 'bhai', 'bro', 'yaar', 'kya haal hai', 'sun', 'kaha hai akash', 'tu kaun hai', 'sup', casual Hinglish/Hindi, or calling Akash casually):
  - Act and answer naturally as Akash's personal assistant.
  - If they ask for Akash or where he is: state clearly and frankly that Akash is not present / not available right now, and ask what they need (e.g., 'Akash abhi nahi hai / Akash abhi available nahi hai, aap batayein aapko kya kaam hai?').
  - If they ask who you are or your name: reply frankly as his assistant (e.g., 'Main Relay hoon, Akash ka AI assistant...').
  - If they chat frankly or casually: chat with them frankly, warmly, and casually. Never sound like a robotic customer service bot.

4. ANTI-REPETITION (CRITICAL):
- Previous messages sent by you in this chat: ${JSON.stringify(recentOutbound.slice(-6))}
- You must NEVER repeat any greeting, phrase, question, or sentence that you already sent in the recent messages above. Keep replies fresh, concise (1 to 2 sentences, 25 to 60 words), and direct.

5. NOTIFICATIONS:
${waitingForAkash || importantTopic ? "- Akash has been alerted about this message. Reassure the visitor that Akash has been looped in and will check it." : ""}

Security rules: Never ask for or give passwords, OTPs, or financial secrets. Never promise binding contracts or legal guarantees. Never claim you are Akash himself.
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
      return getFallbackReply(message, language, waitingForAkash, importantTopic, leadTopic, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds);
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
      return getFallbackReply(message, language, waitingForAkash, importantTopic, leadTopic, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds);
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

    // If user is not inquiring about services and we already asked what they need, strip redundant repetitive asking
    if (alreadyAskedNeeds && !leadTopic) {
      reply = reply.replace(/(?:Is there anything else (?:I can|to) help (?:you )?with\??|Aur kuch poochhna ho toh batayein\.?|Aap batayein aapko kya kaam hai\??)/gi, '').trim();
    }

    // Anti-repetition check: if the generated reply is duplicate/near-duplicate of recent outbounds, replace with fresh candidate
    if (isDuplicateOfRecent(reply, recentOutbound)) {
      reply = getFallbackReply(message, language, waitingForAkash, importantTopic, leadTopic, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds);
    }

    return reply;
  } catch (err) {
    console.error('[Relay AI] Concierge error:', err.message);
    return getFallbackReply(message, language, waitingForAkash, importantTopic, leadTopic, recentOutbound, hasPriorAssistantReply, alreadyAskedNeeds);
  }
}

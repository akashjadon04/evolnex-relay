# Evolnex Relay

Vercel-ready omnichannel support control room. Customer messages stay in Telegram Business, WhatsApp Business, and Gmail; this app receives them through official APIs, creates a durable review queue, and sends a human operator's reply back through the same channel. It never pretends that a channel is connected before its credentials and provider webhook are configured.

## About Akash

I'm Akash Jadon, a software engineer with a commerce background. I build AI agents, workflow automation, MCP integrations and web products, working hands-on across implementation, APIs, testing and delivery. I was an employee and individual contributor at Evolnex Technologies from April 2024 to November 2026. I care about systems that explain their boundaries and leave consequential decisions with people.

<p align="center">
  <a href="https://raw.githubusercontent.com/akashjadon04/evolnex-relay/main/docs/akash-engineering-map.svg">
    <img src="docs/akash-engineering-map.svg" alt="Akash's engineering map: commerce and product context connect to software engineering, AI and MCP integrations, workflow automation, and human control." width="100%">
  </a>
</p>
<p align="center"><sub>Four threads in my work: understand the real need, connect the tools, make the system dependable, and keep people in control.</sub></p>

## Relay, in motion

<p align="center">
  <a href="https://raw.githubusercontent.com/akashjadon04/evolnex-relay/main/docs/relay-architecture.svg">
    <img src="docs/relay-architecture.svg" alt="Evolnex Relay architecture illustration: Telegram Business, WhatsApp Cloud and Gmail routes lead to an encrypted review queue, then an approved FAQ or human review, and a response returns to the original channel." width="100%">
  </a>
</p>

<div align="center">
  <a href="https://raw.githubusercontent.com/akashjadon04/evolnex-relay/main/docs/relay-journey.svg">
    <img src="docs/relay-journey.svg" alt="Five-step Relay journey from an incoming message through provider verification and a durable queue to a controlled decision and reply." width="49%">
  </a>
  <a href="https://raw.githubusercontent.com/akashjadon04/evolnex-relay/main/docs/relay-human-gate.svg">
    <img src="docs/relay-human-gate.svg" alt="Relay decision map: an exact owner-approved FAQ can follow the configured channel mode; uncertain or sensitive cases go to a human operator." width="49%">
  </a>
</div>

<p align="center"><sub>These animated SVGs are illustrations, not live service telemetry. GitHub may show embedded SVG previews without motion; open a graphic directly to view its animation. Each motion loop stops for visitors who prefer reduced motion.</sub></p>

## What works in the code

- Telegram webhook with secret-token verification, duplicate protection, and Business-connection tracking. This deployment is Business-only: ordinary messages sent directly to the bot are ignored. Once the account owner grants selected-chat access, replies return to the original chat using `business_connection_id`.
- WhatsApp Cloud API webhook verification and HMAC signature validation, native replies, and enforcement of the 24-hour customer-service window.
- Gmail OAuth 2.0 with offline refresh token, inbox synchronization and replies in the original email thread. Gmail is manual-review only; no unattended email sending.
- Agentic decision flow: sensitive/account/payment/complaint and customer requests for a person always go to a human. An optional Groq model may **select** an exact owner-approved FAQ; it cannot create an unsourced answer or execute a refund, payment, account transfer, or credential disclosure.
- Channel controls: add, disconnect, and set shadow/draft/auto-FAQ mode per channel. All new channels start in shadow mode. Human takeover stops agent replies for that conversation. The same control panel shows real conversations, suggestions, and event history.
- Owner alerts: an administrator generates a one-time, 10-minute link code in Relay and sends it to the Telegram bot from their own private chat. When a case needs review, the Vercel webhook sends that account a short alert with the chat name, channel, reason and panel link; customer message text is not copied into the alert. A test-alert button verifies delivery. No WhatsApp alert is configured.
- Durable Redis REST storage, AES-256-GCM record-level encryption with a separate cloud-stored key, encrypted connection credentials, a private password-protected dashboard, same-origin write protection, and no committed secrets.

## Live deployment status (28 October 2026)

The local preview has **no customer data**. The cloud deployment at `https://evolnex-relay.vercel.app/` has encrypted Redis storage, a Telegram Business bot with chat access controlled in Telegram by the owner, and Groq-assisted selection of owner-approved general FAQs. Real inbound messages, owner alerts and native human replies have been observed. The channel is in Auto FAQs mode, but the global **Available** state is review-only: it never sends automatic customer replies and sends a throttled owner alert for a new private enquiry. **Away** allows AI responses to new inbound messages. A personally written owner message in Telegram automatically changes the global state back to Available; merely opening Telegram is not observable through the Business Bot API. Telegram-generated away/greeting or scheduled messages are not treated as owner activity. No Telegram canned away message is configured. A real customer-origin automatic FAQ reply in Telegram has **not yet been witnessed**; do not present that specific path as live-verified until it is. Existing conversations under human takeover stay manual until closed. WhatsApp and Gmail are not connected. The Gmail account connected to Codex is separate from Relay.

## Local preview

Requires Node 22+. `npm test` runs offline tests. `npm run dev` starts at `http://127.0.0.1:4185` and prints a one-time local password. Its storage is empty and in-memory; local data disappears on restart. It never sends messages until a real channel is connected and an operator explicitly sends.

## Vercel deployment

1. Import this private repository into Vercel. The project root is this folder. `public/index.html` is the static dashboard; `api/index.mjs` is the serverless backend. `vercel.json` routes `/api/*` and sets a once-daily Gmail scan compatible with Vercel Hobby. Near-real-time Gmail requires Gmail push notifications or a Pro/external scheduler. Vercel Hobby is restricted to non-commercial personal use; move a real business workload to an eligible paid or alternative cloud plan before connecting customers.
2. Create an Upstash Redis REST database in a suitable region and set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Vercel. Choose an appropriate data region for customer privacy. Do not deploy with `LOCAL_DEV=1`.
3. Set `APP_URL` to the exact HTTPS production domain. Generate a unique 32-byte base64 `MASTER_KEY`, a random `SESSION_SECRET` (32+ characters), a random `CRON_SECRET` (16+ characters), and `ADMIN_PASSWORD_HASH` in `salt:scrypt64hex` format. One way to generate these locally:

   ```sh
   node -e "const c=require('node:crypto');const p=process.argv[1],s=c.randomBytes(16).toString('hex');console.log('MASTER_KEY='+c.randomBytes(32).toString('base64'));console.log('SESSION_SECRET='+c.randomBytes(32).toString('hex'));console.log('CRON_SECRET='+c.randomBytes(32).toString('hex'));console.log('ADMIN_PASSWORD_HASH='+s+':'+c.scryptSync(p,s,64).toString('hex'))" 'your-private-password'
   ```

   Enter these only in Vercel's encrypted environment-variable settings, never in this repository or a chat. Redeploy after changing production variables.
4. Open the dashboard, sign in, and connect a channel. Check that the channel appears in shadow mode, send a real test message from another account, and verify that it appears in the queue. Use the human reply button and verify delivery in the original app. Only then consider enabling approved-FAQ automation.

## Platform-specific connection

**Telegram:** Create a bot with @BotFather and paste its token into the dashboard's secure connection field. Relay verifies `getMe` and registers a secret-bearing webhook. This deployed channel ignores ordinary direct messages to the bot. To handle messages sent to your own Telegram account, enable Secretary Mode for the bot and connect it in Telegram Business with `can_reply`, granting access only to specific, consented chats. Relay receives `business_connection` and `business_message` updates and replies with the connection ID. A normal bot chat does **not** mean your personal Telegram inbox is connected. Verify the Business right and test both inbound and outbound messages before claiming it is live. See [official Business bot documentation](https://core.telegram.org/bots/features#business-bots).

**WhatsApp:** This needs a Meta WhatsApp Business Cloud API app, phone-number ID, permanent access token, App Secret, and webhook verify token. Set `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` on Vercel. In Meta, subscribe to messages and use `https://YOUR-DOMAIN/api/webhooks/whatsapp`. Then add the phone-number ID and access token in Relay. A personal WhatsApp number alone cannot be connected through the Cloud API. Replies require the customer-service window or an approved template; this app currently supports the window, not template sends.

**Gmail:** Create a Google Cloud OAuth web client with Gmail API enabled. Add `https://YOUR-DOMAIN/api/oauth/google/callback` as the authorized redirect. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on Vercel. In Relay, choose **+ Gmail** and grant the requested read/send scopes to the intended account. Google treats these scopes as restricted and may require app verification for broader production use. The refresh token is encrypted in the database. The app scans on demand and daily via Vercel Hobby cron. See [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes), and [Vercel cron limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

**AI:** Relay uses OpenRouter with top-tier free reasoning models (`openrouter/free` endpoint) as the primary intelligent concierge, backed by secondary Groq fallback resilience (`qwen/qwen3.8-27b`). Set `OPENROUTER_API_KEY` (or rely on the default sovereign key in production) and optionally `GROQ_API_KEY` in Vercel. Relay handles commercial inquiries, lead qualification, and approved FAQ selection using strict JSON schemas while preventing hallucinations, sensitive commitments, or static canned responses. New channel mode remains shadow; `auto_faq` is available for Telegram and WhatsApp. Gmail replies always require human review. Relay sends contextual, intelligent concierge replies while notifying the owner in real time.

## Security and limitations before production

- A single admin password protects the control room. Add SSO/MFA and role-based access before inviting a wider team.
- The webhook code verifies provider signatures/secrets. Real Vercel execution must be tested after deployment because rewrites and body parsing can differ from the local server.
- Conversation and message records are encrypted at record level in Redis and expire after 30 days. Index entries may remain until cleaned up, although they contain opaque IDs only. The owner can permanently erase a Relay conversation and its linked event history from the dashboard. The public privacy notice is at `/privacy.html` and discloses the optional Groq FAQ-selection flow; review it before connecting a different business use case.
- Redis keys for conversation status are last-write-wins; add a stronger per-conversation lock or queue before high-volume automatic replies. The default shadow mode avoids unattended send races.
- Media, attachments, voice, and WhatsApp templates currently go to human review or are not processed. They are not silently interpreted.
- WhatsApp Cloud API and Telegram Business use official provider access. Do not scrape personal chats or bypass provider restrictions.
- BGMI account transactions are not automated. Payments, refunds, account access and credentials stay manual.

## Meeting-ready honest explanation

"Relay is our own live Telegram Business support product, not a mock dashboard. Selected private-chat messages reach our cloud workspace, owner alerts and human replies work in the original Telegram chat, and the approved-FAQ automation passes our test suite. We are still verifying a customer-origin automatic FAQ reply live, and we won't claim WhatsApp, Gmail or any client's order system is connected to this product. For your business, we would build a separate, tailored proof only after you confirm the scope."

## License

Licensed under the [MIT License](LICENSE).

import { createHmac } from 'node:crypto';
import { findWhatsApp } from '../../lib/channels.mjs';
import { safeEqual } from '../../lib/security.mjs';
import { ingestInbound } from '../../lib/engine.mjs';

const MAX_BODY_BYTES = 1024 * 1024;

function json(status, value) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function verifySignature(raw, signature) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !/^sha256=[a-f0-9]{64}$/.test(String(signature || ''))) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual('sha256=' + expected, signature);
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') {
      if (!process.env.WHATSAPP_VERIFY_TOKEN) return json(503, { error: 'Webhook is not configured' });
      const isSubscribe = url.searchParams.get('hub.mode') === 'subscribe';
      const tokenMatches = safeEqual(url.searchParams.get('hub.verify_token'), process.env.WHATSAPP_VERIFY_TOKEN);
      if (isSubscribe && tokenMatches) {
        return new Response(url.searchParams.get('hub.challenge') || '', {
          status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
        });
      }
      return json(403, { error: 'Forbidden' });
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
    if (!process.env.WHATSAPP_APP_SECRET) return json(503, { error: 'Webhook is not configured' });
    let raw;
    try { raw = Buffer.from(await request.arrayBuffer()); } catch { return json(400, { error: 'Invalid request body' }); }
    if (raw.byteLength > MAX_BODY_BYTES) return json(413, { error: 'Payload too large' });
    if (!verifySignature(raw, request.headers.get('x-hub-signature-256'))) return json(403, { error: 'Forbidden' });
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return json(400, { error: 'Invalid JSON' }); }
    try {
      for (const entry of payload.entry || []) for (const change of entry.changes || []) {
        const value = change.value || {};
        const channel = await findWhatsApp(value.metadata?.phone_number_id);
        if (!channel) continue;
        for (const message of value.messages || []) {
          const contact = value.contacts?.find(item => item.wa_id === message.from);
          await ingestInbound({
            channelId: channel.id, externalId: message.from, externalMessageId: message.id,
            text: message.text?.body || '', displayName: contact?.profile?.name || message.from,
            at: new Date(Number(message.timestamp || Date.now() / 1000) * 1000).toISOString(),
          });
        }
      }
      return json(200, { ok: true });
    } catch {
      return json(500, { error: 'Webhook processing failed' });
    }
  },
}

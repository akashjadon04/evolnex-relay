import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encrypt } from './security.mjs';
import { saveChannel } from './channels.mjs';
import { ingestInbound, getMessages } from './engine.mjs';
import { addMeetingSlot } from './meetings.mjs';
import { setAvailability } from './availability.mjs';

process.env.LOCAL_DEV = '1';
process.env.MASTER_KEY = randomBytes(32).toString('base64');

test('Relay offers real availability and never confirms one slot to two chats', async () => {
  await setAvailability('away');
  await saveChannel({ id: 'booking-bot', type: 'telegram', name: 'Test', enabled: true,
    mode: 'auto_faq', businessOnly: true, businessEnabled: true,
    secret: encrypt({ token: 'test-token', webhookSecret: 'test-secret' }) });
  const future = new Date(Math.ceil((Date.now() + 7200_000) / 1800_000) * 1800_000).toISOString();
  const slot = await addMeetingSlot(future);
  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: sent.length } }) };
  };
  try {
    const request = await ingestInbound({ channelId: 'booking-bot', externalId: '101', externalMessageId: 'request-1',
      text: 'Can I book a meeting?', displayName: 'Alice', businessConnectionId: 'biz' });
    assert.equal(request.reason, 'meeting_options');
    assert.match(sent[0].text, new RegExp(`BOOK ${slot.id}`));
    const first = await ingestInbound({ channelId: 'booking-bot', externalId: '101', externalMessageId: 'selection-1',
      text: `BOOK ${slot.id}`, displayName: 'Alice', businessConnectionId: 'biz' });
    assert.equal(first.reason, 'meeting_booked');
    assert.match(sent[1].text, /confirmed/);
    const second = await ingestInbound({ channelId: 'booking-bot', externalId: '102', externalMessageId: 'selection-2',
      text: `BOOK ${slot.id}`, displayName: 'Bob', businessConnectionId: 'biz' });
    assert.equal(second.reason, 'meeting_unavailable');
    assert.doesNotMatch(sent[2].text, /confirmed/);
    assert.equal((await getMessages(first.conversationId)).filter(x => x.direction === 'out').length, 2);
  } finally { globalThis.fetch = originalFetch; await setAvailability('available'); }
});

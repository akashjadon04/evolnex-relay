import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { addMeetingSlot, availableMeetingSlots, listMeetingSlots, removeMeetingSlot, reserveMeeting } from './meetings.mjs';

process.env.LOCAL_DEV = '1';
process.env.MASTER_KEY = randomBytes(32).toString('base64');

test('meeting slots are durable, unique, and only one concurrent customer can book', async () => {
  const future = new Date(Math.ceil((Date.now() + 7200_000) / 1800_000) * 1800_000).toISOString();
  const slot = await addMeetingSlot(future);
  await assert.rejects(addMeetingSlot(future), /already exists/);
  assert.equal((await availableMeetingSlots()).length, 1);
  const contenders = await Promise.allSettled([
    reserveMeeting(slot.id, { id: 'alice', displayName: 'Alice', channelType: 'telegram' }),
    reserveMeeting(slot.id, { id: 'bob', displayName: 'Bob', channelType: 'telegram' }),
  ]);
  assert.equal(contenders.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(contenders.filter(x => x.status === 'rejected').length, 1);
  assert.equal((await availableMeetingSlots()).length, 0);
  assert.equal(Boolean((await listMeetingSlots())[0].booking), true);
  await assert.rejects(removeMeetingSlot(slot.id), /cannot be deleted/);
});

test('an unused slot can be removed without affecting other times', async () => {
  const future = new Date(Math.ceil((Date.now() + 14400_000) / 1800_000) * 1800_000).toISOString();
  const slot = await addMeetingSlot(future);
  assert.deepEqual(await removeMeetingSlot(slot.id), { removed: true });
  assert.equal((await listMeetingSlots()).some(x => x.id === slot.id), false);
});

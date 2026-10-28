import { createHash, randomUUID } from 'node:crypto';
import { command, getJson, putJson } from './store.mjs';

const slotId = startsAt => createHash('sha256').update(startsAt).digest('hex').slice(0, 12).toUpperCase();
const bad = message => Object.assign(new Error(message), { status: 400 });

export async function listMeetingSlots() {
  const ids = await command('SMEMBERS', 'meeting-slot-ids');
  const slots = (await Promise.all(ids.map(id => getJson(`meeting-slot:${id}`)))).filter(Boolean);
  return (await Promise.all(slots.map(async slot => ({ ...slot,
    booking: await getJson(`meeting-booking:${slot.id}`) })))).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export async function addMeetingSlot(startsAt) {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) throw bad('Enter a valid date and time');
  if (date.getTime() < Date.now() + 10 * 60_000 || date.getTime() > Date.now() + 90 * 86400_000)
    throw bad('Meeting must be 10 minutes to 90 days from now');
  if (date.getUTCMinutes() % 30 !== 0 || date.getUTCSeconds() !== 0) throw bad('Use a half-hour start time');
  const canonical = date.toISOString();
  const id = slotId(canonical);
  const slot = { id, startsAt: canonical, durationMinutes: 30, createdAt: new Date().toISOString() };
  if (!await command('SET', `meeting-slot-claim:${id}`, '1', 'NX', 'EX', 180 * 24 * 3600)) throw Object.assign(new Error('This slot already exists'), { status: 409 });
  await putJson(`meeting-slot:${id}`, slot);
  await command('SADD', 'meeting-slot-ids', id);
  return slot;
}

export async function removeMeetingSlot(id) {
  const slot = await getJson(`meeting-slot:${id}`);
  if (!slot) throw Object.assign(new Error('Slot not found'), { status: 404 });
  if (await getJson(`meeting-booking:${id}`)) throw Object.assign(new Error('A booked slot cannot be deleted'), { status: 409 });
  await command('DEL', `meeting-slot:${id}`);
  await command('SREM', 'meeting-slot-ids', id);
  await command('DEL', `meeting-slot-claim:${id}`);
  return { removed: true };
}

export async function reserveMeeting(id, conversation) {
  const slot = await getJson(`meeting-slot:${id}`);
  if (!slot || new Date(slot.startsAt).getTime() < Date.now()) throw Object.assign(new Error('This slot is no longer available'), { status: 409 });
  if (!await command('SET', `meeting-reservation:${id}`, conversation.id, 'NX', 'EX', 180 * 24 * 3600))
    throw Object.assign(new Error('This slot has just been booked'), { status: 409 });
  const booking = { id: randomUUID(), slotId: id, conversationId: conversation.id,
    displayName: conversation.displayName, channelType: conversation.channelType,
    startsAt: slot.startsAt, durationMinutes: slot.durationMinutes, createdAt: new Date().toISOString() };
  // Never release the reservation on a storage failure: blocking a slot is safer
  // than promising it twice. An owner can investigate an incomplete reservation.
  await putJson(`meeting-booking:${id}`, booking);
  return booking;
}

export async function availableMeetingSlots(limit = 3) {
  return (await listMeetingSlots()).filter(x => !x.booking && new Date(x.startsAt).getTime() > Date.now()).slice(0, limit);
}

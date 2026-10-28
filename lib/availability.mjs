import { getJson, putJson } from './store.mjs';

const key = 'owner-availability';
const fallbackIdleMinutes = 5;

export async function getAvailability() {
  const saved = await getJson(key);
  return { mode: saved?.mode === 'away' ? 'away' : 'available',
    idleMinutes: fallbackIdleMinutes, updatedAt: saved?.updatedAt || null };
}

export async function setAvailability(mode) {
  if (!['available', 'away'].includes(mode)) throw new Error('Invalid availability mode');
  const value = { mode, updatedAt: new Date().toISOString() };
  await putJson(key, value);
  return { ...value, idleMinutes: fallbackIdleMinutes };
}

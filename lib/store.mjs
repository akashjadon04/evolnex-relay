// Persistent storage uses Upstash Redis REST. Local development uses an empty in-memory store;
// production refuses to start without durable credentials.
import { decrypt, encrypt } from './security.mjs';
const memory = new Map();

export async function command(...args) {
  // Tests and local preview must never touch cloud storage, even when Vercel
  // injects KV credentials into the build process.
  if (process.env.LOCAL_DEV === '1') return memoryCommand(args);
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) {
    throw new Error('Durable storage is not configured');
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    // Isolate this workspace from legacy/test keys even if a Redis resource is reused.
    body: JSON.stringify([args[0], `${process.env.STORE_PREFIX || 'evolnex-relay-live-20261028:'}${args[1]}`, ...args.slice(2)]),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Storage HTTP ${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error(`Storage ${body.error}`);
  return body.result;
}

function memoryCommand([op, key, ...args]) {
  op = op.toUpperCase();
  if (memory.get(key)?.expires && memory.get(key).expires < Date.now()) memory.delete(key);
  if (op === 'GET') return memory.get(key)?.value ?? null;
  if (op === 'SET') {
    const nx = args.includes('NX');
    if (nx && memory.has(key)) return null;
    const ex = args.indexOf('EX');
    memory.set(key, { value: args[0], expires: ex >= 0 ? Date.now() + Number(args[ex + 1]) * 1000 : null });
    return 'OK';
  }
  if (op === 'DEL') return memory.delete(key) ? 1 : 0;
  if (op === 'SADD') {
    const set = memory.get(key)?.value || new Set();
    set.add(args[0]); memory.set(key, { value: set }); return 1;
  }
  if (op === 'SREM') return memory.get(key)?.value?.delete(args[0]) ? 1 : 0;
  if (op === 'SMEMBERS') return [...(memory.get(key)?.value || [])];
  if (op === 'ZADD') {
    const list = memory.get(key)?.value || new Map();
    list.set(args[1], Number(args[0])); memory.set(key, { value: list }); return 1;
  }
  if (op === 'ZREVRANGE') {
    const list = [...(memory.get(key)?.value || new Map())].sort((a, b) => b[1] - a[1]);
    return list.slice(Number(args[0]), Number(args[1]) + 1).map(([value]) => value);
  }
  if (op === 'ZREM') return memory.get(key)?.value?.delete(args[0]) ? 1 : 0;
  throw new Error(`Unsupported local storage command ${op}`);
}

export async function getJson(key) {
  const raw = await command('GET', key);
  if (!raw) return null;
  // Older records may predate record-level encryption. They remain readable;
  // each subsequent save upgrades them without risking a concurrent rewrite.
  return String(raw).startsWith('enc:') ? decrypt(String(raw).slice(4)) : JSON.parse(raw);
}
export const putJson = (key, value) => {
  const args = ['SET', key, `enc:${encrypt(value)}`];
  if (/^(conversation|message|event):/.test(key)) args.push('EX', 30 * 24 * 3600);
  if (/^meeting-(slot|booking):/.test(key)) args.push('EX', 180 * 24 * 3600);
  return command(...args);
};
export async function listJson(setKey, prefix) {
  const ids = await command('SMEMBERS', setKey);
  return (await Promise.all(ids.map(id => getJson(`${prefix}${id}`)))).filter(Boolean);
}

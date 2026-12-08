import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

function key() {
  const raw = process.env.MASTER_KEY;
  if (!raw) throw new Error('MASTER_KEY is not configured');
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== 32) throw new Error('MASTER_KEY must be 32 base64-decoded bytes');
  return decoded;
}
export function encrypt(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${data.toString('base64url')}`;
}
export function decrypt(value) {
  const [iv, tag, data] = String(value).split('.');
  const cipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  cipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return JSON.parse(Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]).toString());
}
function mac(value) {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must contain at least 32 characters');
  return createHmac('sha256', secret).update(value).digest('base64url');
}
export function passwordMatches(input) {
  const encoded = process.env.ADMIN_PASSWORD_HASH;
  if (!encoded) throw new Error('ADMIN_PASSWORD_HASH is not configured');
  const [salt, expected] = encoded.split(':');
  if (!salt || !expected) return false;
  const actual = scryptSync(String(input), salt, 64);
  const wanted = Buffer.from(expected, 'hex');
  return wanted.length === actual.length && timingSafeEqual(actual, wanted);
}
export function makeSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 3600000, nonce: randomBytes(12).toString('hex') })).toString('base64url');
  return `${payload}.${mac(payload)}`;
}
export function validSession(cookie) {
  try {
    const [payload, signature] = String(cookie || '').split('.');
    if (!payload || !signature || !timingSafeEqual(Buffer.from(mac(payload)), Buffer.from(signature))) return false;
    return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now();
  } catch { return false; }
}
export function getCookie(req, name) {
  return String(req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${name}=`))?.slice(name.length + 1) || '';
}
export function assertSameOrigin(req) {
  try {
    const origin = new URL(String(req.headers.origin || ''));
    const host = String(req.headers.host || '').trim();
    const protocol = process.env.LOCAL_DEV === '1' ? 'http:' : 'https:';
    const expected = host ? new URL(protocol + '//' + host) : new URL(process.env.APP_URL || '');
    if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== expected.origin) throw new Error('Origin mismatch');
  } catch {
    throw Object.assign(new Error('Origin mismatch'), { status: 403 });
  }
}
export const randomId = () => randomBytes(16).toString('hex');
export function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && timingSafeEqual(x, y);
}

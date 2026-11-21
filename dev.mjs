import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, scryptSync } from 'node:crypto';
import handler from './api/index.mjs';

const port = Number(process.env.PORT || 4185);
process.env.LOCAL_DEV = '1';
process.env.OPENROUTER_API_KEY ||= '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';
process.env.APP_URL ||= `http://127.0.0.1:${port}`;
process.env.MASTER_KEY ||= randomBytes(32).toString('base64');
process.env.SESSION_SECRET ||= randomBytes(32).toString('hex');
const password = process.env.DEV_PASSWORD || randomBytes(9).toString('base64url');
const salt = randomBytes(16).toString('hex');
process.env.ADMIN_PASSWORD_HASH ||= `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;

http.createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) return handler(req, res);
  if (req.url !== '/' && req.url !== '/index.html') { res.statusCode = 404; return res.end('Not found'); }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(await readFile(new URL('./public/index.html', import.meta.url)));
}).listen(port, '127.0.0.1', () => {
  process.stdout.write(`Relay local preview: ${process.env.APP_URL}\nOne-time local password: ${password}\nNo accounts are connected in local preview.\n`);
});

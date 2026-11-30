import { neon } from '@neondatabase/serverless';
import { createHmac, randomBytes, scryptSync, timingSafeEqual, createCipheriv, createDecipheriv, createHash } from 'node:crypto';

export const sql = neon(process.env.DATABASE_URL);
const SECRET = process.env.AUTH_SECRET || 'dev-secret';
const ENC = Buffer.from(process.env.ENC_KEY || '', 'base64');

export const send = (res, code, body) => { res.statusCode = code; res.setHeader('content-type', 'application/json; charset=utf-8'); res.setHeader('cache-control', 'no-store'); res.end(JSON.stringify(body)); };
export const fail = (res, code, msg) => send(res, code, { error: msg });
export async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 2_000_000) throw new Error('too large'); chunks.push(c); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

/* ---------- senha e sessão ---------- */
export function hashPass(p) { const salt = randomBytes(16); const h = scryptSync(p, salt, 32); return salt.toString('hex') + ':' + h.toString('hex'); }
export function checkPass(p, stored) {
  const [s, h] = String(stored).split(':'); if (!s || !h) return false;
  const x = scryptSync(p, Buffer.from(s, 'hex'), 32); const y = Buffer.from(h, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}
export function signToken(payload, days = 30) {
  const p = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + days * 864e5 })).toString('base64url');
  return p + '.' + createHmac('sha256', SECRET).update(p).digest('base64url');
}
export function readToken(req) {
  const h = req.headers['authorization'] || ''; const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const [p, s] = t.split('.'); if (!p || !s) return null;
  const ok = createHmac('sha256', SECRET).update(p).digest('base64url');
  if (s.length !== ok.length || !timingSafeEqual(Buffer.from(s), Buffer.from(ok))) return null;
  try { const d = JSON.parse(Buffer.from(p, 'base64url').toString()); return d.exp > Date.now() ? d : null; } catch { return null; }
}

/* ---------- criptografia do WhatsApp do cliente (AES-256-GCM) ---------- */
export function encrypt(text) {
  if (!text || ENC.length !== 32) return null;
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', ENC, iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
export function decrypt(b64) {
  if (!b64 || ENC.length !== 32) return '';
  try { const b = Buffer.from(b64, 'base64'); const d = createDecipheriv('aes-256-gcm', ENC, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch { return ''; }
}
export const sha = s => createHash('sha256').update(s).digest('hex');

export const isUuid = v => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const slugify = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'restaurante';
export const ms = d => d ? new Date(d).getTime() : null;
export const ts = v => v ? new Date(Number(v)).toISOString() : null;

export async function venueBySlug(slug) {
  const r = await sql`select * from venues where slug = ${String(slug || '')} limit 1`;
  return r[0] || null;
}
export function venueCfg(v) {
  const c = { ...(v.config || {}) };
  c.name = v.name; if (v.category) c.category = v.category; if (v.logo) c.logo = v.logo;
  if (v.google_url && !c.googleUrl) c.googleUrl = v.google_url;
  c.slug = v.slug; c.city = v.city; c.state = v.state;
  return c;
}
export function auth(req, venue) { const t = readToken(req); return t && t.venue === venue.id ? t : null; }

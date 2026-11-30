import { sql, send, fail, body, venueBySlug, encrypt, sha, ms } from './_lib.js';
import { randomBytes } from 'node:crypto';

const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = prefix => (String(prefix || 'REVIU').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'REVIU') + '-' + [...randomBytes(5)].map(x => A[x % A.length]).join('');
const DAY = 864e5;

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'method');
  try {
    const url = new URL(req.url, 'http://x'); const venue = await venueBySlug(url.searchParams.get('v'));
    if (!venue) return fail(res, 404, 'venue');
    const b = await body(req); const r = b.review || {};
    const score = Math.max(1, Math.min(5, Number(r.score) || 0)); if (!score) return fail(res, 400, 'score');
    const stars = Math.max(1, Math.min(5, Math.round(Number(r.stars) || score)));
    const authorId = /^[a-z0-9]{8,64}$/.test(String(r.authorId || '')) ? r.authorId : null;
    const anon = !!r.anon;
    const digits = String(b.phone || '').replace(/\D/g, '').slice(-11);
    const phoneOk = !anon && digits.length >= 10;
    const phoneEnc = phoneOk ? encrypt(digits) : null;

    let customerId = null;
    if (authorId) {
      const c = await sql`insert into customers (phone_hash, name, phone_enc) values (${authorId}, ${String(r.authorName || '').slice(0, 60)}, ${phoneEnc}) on conflict (phone_hash) do update set last_seen = now(), phone_enc = coalesce(excluded.phone_enc, customers.phone_enc) returning id`;
      customerId = c[0].id;
    }
    // mesa e atendente precisam pertencer a este restaurante
    let tbl = null, stf = null;
    if (r.tableId) tbl = (await sql`select id, label, staff_id from venue_tables where id = ${r.tableId} and venue_id = ${venue.id}`)[0] || null;
    const sid = r.staffId || (tbl && tbl.staff_id) || null;
    if (sid) stf = (await sql`select id, name from staff where id = ${sid} and venue_id = ${venue.id}`)[0] || null;

    const extra = { googleInvited: !!r.googleInvited };
    const row = (await sql`insert into reviews (venue_id, staff_id, table_id, customer_id, author_id, author_name, anonymous, score, stars, answers, tags, comment, phone_enc, extra, table_label, staff_name)
      values (${venue.id}, ${stf ? stf.id : null}, ${tbl ? tbl.id : null}, ${customerId}, ${authorId}, ${String(r.authorName || 'Cliente').slice(0, 60)}, ${anon}, ${score}, ${stars}, ${JSON.stringify(r.answers || {})}::jsonb,
        ${(Array.isArray(r.tags) ? r.tags : []).slice(0, 12).map(String)}, ${String(r.comment || '').slice(0, 2000)}, ${phoneEnc}, ${JSON.stringify(extra)}::jsonb, ${tbl ? tbl.label : null}, ${stf ? stf.name : null}) returning id, created_at`)[0];

    // cupom de incentivo
    let coupon = null; const cp = { on: true, type: 'unique', benefit: '10% de desconto no próximo pedido', prefix: 'REVIU', fixed: '', days: 30, cool: 30, ...((venue.config || {}).coupon || {}) };
    if (cp.on && phoneOk && customerId && (cp.type === 'fixed' ? !!cp.fixed : true)) {
      const recent = await sql`select 1 from coupons where venue_id = ${venue.id} and customer_id = ${customerId} and created_at > now() - make_interval(days => ${Number(cp.cool) || 30}) limit 1`;
      if (!recent.length) {
        const exp = new Date(Date.now() + (Number(cp.days) || 30) * DAY).toISOString();
        const fixed = cp.type === 'fixed';
        for (let i = 0; i < 4 && !coupon; i++) {
          const code = fixed ? String(cp.fixed).toUpperCase() : newCode(cp.prefix);
          const ins = await sql`insert into coupons (venue_id, review_id, customer_id, author_name, code, benefit, expires_at, fixed) values (${venue.id}, ${row.id}, ${customerId}, ${String(r.authorName || '').slice(0, 60)}, ${code}, ${cp.benefit}, ${exp}, ${fixed})
            on conflict (venue_id, code) do nothing returning id`;
          if (ins.length) coupon = { id: ins[0].id, code, benefit: cp.benefit, expiresAt: ms(exp), fixed };
          else if (fixed) { coupon = { code, benefit: cp.benefit, expiresAt: ms(exp), fixed: true }; }
        }
      }
    }
    return send(res, 200, { id: row.id, createdAt: ms(row.created_at), tableLabel: tbl && tbl.label, staffId: stf && stf.id, staffName: stf && stf.name, coupon });
  } catch (e) { console.error(e); return fail(res, 500, 'server'); }
}

import { sql, send, fail, body, auth, venueBySlug, venueCfg, isUuid, ms, ts, decrypt, sha } from './_lib.js';

const COLS = ['config', 'staff', 'tables', 'assign', 'reviews', 'coupons', 'profiles'];
const ADMIN_ONLY_READ = ['coupons', 'profiles'];

const staffOut = r => ({ ...r.extra, id: r.id, name: r.name, role: r.role, photo: r.photo, active: r.active, order: Number(r.sort) || 0, createdAt: ms(r.created_at) });
const tableOut = r => ({ ...r.extra, id: r.id, label: r.label, order: Number(r.sort) || 0, createdAt: ms(r.created_at) });
const reviewOut = (r, admin) => {
  const o = { ...r.extra, id: r.id, createdAt: ms(r.created_at), stars: r.stars, score: Number(r.score), answers: r.answers, tags: r.tags || [],
    comment: r.comment, anon: r.anonymous, authorId: r.author_id, authorName: r.author_name, tableId: r.table_id, tableLabel: r.table_label,
    staffId: r.staff_id, staffName: r.staff_name, reply: r.reply, repliedAt: ms(r.replied_at), handled: r.handled, googleClicked: r.google_clicked, waSentAt: ms(r.wa_sent_at) };
  if (admin) o.phone = decrypt(r.phone_enc);
  return o;
};
const couponOut = r => ({ ...r.extra, id: r.id, reviewId: r.review_id, authorId: r.customer_id, authorName: r.author_name, code: r.code, tail: r.code.slice(-4), benefit: r.benefit,
  createdAt: ms(r.created_at), expiresAt: ms(r.expires_at), usedAt: ms(r.used_at), usedBy: r.used_by, fixed: r.fixed });

export default async function handler(req, res) {
  try {
    const url = new URL(req.url, 'http://x');
    const slug = url.searchParams.get('v'); const col = url.searchParams.get('col');
    const venue = await venueBySlug(slug);
    if (!venue) return fail(res, 404, 'venue');
    const adm = auth(req, venue);

    /* ---------- leitura ---------- */
    if (req.method === 'GET') {
      if (!COLS.includes(col)) return fail(res, 400, 'col');
      if (ADMIN_ONLY_READ.includes(col) && !adm) {
        if (col === 'profiles' && url.searchParams.get('id')) {
          const c = (await sql`select phone_hash, name, created_at, last_seen from customers where phone_hash = ${url.searchParams.get('id')} limit 1`)[0];
          return send(res, 200, { doc: c ? { id: c.phone_hash, name: c.name, createdAt: ms(c.created_at), lastSeen: ms(c.last_seen) } : null });
        }
        if (col === 'coupons') return send(res, 200, { rows: [] });
        return fail(res, 401, 'auth');
      }
      let rows = [];
      if (col === 'config') rows = [{ ...venueCfg(venue), id: 'restaurant' }];
      else if (col === 'staff') rows = (await sql`select * from staff where venue_id = ${venue.id} order by sort, created_at`).map(staffOut);
      else if (col === 'tables') rows = (await sql`select * from venue_tables where venue_id = ${venue.id} order by sort, created_at`).map(tableOut);
      else if (col === 'assign') rows = (await sql`select id, staff_id from venue_tables where venue_id = ${venue.id} and staff_id is not null`).map(r => ({ id: r.id, staffId: r.staff_id }));
      else if (col === 'reviews') rows = (await sql`select * from reviews where venue_id = ${venue.id} order by created_at desc limit 1500`).map(r => reviewOut(r, !!adm));
      else if (col === 'coupons') rows = (await sql`select * from coupons where venue_id = ${venue.id} order by created_at desc limit 1500`).map(couponOut);
      else if (col === 'profiles') rows = (await sql`select distinct c.phone_hash, c.name, c.created_at, c.last_seen from customers c join reviews r on r.customer_id = c.id where r.venue_id = ${venue.id}`).map(c => ({ id: c.phone_hash, name: c.name, createdAt: ms(c.created_at), lastSeen: ms(c.last_seen) }));
      return send(res, 200, { rows });
    }

    if (req.method !== 'POST') return fail(res, 405, 'method');
    const b = await body(req); const { op, id } = b; const obj = b.obj || {};
    if (!COLS.includes(b.col)) return fail(res, 400, 'col');
    const c = b.col;

    /* ---------- escrita pública (cliente e garçom) ---------- */
    if (c === 'profiles') {
      if (!/^[a-z0-9]{8,64}$/.test(String(id || ''))) return fail(res, 400, 'id');
      const name = String(obj.name || '').slice(0, 60);
      await sql`insert into customers (phone_hash, name) values (${id}, ${name}) on conflict (phone_hash) do update set name = excluded.name, last_seen = now()`;
      return send(res, 200, { ok: true });
    }
    if (c === 'assign') {
      if (!isUuid(id)) return fail(res, 400, 'id');
      if (op === 'del') await sql`update venue_tables set staff_id = null where id = ${id} and venue_id = ${venue.id}`;
      else {
        if (!isUuid(obj.staffId)) return fail(res, 400, 'staff');
        await sql`update venue_tables set staff_id = ${obj.staffId} where id = ${id} and venue_id = ${venue.id} and exists (select 1 from staff where id = ${obj.staffId} and venue_id = ${venue.id})`;
      }
      return send(res, 200, { ok: true });
    }
    if (c === 'reviews' && !adm) {
      if (op === 'patch' && isUuid(id) && obj.googleClicked === true) { await sql`update reviews set google_clicked = true where id = ${id} and venue_id = ${venue.id}`; return send(res, 200, { ok: true }); }
      return fail(res, 401, 'auth');
    }

    /* ---------- escrita do administrador ---------- */
    if (!adm) return fail(res, 401, 'auth');
    if (!isUuid(id) && c !== 'config') return fail(res, 400, 'id');

    if (c === 'config') {
      const cfg = { ...obj }; delete cfg.id; delete cfg.slug; delete cfg.pub;
      const name = String(cfg.name || venue.name).slice(0, 80);
      const logo = typeof cfg.logo === 'string' && cfg.logo.startsWith('data:image/') ? cfg.logo : null;
      const { hood } = cfg; const city = cfg.city || venue.city;
      delete cfg.name; delete cfg.logo; delete cfg.city; delete cfg.state;
      await sql`update venues set name = ${name}, logo = ${logo}, category = ${cfg.category || venue.category}, city = ${city || null}, google_url = ${cfg.googleUrl || null}, config = ${JSON.stringify(cfg)}::jsonb where id = ${venue.id}`;
      return send(res, 200, { ok: true });
    }
    if (c === 'staff') {
      if (op === 'del') { await sql`delete from staff where id = ${id} and venue_id = ${venue.id}`; return send(res, 200, { ok: true }); }
      const { name, role, photo, active, order, createdAt, ...extra } = obj; delete extra.id;
      const ph = typeof photo === 'string' && photo.startsWith('data:image/') ? photo : null;
      await sql`insert into staff (id, venue_id, name, role, photo, active, sort, extra) values (${id}, ${venue.id}, ${String(name || '').slice(0, 60)}, ${String(role || 'garcom').slice(0, 40)}, ${ph}, ${active !== false}, ${Math.trunc(Number(order)) || 0}, ${JSON.stringify(extra)}::jsonb)
        on conflict (id) do update set name = excluded.name, role = excluded.role, photo = excluded.photo, active = excluded.active, sort = excluded.sort, extra = excluded.extra where staff.venue_id = ${venue.id}`;
      return send(res, 200, { ok: true });
    }
    if (c === 'tables') {
      if (op === 'del') { await sql`delete from venue_tables where id = ${id} and venue_id = ${venue.id}`; return send(res, 200, { ok: true }); }
      const { label, order, createdAt, ...extra } = obj; delete extra.id;
      await sql`insert into venue_tables (id, venue_id, label, sort, extra) values (${id}, ${venue.id}, ${String(label || 'Mesa').slice(0, 40)}, ${Math.trunc(Number(order)) || 0}, ${JSON.stringify(extra)}::jsonb)
        on conflict (id) do update set label = excluded.label, sort = excluded.sort, extra = excluded.extra where venue_tables.venue_id = ${venue.id}`;
      return send(res, 200, { ok: true });
    }
    if (c === 'reviews') {
      if (op === 'del') { await sql`delete from reviews where id = ${id} and venue_id = ${venue.id}`; return send(res, 200, { ok: true }); }
      const p = obj;
      await sql`update reviews set reply = ${p.reply ?? null}, replied_at = ${ts(p.repliedAt)}, handled = ${!!p.handled}, wa_sent_at = ${ts(p.waSentAt)}, google_clicked = ${!!p.googleClicked},
        staff_id = ${isUuid(p.staffId) ? p.staffId : null}, staff_name = ${p.staffName ?? null} where id = ${id} and venue_id = ${venue.id}`;
      return send(res, 200, { ok: true });
    }
    if (c === 'coupons') {
      if (op === 'del') { await sql`delete from coupons where id = ${id} and venue_id = ${venue.id}`; return send(res, 200, { ok: true }); }
      await sql`update coupons set used_at = ${ts(obj.usedAt)}, used_by = ${obj.usedBy ?? null} where id = ${id} and venue_id = ${venue.id}`;
      return send(res, 200, { ok: true });
    }
    return fail(res, 400, 'op');
  } catch (e) { console.error(e); return fail(res, 500, 'server'); }
}

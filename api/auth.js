import { sql, send, fail, body, hashPass, checkPass, signToken, slugify, venueBySlug } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return fail(res, 405, 'method');
  try {
    const b = await body(req); const email = String(b.email || '').trim().toLowerCase();
    if (b.action === 'login') {
      const venue = await venueBySlug(b.slug); if (!venue) return fail(res, 404, 'venue');
      const a = (await sql`select * from venue_admins where venue_id = ${venue.id} and email = ${email}`)[0];
      if (!a || !checkPass(String(b.password || ''), a.pass_hash)) return fail(res, 401, 'credenciais');
      return send(res, 200, { token: signToken({ venue: venue.id, admin: a.id, role: a.role }) });
    }
    if (b.action === 'signup') {
      const name = String(b.name || '').trim().slice(0, 80); const pw = String(b.password || '');
      if (name.length < 2 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pw.length < 8) return fail(res, 400, 'dados');
      let slug = slugify(b.slug || name); let n = 1;
      while ((await sql`select 1 from venues where slug = ${slug}`).length) slug = slugify(name).slice(0, 34) + '-' + (++n);
      const v = (await sql`insert into venues (slug, name, category, city, state, public, config) values (${slug}, ${name}, ${String(b.category || '').slice(0, 40) || null}, ${String(b.city || '').slice(0, 60) || null}, ${String(b.state || '').slice(0, 2) || null}, ${b.public !== false}, '{}'::jsonb) returning id, slug`)[0];
      const a = (await sql`insert into venue_admins (venue_id, email, pass_hash) values (${v.id}, ${email}, ${hashPass(pw)}) returning id`)[0];
      return send(res, 200, { slug: v.slug, token: signToken({ venue: v.id, admin: a.id, role: 'owner' }) });
    }
    return fail(res, 400, 'action');
  } catch (e) { console.error(e); return fail(res, 500, 'server'); }
}

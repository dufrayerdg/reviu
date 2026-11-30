import { sql, send, fail } from './_lib.js';

/* Diretório público: base da futura vitrine de lugares para explorar. */
export default async function handler(req, res) {
  try {
    const u = new URL(req.url, 'http://x'); const q = (u.searchParams.get('q') || '').trim().toLowerCase(); const city = (u.searchParams.get('city') || '').trim().toLowerCase();
    const rows = await sql`select v.slug, v.name, v.category, v.city, v.state, v.logo, count(r.id)::int as n, round(avg(r.score)::numeric, 1) as avg
      from venues v left join reviews r on r.venue_id = v.id
      where v.public and (${q} = '' or lower(v.name) like ${'%' + q + '%'} or lower(coalesce(v.category,'')) like ${'%' + q + '%'}) and (${city} = '' or lower(coalesce(v.city,'')) = ${city})
      group by v.id order by n desc, v.created_at desc limit 60`;
    send(res, 200, { venues: rows.map(r => ({ ...r, avg: r.avg === null ? null : Number(r.avg) })) });
  } catch (e) { console.error(e); fail(res, 500, 'server'); }
}

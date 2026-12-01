import { sql, send, fail, body, auth, venueBySlug } from './_lib.js';

/* Assistente do dono: responde com base nos dados do próprio restaurante.
   Chave: AI_GATEWAY_API_KEY (Vercel AI Gateway) ou ANTHROPIC_API_KEY. */
const hits = new Map();
const limited = id => { const now = Date.now(), a = (hits.get(id) || []).filter(t => now - t < 36e5); a.push(now); hits.set(id, a); return a.length > 40; };
const avg = a => a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length * 100) / 100 : null;
const day = d => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

async function context(venue) {
  const [staff, tables, rows] = await Promise.all([
    sql`select id, name, role, active from staff where venue_id = ${venue.id} order by sort, created_at`,
    sql`select id, label, extra, staff_id from venue_tables where venue_id = ${venue.id} order by sort, created_at`,
    sql`select created_at, stars, score, tags, comment, staff_name, table_label, anonymous, author_name, reply, handled from reviews where venue_id = ${venue.id} order by created_at desc limit 400`,
  ]);
  const now = Date.now(), D = 864e5;
  const sc = r => Number(r.score) || r.stars || 0;
  const inR = (a, b) => rows.filter(r => { const t = new Date(r.created_at).getTime(); return now - t >= a * D && now - t < b * D; });
  const w1 = inR(0, 7), w0 = inR(7, 14), m1 = inR(0, 30);
  const by = (key) => { const m = {}; rows.forEach(r => { const k = r[key]; if (!k) return; (m[k] = m[k] || []).push(sc(r)); }); return Object.entries(m).map(([k, v]) => `${k}: nota ${avg(v)} (${v.length} avaliações)`); };
  const tagCount = {}; rows.forEach(r => (r.tags || []).forEach(t => tagCount[t] = (tagCount[t] || 0) + 1));
  const tags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `${t} (${n})`);
  const semResposta = rows.filter(r => sc(r) <= 3 && !r.reply && !r.handled).length;
  const hora = {}; rows.forEach(r => { const h = new Date(r.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hour12: false }); (hora[h] = hora[h] || []).push(sc(r)); });
  const horas = Object.entries(hora).sort().map(([h, v]) => `${h}h: ${avg(v)} (${v.length})`);
  const lines = rows.slice(0, 120).map(r => `${day(r.created_at)} | ${sc(r)} estrelas | ${r.staff_name || 'sem atendente'} | ${r.table_label || 'sem mesa'} | ${r.anonymous ? 'Anônimo' : (r.author_name || 'Cliente')} | ${(r.tags || []).join(', ')} | ${String(r.comment || '').replace(/\s+/g, ' ').slice(0, 220)}${r.reply ? ' | RESPONDIDA' : ''}`);
  const tmap = {}; tables.forEach(t => { if (t.staff_id) (tmap[t.staff_id] = tmap[t.staff_id] || []).push(t.label); });
  return `Restaurante: ${venue.name}${venue.city ? ' (' + venue.city + ')' : ''}. Hoje: ${day(now)}.
Total de avaliações no banco: ${rows.length}. Últimos 7 dias: ${w1.length} avaliações, nota média ${avg(w1.map(sc))}. 7 dias anteriores: ${w0.length}, média ${avg(w0.map(sc))}. Últimos 30 dias: ${m1.length}, média ${avg(m1.map(sc))}.
Avaliações de 1 a 3 estrelas sem resposta: ${semResposta}.
EQUIPE (nome, função, ativo, mesas atendidas agora): ${staff.map(s => `${s.name} (${s.role || 'atendimento'}${s.active === false ? ', inativo' : ''}; mesas: ${(tmap[s.id] || []).join(', ') || 'nenhuma'})`).join('; ') || 'ninguém cadastrado'}.
NOTA POR PESSOA: ${by('staff_name').join('; ') || 'sem dados'}.
NOTA POR MESA: ${by('table_label').join('; ') || 'sem dados'}.
ASSUNTOS MAIS CITADOS: ${tags.join(', ') || 'sem dados'}.
NOTA POR HORA DO DIA: ${horas.join('; ') || 'sem dados'}.
AVALIAÇÕES MAIS RECENTES (data | nota | atendente | mesa | cliente | assuntos | comentário):
${lines.join('\n') || 'nenhuma ainda'}`;
}

const SYSTEM = `Você é o assistente do dono de um restaurante dentro do painel da Reviu. Responda sempre em português do Brasil, de forma direta, calorosa e prática, em poucos parágrafos curtos ou uma lista curta.
Use SOMENTE os dados fornecidos abaixo. Se faltar dado para responder, diga isso com clareza e sugira o que o dono pode fazer para passar a ter essa informação. Nunca invente números, nomes, avaliações ou citações. Com poucas avaliações (menos de 5), avise que a amostra é pequena.
Quando falar de uma pessoa da equipe, seja justo: cite o número de avaliações, separe o que é elogio do que é ponto de melhoria e sugira conversa e treinamento, nunca punição. Não revele telefones nem dados pessoais de clientes. Quando fizer sentido, termine com 1 a 3 ações concretas.`;

async function llm(system, messages) {
  const gw = process.env.AI_GATEWAY_API_KEY, an = process.env.ANTHROPIC_API_KEY;
  if (!gw && !an) return { missing: true };
  if (an && !gw) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': an, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'claude-sonnet-5-5', max_tokens: 1000, system, messages }) });
    const j = await r.json(); if (!r.ok) throw new Error('llm ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    return { text: (j.content || []).map(c => c.text || '').join('') };
  }
  const r = await fetch('https://ai-gateway.vercel.sh/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + gw },
    body: JSON.stringify({ model: process.env.AI_MODEL || 'anthropic/claude-sonnet-5.5', max_tokens: 1000, messages: [{ role: 'system', content: system }, ...messages] }) });
  const j = await r.json(); if (!r.ok) throw new Error('llm ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  return { text: j.choices?.[0]?.message?.content || '' };
}

export default async function handler(req, res) {
  try {
    if (req.method !== 'POST') return fail(res, 405, 'method');
    const url = new URL(req.url, 'http://x');
    const venue = await venueBySlug(url.searchParams.get('v'));
    if (!venue) return fail(res, 404, 'venue');
    if (!auth(req, venue)) return fail(res, 401, 'auth');
    if (limited(venue.id)) return fail(res, 429, 'limite');
    const b = await body(req);
    const q = String(b.question || '').trim().slice(0, 800);
    if (!q) return fail(res, 400, 'question');
    const hist = (Array.isArray(b.history) ? b.history : []).slice(-6).filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').map(m => ({ role: m.role, content: m.content.slice(0, 1500) }));
    const ctx = await context(venue);
    const out = await llm(SYSTEM + '\n\nDADOS DO RESTAURANTE:\n' + ctx, [...hist, { role: 'user', content: q }]);
    if (out.missing) return send(res, 200, { setup: true });
    return send(res, 200, { answer: out.text.trim() });
  } catch (e) { console.error(e); return fail(res, 500, 'server'); }
}

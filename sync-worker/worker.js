// Оновлення графіків для svitlo.yh-ua.com. Нічого не вигадує: якщо джерело не відповіло, лишає попередні дані.
const HOE = 'https://hoe.com.ua';
const UZ = 'https://energy.uz.gov.ua/api/outages/';
const MONTHS = ['січ', 'лют', 'берез', 'квіт', 'трав', 'черв', 'лип', 'серп', 'верес', 'жовт', 'листопад', 'груд'];
const UA = { 'User-Agent': 'svitlo.yh-ua.com schedule sync', Accept: 'text/html,application/json' };

function kyivDate(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}
function titleDate(title, today) {
  const m = title.toLowerCase().match(/на\s+(\d{1,2})\s+([а-яіїєґ]+)/);
  const month = m ? MONTHS.findIndex((x) => m[2].startsWith(x)) : -1;
  if (month < 0) return null;
  const now = Date.parse(today), year = Number(today.slice(0, 4));
  return [year - 1, year, year + 1].map((y) => new Date(Date.UTC(y, month, Number(m[1])))).sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0].toISOString().slice(0, 10);
}
function toSlots(intervals) {
  const slots = Array(48).fill(0);
  for (const [a, b] of intervals) {
    const min = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    const from = Math.floor(min(a) / 30);
    let to = Math.ceil(min(b) / 30);
    if (to <= from) to = 48; // 22:00–00:00
    for (let i = from; i < Math.min(to, 48); i += 1) slots[i] = 1;
  }
  return slots;
}
function parsePost(html, date) {
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;|\u00a0/g, ' ').replace(/&[mn]dash;/g, '-').replace(/\s+/g, ' ');
  const out = {};
  const one = '(?:з\\s*)?\\d{1,2}:\\d{2}\\s*(?:-|–|—|до)\\s*\\d{1,2}:\\d{2}';
  for (const m of text.matchAll(/Підчерга\s*(\d{1,2})\s*[.,]\s*(\d{1,2})\s*[–—:-]?\s*/gi)) {
    const rest = text.slice(m.index + m[0].length, m.index + m[0].length + 400).split(/Підчерга/i)[0];
    const lead = rest.match(new RegExp('^' + one + '(?:\\s*(?:[;,]|та|і)\\s*' + one + ')*', 'i'));
    const none = /^(вимкнень|відключень)\s+(немає|не)/i.test(rest);
    if (!lead && !none) continue; // незрозумілий рядок не вважаємо «світло є»
    const intervals = lead ? [...lead[0].matchAll(/(\d{1,2}:\d{2})\s*(?:-|–|—|до)\s*(\d{1,2}:\d{2})/g)].map((x) => [x[1], x[2]]) : [];
    const slots = toSlots(intervals), queue = Number(m[1]) + '.' + Number(m[2]);
    out[date + '|' + queue] = { queue, today_date: date, slots, today: Array.from({ length: 24 }, (_, h) => (slots[h * 2] || slots[h * 2 + 1] ? 1 : 0)), today_possible: [], intervals: intervals.map(([start, end]) => ({ start, end })), source: 'hoe_official_news' };
  }
  return out;
}
async function text(url) {
  let err;
  for (let i = 0; i < 2; i += 1) {
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) { err = e; }
  }
  throw new Error(url + ': ' + err.message);
}
async function sync(env, nowMs = Date.now()) {
  const old = (await env.DATA.get('schedules', 'json')) || { schedules: {} };
  const today = kyivDate(nowMs), tomorrow = kyivDate(nowMs + 86400000), stamp = new Date(nowMs).toISOString();
  try {
    const news = await text(HOE + '/post/novini-kompaniji');
    const posts = {};
    for (const m of news.matchAll(/<a\s[^>]*href=["'](\/post\/[^"']+)["'][^>]*>([^<]*ГПВ[^<]*)<\/a>/gi)) {
      const date = titleDate(m[2], today);
      if ((date === today || date === tomorrow) && !posts[date]) posts[date] = m[1]; // перший у списку = найновіший
    }
    if (!/\/post\//.test(news)) throw new Error('сторінка новин обленерго змінилася');
    const schedules = Object.fromEntries(Object.entries(old.schedules).filter(([k]) => k.startsWith(today) || k.startsWith(tomorrow)));
    const problems = [];
    for (const [date, path] of Object.entries(posts)) {
      const parsed = parsePost(await text(HOE + path), date);
      if (Object.keys(parsed).length) Object.assign(schedules, parsed); else problems.push('не розпізнано графік на ' + date);
    }
    const changed = JSON.stringify(schedules) !== JSON.stringify(old.schedules);
    const next = { version: 1, checked_at: stamp, changed_at: changed ? stamp : old.changed_at || stamp, attempted_at: stamp, error: problems.join('; ') || null, posts, schedules };
    await env.DATA.put('schedules', JSON.stringify(next));
    return next;
  } catch (e) {
    const next = { ...old, attempted_at: stamp, error: e.message };
    await env.DATA.put('schedules', JSON.stringify(next));
    return next;
  }
}
const json = (body, status = 200, ttl = 60) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=' + ttl } });

export default {
  async scheduled(event, env) { await sync(env); },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    if (url.pathname === '/schedules.json') {
      let data = await env.DATA.get('schedules', 'json');
      if (!data) data = await sync(env);
      return json(data);
    }
    const uz = url.pathname.match(/^\/uz\/(streets|houses|search)$/);
    if (uz) {
      const q = new URLSearchParams();
      for (const k of ['region_id', 'city', 'street', 'house']) if (url.searchParams.has(k)) q.set(k, url.searchParams.get(k).slice(0, 120));
      try {
        const r = await fetch(UZ + uz[1] + '?' + q, { headers: UA, signal: AbortSignal.timeout(15000), cf: { cacheTtl: 300, cacheEverything: true } });
        return r.ok ? json(await r.text(), 200, 300) : json({ error: 'uz_http_' + r.status }, 502, 0);
      } catch { return json({ error: 'uz_unavailable' }, 502, 0); }
    }
    return json({ error: 'not_found' }, 404);
  },
};

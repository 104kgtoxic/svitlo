// Оновлення графіків для svitlo.yh-ua.com. Нічого не вигадує: якщо джерело не відповіло, лишає попередні дані.
const HOE = 'https://hoe.com.ua';
const UZ = 'https://energy.uz.gov.ua/api/outages/';
const CHANNEL = 'khmelnytskoblenergo';
const SOURCES = { telegram: 'hoe_official_telegram', page: 'hoe_official_page', news: 'hoe_official_news' }; // від найслабшого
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
// Сторінка «Погодинні відключення»: кожен список підчерг належить останній даті перед ним.
function parseHourlyPage(html, dates) {
  const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;|\u00a0/g, ' ').replace(/\s+/g, ' ');
  const marks = [...text.matchAll(/(?<!\d)(\d{1,2})\.(\d{1,2})\.(20\d{2})(?!\d)/g)];
  const out = {};
  marks.forEach((m, i) => {
    const date = m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    if (!dates.includes(date)) return;
    const parsed = parsePost(text.slice(m.index, marks[i + 1]?.index), date);
    if (Object.keys(parsed).length) out[date] = { ...out[date], ...parsed };
  });
  return out;
}
// Офіційний Telegram-канал обленерго: беремо лише пости з датою і списком підчерг, новіший пост важливіший.
function parseTelegram(html, dates) {
  const out = {};
  for (const post of html.split('data-post="' + CHANNEL + '/').slice(1)) {
    const body = post.match(/js-message_text"[^>]*>([\s\S]*?)<\/div>/);
    if (!body) continue;
    for (const [date, set] of Object.entries(parseHourlyPage(body[1], dates))) out[date] = { ...out[date], ...set };
  }
  return out;
}
const outline = (set) => Object.keys(set).sort().map((k) => k.split('|')[1] + '=' + set[k].slots.join('')).join(' ');

const hoursOf = (slots) => Array.from({ length: 24 }, (_, h) => (slots[h * 2] || slots[h * 2 + 1] ? 1 : 0));
const recall = (view, date) => Object.fromEntries(view.split(' ').map((item) => {
  const [queue, bits] = item.split('='), slots = [...bits].map(Number);
  return [date + '|' + queue, { queue, today_date: date, slots, today: hoursOf(slots), today_possible: [] }];
}));

async function sync(env, nowMs = Date.now()) {
  const old = (await env.DATA.get('schedules', 'json')) || { schedules: {} };
  const today = kyivDate(nowMs), tomorrow = kyivDate(nowMs + 86400000), stamp = new Date(nowMs).toISOString();
  const dates = [today, tomorrow], problems = [], posts = {}, found = { news: {}, page: {}, telegram: {} };
  let answered = 0;
  try {
    const news = await text(HOE + '/post/novini-kompaniji');
    if (!/\/post\//.test(news)) throw new Error('сторінка новин обленерго змінилася');
    for (const m of news.matchAll(/<a\s[^>]*href=["'](\/post\/[^"']+)["'][^>]*>([^<]*ГПВ[^<]*)<\/a>/gi)) {
      const date = titleDate(m[2], today);
      if (dates.includes(date) && !posts[date]) posts[date] = m[1]; // перший у списку = найновіший
    }
    for (const [date, path] of Object.entries(posts)) {
      const parsed = parsePost(await text(HOE + path), date);
      if (Object.keys(parsed).length) found.news[date] = parsed; else problems.push('не розпізнано графік на ' + date);
    }
    answered += 1;
  } catch (e) { problems.push(e.message); }
  try {
    const page = await text(QUEUE_PAGE);
    if (!/Погодинні відключення/i.test(page)) throw new Error('сторінка погодинних відключень змінилася');
    found.page = parseHourlyPage(page, dates);
    answered += 1;
  } catch (e) { problems.push(e.message); }
  try {
    const feed = await text('https://t.me/s/' + CHANNEL);
    if (!feed.includes('data-post="' + CHANNEL + '/')) throw new Error('канал обленерго в Telegram не відкрився');
    found.telegram = parseTelegram(feed, dates);
    answered += 1;
  } catch (e) { problems.push(e.message); }

  const schedules = Object.fromEntries(Object.entries(old.schedules).filter(([k]) => dates.includes(k.split('|')[0])));
  const sources = {}, conflicts = {};
  for (const date of dates) {
    const seen = [];
    for (const name of Object.keys(SOURCES)) {
      const before = old.sources?.[date]?.[name], set = found[name][date];
      if (!set) {
        // Джерело зараз мовчить: пам'ятаємо його останній графік, щоб не повернутися до старішого.
        if (before) { (sources[date] ||= {})[name] = before; seen.push({ name, set: recall(before.view, date), changed_at: before.changed_at }); }
        continue;
      }
      const view = outline(set);
      const changed_at = before?.view === view ? before.changed_at : stamp;
      (sources[date] ||= {})[name] = { view, changed_at };
      seen.push({ name, set, changed_at });
    }
    // Діє джерело, яке змінилося останнім; якщо одночасно, то новина, далі сторінка, далі Telegram.
    const rank = Object.keys(SOURCES);
    seen.sort((x, y) => (x.changed_at === y.changed_at ? rank.indexOf(x.name) - rank.indexOf(y.name) : x.changed_at < y.changed_at ? -1 : 1));
    for (const { name, set } of seen) for (const [key, value] of Object.entries(set)) schedules[key] = { ...value, source: SOURCES[name] };
    const used = seen.at(-1);
    const differ = new Set();
    for (const { set } of seen.slice(0, -1)) for (const key of new Set([...Object.keys(set), ...Object.keys(used.set)])) {
      if (set[key]?.slots.join('') !== used.set[key]?.slots.join('')) differ.add(key.split('|')[1]);
    }
    if (differ.size) conflicts[date] = { queues: [...differ].sort(), used: used.name };
  }
  const slotsOnly = (all) => JSON.stringify(Object.keys(all).sort().map((k) => [k, all[k].slots]));
  const changed = slotsOnly(schedules) !== slotsOnly(old.schedules);
  const next = {
    version: 1, checked_at: answered ? stamp : old.checked_at, changed_at: changed ? stamp : old.changed_at || stamp, attempted_at: stamp,
    error: problems.join('; ') || null, posts, conflicts, sources, schedules,
  };
  await env.DATA.put('schedules', JSON.stringify(next));
  if (botReady(env)) {
    try {
      if (changed) await queueChanges(env, old.schedules, schedules, today);
      await watchErrors(env, next, nowMs);
    } catch (e) { console.error('bot', e.message); } // бот не має заважати графікам
  }
  return next;
}

// ---- Адреси й черги з офіційного файлу обленерго (XLSX) ----
const ADDRESS_CRON = '7 * * * *';
const QUEUE_PAGE = HOE + '/page/pogodinni-vidkljuchennja';
const FILE = { ...UA, Accept: '*/*' };
const squeeze = (value) => value.replace(/\s+/g, ' ').trim();
const unxml = (value) => value.replace(/&(?:lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (x) => ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' })[x.toLowerCase()] ?? String.fromCodePoint(/^&#x/i.test(x) ? parseInt(x.slice(3), 16) : parseInt(x.slice(2), 10)));

// У назві файлу дата записана як ДДММРРРР (29122026).
function fileDate(name) {
  const m = name.match(/(\d{2})(\d{2})(20\d{2})\.xlsx$/i);
  return m ? m[3] + m[2] + m[1] : '0';
}
function findWorkbook(page) {
  const files = [];
  for (const m of page.matchAll(/href=["']([^"']+\.xlsx)["']/gi)) {
    let name;
    try { name = decodeURIComponent(m[1]); } catch { name = m[1]; }
    if (/Черги_на_відключення_Шепетівський_РЕМ_/i.test(name)) files.push({ name, date: fileDate(name) });
  }
  if (!files.length) throw new Error('файл черг Шепетівського РЕМ не знайдено на сайті обленерго');
  return new URL(encodeURI(files.reduce((a, b) => (b.date > a.date ? b : a)).name), HOE).href;
}
async function unzip(buffer, wanted) {
  const view = new DataView(buffer), out = {};
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('файл черг пошкоджено');
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i -= 1) {
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), nameLength = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, nameLength));
    if (wanted.includes(name)) {
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const body = new Response(buffer.slice(from, from + size)).body;
      out[name] = await new Response(method === 8 ? body.pipeThrough(new DecompressionStream('deflate-raw')) : body).text();
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return out;
}
const runs = (xml) => { let text = ''; for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)) text += m[1]; return unxml(text); };
async function workbookRows(buffer) {
  const files = await unzip(buffer, ['xl/sharedStrings.xml', 'xl/worksheets/sheet1.xml']);
  const shared = [...(files['xl/sharedStrings.xml'] || '').matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => runs(m[1] || ''));
  const rows = [];
  for (const row of (files['xl/worksheets/sheet1.xml'] || '').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const values = ['', '', '', ''];
    for (const cell of row[1].matchAll(/<c r="([A-D])\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const body = cell[3] || '', value = (body.match(/<v>([^<]*)<\/v>/) || [])[1];
      values[cell[1].charCodeAt(0) - 65] = /t="s"/.test(cell[2]) ? shared[Number(value)] ?? '' : value === undefined ? runs(body) : unxml(value);
    }
    rows.push(values);
  }
  return rows;
}
function houseLabel(value) {
  const label = squeeze(value).replaceAll('\\', '/').replace(/\s*\/\s*/g, '/')
    .replace(/(?<=\d)[\s-]*([А-ЯІЇЄҐа-яіїєґ])(?=\/|$)/g, (_, letter) => letter.toUpperCase()).replace(/[ .-]+$/, '');
  return /\d/.test(label) ? label : null;
}
function splitHouses(value) {
  const list = [];
  let previous = '';
  for (const raw of value.split(',')) {
    let item = squeeze(raw);
    if (!item) continue;
    if (previous && /^(п|під|кв|корп|прим)\.?\s*\d/i.test(item)) item = previous + ' ' + item;
    const label = houseLabel(item);
    if (label) { list.push(label); previous = label; }
  }
  return list;
}
// { місто: { вулиця: { черга: [будинки] } } }; будинок у двох чергах має ключ «1.1+2.1»
function buildAddresses(rows) {
  const titles = ['населений пункт', 'вулиця', 'список будинків', 'черга/підчерга'];
  const header = rows.findIndex((row) => { const names = row.map((x) => squeeze(x).toLowerCase()); return titles.every((x) => names.includes(x)); });
  if (header < 0) throw new Error('у файлі черг змінилися заголовки');
  const cities = new Map();
  for (const [rawCity, rawStreet, rawHouses, rawQueue] of rows.slice(header + 1)) {
    const city = squeeze(rawCity), street = squeeze(rawStreet), m = rawQueue.match(/(\d{1,2})\s*[.,]\s*(\d{1,2})/);
    if (!city || !street || !m) continue;
    const queue = Number(m[1]) + '.' + Number(m[2]);
    const cityKey = city.toLowerCase(), streetKey = street.toLowerCase();
    if (!cities.has(cityKey)) cities.set(cityKey, { streets: new Map() });
    const c = cities.get(cityKey);
    c.label = city;
    if (!c.streets.has(streetKey)) c.streets.set(streetKey, { houses: new Map() });
    const s = c.streets.get(streetKey);
    s.label = street;
    for (const house of splitHouses(rawHouses)) {
      const had = s.houses.get(house);
      if (!had) s.houses.set(house, queue);
      else if (!had.split('+').includes(queue)) s.houses.set(house, had + '+' + queue);
    }
  }
  const places = {};
  let count = 0;
  for (const c of cities.values()) {
    places[c.label] = {};
    for (const s of c.streets.values()) {
      const queues = places[c.label][s.label] = {};
      for (const [house, queue] of s.houses) { (queues[queue] ||= []).push(house); count += 1; }
    }
  }
  return { places, count };
}
async function syncAddresses(env, nowMs = Date.now()) {
  const old = (await env.DATA.get('addresses-status', 'json')) || {};
  const stamp = new Date(nowMs).toISOString();
  let next;
  try {
    const url = findWorkbook(await text(QUEUE_PAGE));
    const head = await fetch(url, { method: 'HEAD', headers: FILE, signal: AbortSignal.timeout(20000) });
    if (!head.ok) throw new Error('файл черг: HTTP ' + head.status);
    const signature = [url, head.headers.get('etag'), head.headers.get('last-modified'), head.headers.get('content-length')].join(' ');
    if (signature === old.signature) next = { ...old, checked_at: stamp, attempted_at: stamp, error: null };
    else {
      const file = await fetch(url, { headers: FILE, signal: AbortSignal.timeout(30000) });
      if (!file.ok) throw new Error('файл черг: HTTP ' + file.status);
      const { places, count } = buildAddresses(await workbookRows(await file.arrayBuffer()));
      // Захист: різке зменшення списку означає збій у файлі, а не зникнення будинків.
      if (count < (old.count ? old.count * 0.9 : 50000)) throw new Error('у новому файлі підозріло мало адрес: ' + count);
      await env.DATA.put('addresses', JSON.stringify({ version: 3, source: url, updated_at: stamp, places }));
      next = { signature, source: url, count, updated_at: stamp, checked_at: stamp, attempted_at: stamp, error: null };
    }
  } catch (e) { next = { ...old, attempted_at: stamp, error: e.message }; }
  await env.DATA.put('addresses-status', JSON.stringify(next));
  return next;
}
const json = (body, status = 200, ttl = 60) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=' + ttl } });

// ---- Telegram-бот: сповіщення про новий або змінений графік ----
// Зберігаємо лише номер чату й черги. Без TELEGRAM_BOT_TOKEN і бази DB бот вимкнений.
const QUEUES = [1, 2, 3, 4, 5, 6].flatMap((n) => [n + '.1', n + '.2']);
const SITE = 'https://svitlo.yh-ua.com';
const SEND_LIMIT = 25; // на безкоштовному тарифі до 50 запитів за один запуск
const botReady = (env) => Boolean(env.TELEGRAM_BOT_TOKEN && env.DB);

async function telegram(env, method, body) {
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const data = await r.json().catch(() => ({}));
  return { ok: Boolean(data.ok), status: r.status, result: data.result };
}
async function hookSecret(env) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('svitlo-hook:' + env.TELEGRAM_BOT_TOKEN));
  return [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const getMeta = async (env, key) => (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first())?.value ?? null;
const setMeta = (env, key, value) => env.DB.prepare('INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(key, value).run();

async function setupBot(env) {
  const url = env.BOT_URL + '/tg/hook';
  if (!env.BOT_URL || (await getMeta(env, 'hook')) === url) return;
  const hook = await telegram(env, 'setWebhook', { url, secret_token: await hookSecret(env), allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
  if (!hook.ok) { console.error('setWebhook', hook.status); return; }
  await telegram(env, 'setMyCommands', { commands: [{ command: 'start', description: 'Вибрати чергу' }, { command: 'stop', description: 'Вимкнути сповіщення' }] });
  await setMeta(env, 'hook', url);
}

const clock = (slot) => String(Math.floor(slot / 2)).padStart(2, '0') + (slot % 2 ? ':30' : ':00');
function outageText(slots) {
  const ranges = [];
  let start = null;
  [...slots, 0].forEach((off, i) => {
    if (off && start === null) start = i;
    if (!off && start !== null) { ranges.push(clock(start) + '–' + clock(i)); start = null; }
  });
  return ranges.length ? 'Без світла: ' + ranges.join(', ') : 'Відключень немає';
}
const dayTitle = (date, today) => (date === today ? 'сьогодні' : 'завтра') + ', ' + new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(date + 'T12:00:00Z'));

// Порівнює старі й нові графіки та ставить повідомлення в чергу на надсилання.
async function queueChanges(env, before, after, today) {
  const changed = Object.entries(after).filter(([key, item]) => before[key]?.slots.join('') !== item.slots.join(''));
  for (const date of [...new Set(changed.map(([, item]) => item.today_date))]) {
    const items = new Map(changed.filter(([, item]) => item.today_date === date).map(([key, item]) => [item.queue, { item, isNew: !before[key] }]));
    const marks = [...items.keys()].map(() => '?').join(',');
    const { results } = await env.DB.prepare('SELECT chat, group_concat(queue) AS queues FROM subs WHERE queue IN (' + marks + ') GROUP BY chat').bind(...items.keys()).all();
    if (!results.length) continue;
    const statements = [];
    for (const row of results) {
      const queues = row.queues.split(',').sort();
      const isNew = queues.every((q) => items.get(q).isNew);
      const text = (isNew ? 'Графік на ' : 'Графік змінився: ') + dayTitle(date, today) + '\n\n'
        + queues.map((q) => 'Черга ' + q + '\n' + outageText(items.get(q).item.slots)).join('\n\n') + '\n\nДжерело: Хмельницькобленерго\n' + SITE;
      statements.push(env.DB.prepare('DELETE FROM outbox WHERE chat = ? AND day = ?').bind(row.chat, date), env.DB.prepare('INSERT INTO outbox (chat, day, text) VALUES (?, ?, ?)').bind(row.chat, date, text));
    }
    for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
  }
}

async function sendOutbox(env, nowMs) {
  const today = kyivDate(nowMs);
  const { results } = await env.DB.prepare('SELECT id, chat, day, text FROM outbox ORDER BY id LIMIT ?').bind(SEND_LIMIT).all();
  if (!results.length) return;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', hourCycle: 'h23' }).format(new Date(nowMs)));
  const quiet = hour >= 23 || hour < 7; // уночі без звуку
  const statements = [];
  for (let i = 0; i < results.length; i += 5) {
    await Promise.all(results.slice(i, i + 5).map(async (row) => {
      const done = env.DB.prepare('DELETE FROM outbox WHERE id = ?').bind(row.id);
      if (row.day < today) { statements.push(done); return; } // застаріле не надсилаємо
      const sent = await telegram(env, 'sendMessage', { chat_id: row.chat, text: row.text, disable_notification: quiet, link_preview_options: { is_disabled: true } }).catch(() => ({ ok: false, status: 0 }));
      if (sent.ok) statements.push(done);
      else if (sent.status === 403 || sent.status === 400) statements.push(done, env.DB.prepare('DELETE FROM subs WHERE chat = ?').bind(row.chat)); // бота заблоковано
    }));
  }
  if (statements.length) await env.DB.batch(statements);
}

// Власник отримує повідомлення, якщо графіки не оновлюються або їх не вдалося прочитати.
async function watchErrors(env, data, nowMs) {
  const owner = await getMeta(env, 'owner');
  if (!owner) return;
  const state = JSON.parse((await getMeta(env, 'alert')) || '{"bad":0,"told":false}');
  const urgent = /не розпізнано/.test(data.error || ''), silent = nowMs - Date.parse(data.checked_at) > 3600000;
  const next = { bad: data.error ? state.bad + 1 : 0, told: state.told };
  let text = '';
  if (data.error && !state.told && (urgent || silent || next.bad >= 4)) {
    next.told = true;
    text = (urgent ? 'Сайт не зміг прочитати новий графік обленерго.' : silent ? 'Графіки не оновлюються понад годину.' : 'Одне з джерел графіків не відповідає близько години. Інші працюють.') + '\n\n' + data.error;
  } else if (!data.error && state.told) { next.told = false; text = 'Графіки знову оновлюються без помилок.'; }
  if (text) { const sent = await telegram(env, 'sendMessage', { chat_id: Number(owner), text: text.slice(0, 3500) }); if (!sent.ok) return; }
  if (next.bad !== state.bad || next.told !== state.told) await setMeta(env, 'alert', JSON.stringify(next));
}

const keyboard = (mine) => ({ inline_keyboard: [0, 1, 2, 3].map((row) => QUEUES.slice(row * 3, row * 3 + 3).map((q) => ({ text: (mine.includes(q) ? '✓ ' : '') + q, callback_data: 'q' + q }))) });
const myQueues = async (env, chat) => (await env.DB.prepare('SELECT queue FROM subs WHERE chat = ? ORDER BY queue').bind(chat).all()).results.map((x) => x.queue);
const follow = (env, chat, queue) => env.DB.prepare('INSERT OR IGNORE INTO subs (chat, queue) VALUES (?, ?)').bind(chat, queue).run();

async function currentText(env, queue) {
  const data = (await env.DATA.get('schedules', 'json')) || { schedules: {} };
  const today = kyivDate(Date.now()), dates = [today, kyivDate(Date.now() + 86400000)];
  return dates.map((date) => { const item = data.schedules[date + '|' + queue]; return 'Графік на ' + dayTitle(date, today) + '\n' + (item ? outageText(item.slots) : 'Оператор його ще не опублікував'); }).join('\n\n');
}

async function botUpdate(env, update) {
  const say = (chat, text, extra = {}) => telegram(env, 'sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true }, ...extra });
  const tap = update.callback_query;
  if (tap) {
    const queue = String(tap.data || '').slice(1), chat = tap.message?.chat?.id;
    if (!chat || tap.message.chat.type !== 'private' || !QUEUES.includes(queue)) return;
    const had = (await myQueues(env, chat)).includes(queue);
    if (had) await env.DB.prepare('DELETE FROM subs WHERE chat = ? AND queue = ?').bind(chat, queue).run(); else await follow(env, chat, queue);
    await telegram(env, 'answerCallbackQuery', { callback_query_id: tap.id, text: had ? 'Чергу ' + queue + ' вимкнено' : 'Чергу ' + queue + ' увімкнено' });
    await telegram(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: tap.message.message_id, reply_markup: keyboard(await myQueues(env, chat)) });
    return;
  }
  const message = update.message, chat = message?.chat?.id;
  if (!chat || message.chat.type !== 'private') return;
  const [command, payload = ''] = String(message.text || '').trim().split(/\s+/);
  if (command === '/stop') {
    await env.DB.batch([env.DB.prepare('DELETE FROM subs WHERE chat = ?').bind(chat), env.DB.prepare('DELETE FROM outbox WHERE chat = ?').bind(chat)]);
    await say(chat, 'Сповіщення вимкнено. Щоб увімкнути знову, надішліть /start.');
    return;
  }
  if (command === '/start' && payload.startsWith('owner_')) {
    const code = await getMeta(env, 'owner_code');
    if (code && payload === 'owner_' + code) {
      await env.DB.batch([env.DB.prepare("INSERT INTO meta (key, value) VALUES ('owner', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1").bind(String(chat)), env.DB.prepare("DELETE FROM meta WHERE key = 'owner_code'")]);
      await say(chat, 'Готово. Сюди приходитимуть повідомлення, якщо графіки перестануть оновлюватися.');
      return;
    }
  }
  const asked = command === '/start' ? payload.match(/^q([1-6])-([12])$/) : null;
  if (asked) {
    const queue = asked[1] + '.' + asked[2];
    await follow(env, chat, queue);
    await say(chat, 'Сповіщення для черги ' + queue + ' увімкнено. Напишу, коли з’явиться або зміниться графік обленерго.\n\n' + (await currentText(env, queue)) + '\n\nЗмінити черги: /start\nВимкнути: /stop');
    return;
  }
  await say(chat, 'Виберіть свою чергу, можна кілька. Напишу, коли з’явиться або зміниться графік обленерго.\n\nНе знаєте черги? Знайдіть її за адресою: ' + SITE, { reply_markup: keyboard(await myQueues(env, chat)) });
}

export default {
  async scheduled(event, env) {
    // Адреси раз на годину, графіки кожні 15 хвилин, повідомлення бота щохвилини.
    if (event.cron === ADDRESS_CRON) return void (await syncAddresses(env));
    if (event.cron !== '* * * * *' || new Date(event.scheduledTime).getUTCMinutes() % 15 === 0) await sync(env);
    if (botReady(env)) { await setupBot(env); await sendOutbox(env, Date.now()); }
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/tg/hook' && request.method === 'POST' && botReady(env)) {
      if (request.headers.get('x-telegram-bot-api-secret-token') !== (await hookSecret(env))) return json({ error: 'forbidden' }, 403, 0);
      try { await botUpdate(env, await request.json()); } catch (e) { console.error('hook', e.message); }
      return json({ ok: true }, 200, 0);
    }
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    if (url.pathname === '/schedules.json') {
      let data = await env.DATA.get('schedules', 'json');
      if (!data) data = await sync(env);
      return json(data);
    }
    if (url.pathname === '/addresses.json') {
      const body = await env.DATA.get('addresses', 'stream');
      return body ? new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' } }) : json({ error: 'not_ready' }, 503, 0);
    }
    if (url.pathname === '/addresses-status.json') return json((await env.DATA.get('addresses-status', 'json')) || {});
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

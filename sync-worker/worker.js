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

// ---- Telegram-бот: години відключень на сьогодні й нагадування ----
// Черга обленерго має код «3.1», черга Укрзалізниці «u2107» (її номер в API). Зберігаємо лише номер чату, черги й час нагадувань.
// Безкоштовно бот працює до наступного дня, потім чистить чат і чекає на «Перезапустити бота»; вибрані черги діють тиждень після переходу із сайту.
// Оплачений доступ (chats.paid) працює без перезапуску. Налаштування зберігаються для кожної людини. Про завтра бот не пише. Без TELEGRAM_BOT_TOKEN і бази DB він вимкнений.
const QUEUES = [1, 2, 3, 4, 5, 6].flatMap((n) => [n + '.1', n + '.2']);
const SITE = 'https://svitlo.yh-ua.com';
const SEND_LIMIT = 25; // на безкоштовному тарифі до 50 запитів за один запуск
const WEEK = 7 * 86400000;
const AHEAD = { 15: '15 хвилин', 30: '30 хвилин', 45: '45 хвилин', 60: '1 годину', 120: '2 години' }; // за скільки нагадати
const DEFAULT_AHEAD = 30; // як і в календарі
const DEFAULT_HOURS = [7, 23];
const botReady = (env) => Boolean(env.TELEGRAM_BOT_TOKEN && env.DB);
const toSite = (text = 'Відкрити сайт') => [{ text, url: SITE }];

async function telegram(env, method, body) {
  const r = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/' + method, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  const data = await r.json().catch(() => ({}));
  return { ok: Boolean(data.ok), status: r.status, result: data.result };
}
// Запам'ятовуємо номери повідомлень, щоб наступного дня прибрати їх із чату.
const remember = (env, chat, id, nowMs) => env.DB.prepare('INSERT OR IGNORE INTO msgs (chat, id, at) VALUES (?, ?, ?)').bind(chat, id, nowMs).run();
async function send(env, body, nowMs = Date.now()) {
  const sent = await telegram(env, 'sendMessage', { link_preview_options: { is_disabled: true }, ...body });
  if (sent.ok && sent.result?.message_id) await remember(env, body.chat_id, sent.result.message_id, nowMs);
  return sent;
}
async function wipe(env, chat, keep, nowMs) {
  // Telegram дозволяє видаляти лише повідомлення, молодші за 48 годин.
  const { results } = await env.DB.prepare('SELECT id FROM msgs WHERE chat = ? AND id <> ? AND at > ? ORDER BY id DESC LIMIT 100').bind(chat, keep, nowMs - 47 * 3600000).all();
  const ids = new Set(results.map((x) => x.id));
  // На тесті прибираємо й ті повідомлення, що були до обліку номерів.
  if (env.PAY_TEST === '1') for (let id = keep - 1; id > 0 && ids.size < 100; id -= 1) ids.add(id);
  if (ids.size) {
    const list = [...ids].sort((x, y) => x - y), gone = await telegram(env, 'deleteMessages', { chat_id: chat, message_ids: list }).catch(() => ({ ok: false, status: 0 }));
    if (!gone.ok) { // якщо список не прийнято, пробуємо по одному
      console.error('wipe', gone.status);
      for (const id of list.slice(-20)) await telegram(env, 'deleteMessage', { chat_id: chat, message_id: id }).catch(() => {});
    }
    await setMeta(env, 'wipe', list.length + ' ' + gone.status);
  }
  await env.DB.prepare('DELETE FROM msgs WHERE chat = ? AND id <> ?').bind(chat, keep).run();
}
async function hookSecret(env) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('svitlo-hook:' + env.TELEGRAM_BOT_TOKEN));
  return [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const getMeta = async (env, key) => (await env.DB.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first())?.value ?? null;
const setMeta = (env, key, value) => env.DB.prepare('INSERT INTO meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?2').bind(key, value).run();

// База спільна, а вебхук у бота один: щойно основна програма (BOT_MAIN) отримує ключ бота, тестова поступається їй.
async function ownsBot(env) {
  const host = await getMeta(env, 'host');
  if (env.BOT_MAIN === '1') { if (host !== env.BOT_URL) await setMeta(env, 'host', env.BOT_URL); return true; }
  return !host || host === env.BOT_URL;
}
async function setupBot(env) {
  const url = env.BOT_URL + '/tg/hook', mark = url + '#11' + (payReady(env) ? 'p' : '');
  if (!env.BOT_URL || (await getMeta(env, 'hook')) === mark) return;
  const hook = await telegram(env, 'setWebhook', { url, secret_token: await hookSecret(env), allowed_updates: ['message', 'callback_query'], drop_pending_updates: false });
  if (!hook.ok) { console.error('setWebhook', hook.status); return; }
  await telegram(env, 'setMyCommands', { commands: [{ command: 'start', description: 'Відключення сьогодні' }, { command: 'before', description: 'Час нагадування про відключення' }, { command: 'time', description: 'Час нагадування про графік' }, ...(payReady(env) ? [{ command: 'tasks', description: 'Мої справи перед відключенням' }, { command: 'code', description: 'Активувати код із сайту' }] : []), { command: 'clear', description: 'Очистити чат' }, { command: 'stop', description: 'Вимкнути нагадування' }] });
  await setMeta(env, 'hook', mark);
  if ((await getMeta(env, 'photo')) === 'ok') return;
  const form = new FormData();
  form.append('photo', JSON.stringify({ type: 'static', photo: 'attach://avatar' }));
  form.append('avatar', new Blob([Uint8Array.from(atob(AVATAR), (x) => x.charCodeAt(0))], { type: 'image/jpeg' }), 'avatar.jpg');
  const photo = await fetch('https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/setMyProfilePhoto', { method: 'POST', body: form, signal: AbortSignal.timeout(10000) }).then((r) => r.json()).catch(() => ({}));
  await setMeta(env, 'photo', photo.ok ? 'ok' : String(photo.description || 'немає відповіді').slice(0, 200));
}

const clock = (slot) => String(Math.floor(slot / 2)).padStart(2, '0') + (slot % 2 ? ':30' : ':00');
function rangesOf(slots) {
  const ranges = [];
  let start = null;
  [...slots, 0].forEach((off, i) => {
    if (off && start === null) start = i;
    if (!off && start !== null) { ranges.push([start, i]); start = null; }
  });
  return ranges;
}
const span = ([a, b]) => clock(a) + '–' + clock(b);
const dayName = (date) => new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', day: 'numeric', month: 'long' }).format(new Date(date + 'T12:00:00Z'));
// Дата з роком, якщо він уже інший.
const farDay = (ms, nowMs) => { const date = kyivDate(ms), year = date.slice(0, 4); return dayName(date) + (year === kyivDate(nowMs).slice(0, 4) ? '' : ' ' + year + ' року'); };
function kyivMinute(ms) {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)).split(':').map(Number);
  return h * 60 + m;
}

// Бот працює до початку вибраних годин наступного дня (для цілої доби до 07:00).
const restartHour = ([a, b]) => (a === 0 && b === 24 ? 7 : a);
function nextRestart(nowMs, hours, date = kyivDate(nowMs + 86400000)) {
  const want = restartHour(hours) * 60, guess = Date.parse(date + 'T00:00:00Z') + want * 60000 - 2 * 3600000;
  return guess + ((want - kyivMinute(guess) + 2160) % 1440 - 720) * 60000;
}

// Тижневий графік черги Укрзалізниці дізнаємося за однією з її адрес, бо іншого способу в API немає.
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
async function saveUz(env, place, data, stamp) {
  for (const q of Array.isArray(data?.queues) ? data.queues.slice(0, 3) : []) {
    if (!Number.isInteger(q.id) || !/^\d{1,2}(\.\d{1,2})?$/.test(String(q.number)) || !q.schedule) continue;
    await env.DB.prepare('INSERT INTO uz (id, number, place, week, checked) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (id) DO UPDATE SET number = ?2, place = ?3, week = ?4, checked = ?5').bind('u' + q.id, String(q.number), place, JSON.stringify(q.schedule), stamp).run();
  }
}
// Сервер Укрзалізниці часто не відповідає з першого разу (HTTP 525), тому пробуємо кілька разів.
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const askUz = (path, init = {}) => fetch(UZ + path, { headers: UA, signal: AbortSignal.timeout(15000), ...init });
const UZ_TRIES = 8, UZ_REQUESTS = 24; // за один запуск; разом із рештою запитів має бути менше за 50
async function syncUz(env, nowMs, wait = 2000) {
  let { results: left } = await env.DB.prepare("SELECT id, place FROM uz WHERE id IN (SELECT queue FROM subs WHERE queue LIKE 'u%') ORDER BY checked LIMIT 10").all();
  let used = 0;
  for (let round = 1; left.length && round <= UZ_TRIES && used < UZ_REQUESTS; round += 1) {
    if (round > 1) await pause(wait);
    const failed = [];
    await Promise.all(left.map(async (row) => {
      if (used >= UZ_REQUESTS) return void failed.push(row);
      used += 1;
      try {
        const r = await askUz('search?' + row.place);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        await saveUz(env, row.place, await r.json(), nowMs);
      } catch (e) { failed.push({ ...row, error: e.message }); }
    }));
    left = failed;
  }
  for (const row of left) console.error('uz', row.id, row.error); // лишається попередній графік
  return used;
}

// Сьогоднішні графіки всіх черг: { назва, slots }; slots = null, якщо оператор графіка ще не опублікував.
async function todayBoard(env, nowMs) {
  const data = (await env.DATA.get('schedules', 'json')) || { schedules: {} }, date = kyivDate(nowMs), board = {};
  for (const q of QUEUES) board[q] = { name: 'Черга ' + q + ', обленерго', button: q + ' обленерго', slots: data.schedules[date + '|' + q]?.slots ?? null };
  for (const row of (await env.DB.prepare('SELECT id, number, week FROM uz').all()).results) {
    const day = JSON.parse(row.week)[WEEKDAYS[new Date(date + 'T12:00:00Z').getUTCDay()]] || [];
    const intervals = day.map((x) => String(x).match(/(\d{1,2}:\d{2})\s*[-–—]\s*(\d{1,2}:\d{2})/)).filter(Boolean).map((m) => [m[1], m[2]]);
    board[row.id] = { name: 'Черга ' + row.number + ', Укрзалізниця', button: row.number + ' Укрзалізниця', slots: toSlots(intervals) };
  }
  return board;
}
function hoursText({ name, slots }) {
  const ranges = slots && rangesOf(slots);
  return name + '\n' + (!ranges ? 'Графіка на сьогодні ще немає' : ranges.length ? 'Без світла:\n' + ranges.map(span).join('\n') : 'Відключень немає');
}

const lasts = (m) => [m >= 60 ? Math.floor(m / 60) + ' год' : '', m % 60 ? m % 60 + ' хв' : ''].filter(Boolean).join(' ');
// Головне в першому рядку: його видно в сповіщенні на заблокованому екрані.
function reminderText({ name }, [a, b], minute) {
  const left = a * 30 - minute;
  return 'О ' + clock(a) + ' вимкнуть світло' + (left > 0 ? ', через ' + lasts(left) : '') + '\nЗа графіком до ' + clock(b) + ' (' + lasts((b - a) * 30) + ')\n' + name;
}

const inHours = (row, minute) => (row.start < row.stop ? minute >= row.start * 60 && minute < row.stop * 60 : minute >= row.start * 60 || minute < row.stop * 60);
const soon = (slots, minute, ahead) => rangesOf(slots).filter(([a]) => a * 30 - ahead <= minute).at(-1)?.[0] ?? -1;

// Раз на 5 хвилин вирішує, кому що надіслати: графік на день, зміну графіка, нагадування або прохання перезапустити бота.
// Вид листа: 0 = нагадування, 1 = графік, 2 = новий день з кнопкою перезапуску, 3 = новий день в оплачених, 4 = треба зайти на сайт; 2–4 чистять чат.
async function plan(env, nowMs) {
  const { results } = await env.DB.prepare('SELECT s.chat, s.queue, s.until, s.day, s.view, s.reminded, s.reminded2, c.start, c.stop, c.ahead, c.ahead2, c.active, c.paid FROM subs s JOIN chats c ON c.chat = s.chat WHERE c.active > 0 ORDER BY s.chat, s.queue').all();
  if (!results.length) return;
  const board = await todayBoard(env, nowMs), today = kyivDate(nowMs), minute = kyivMinute(nowMs), left = 1440 - minute;
  const tasks = Map.groupBy((await env.DB.prepare('SELECT t.id, t.chat, t.text, t.ahead, t.reminded FROM tasks t JOIN chats c ON c.chat = t.chat WHERE c.paid > ? AND t.ahead > 0 ORDER BY t.id').bind(nowMs).all()).results, (x) => x.chat);
  const letters = new Map(), statements = [], chats = new Map();
  const add = (chat, text, minutes, kind) => { const x = letters.get(chat) || { texts: [], until: 0, kind: 0 }; x.texts.push(text); x.until = Math.max(x.until, nowMs + minutes * 60000); x.kind = Math.max(x.kind, kind); letters.set(chat, x); };
  const seen = (row, item) => env.DB.prepare('UPDATE subs SET day = ?, view = ?, reminded = ?, reminded2 = ? WHERE chat = ? AND queue = ?').bind(today, item.slots.join(''), today + '|' + soon(item.slots, minute, row.ahead), today + '|' + soon(item.slots, minute, row.ahead2), row.chat, row.queue);
  for (const row of results) chats.set(row.chat, [...(chats.get(row.chat) || []), row]);
  for (const [chat, rows] of chats) {
    const { active, paid, start, stop } = rows[0];
    if (active <= nowMs) {
      if (paid > nowMs) {
        add(chat, 'Сьогодні, ' + dayName(today) + '\n\n' + rows.map((row) => hoursText(board[row.queue] || { name: 'Черга', slots: null })).join('\n\n'), left, 3);
        statements.push(env.DB.prepare('UPDATE chats SET active = ? WHERE chat = ?').bind(nextRestart(nowMs, [start, stop]), chat), ...rows.filter((row) => board[row.queue]?.slots).map((row) => seen(row, board[row.queue])));
        continue;
      }
      const alive = rows.some((row) => row.until > nowMs), keep = rows.find((row) => row.until > nowMs)?.queue ?? '';
      add(chat, alive ? NEW_DAY : WEEK_OVER, 1440, alive ? 2 : 4);
      statements.push(env.DB.prepare('UPDATE chats SET active = 0 WHERE chat = ?').bind(chat), env.DB.prepare('DELETE FROM subs WHERE chat = ? AND (until <= ? OR queue <> ?)').bind(chat, nowMs, keep));
      continue;
    }
    for (const row of rows) {
      const item = board[row.queue];
      if (!item?.slots || !inHours(row, minute)) continue;
      const ranges = rangesOf(item.slots), told = row.day === today;
      const morning = minute >= 420 || !inHours(row, 420); // на всю добу: графік дня о 07:00, а не опівночі
      if (told && row.view !== item.slots.join('')) { add(chat, 'Графік на сьогодні змінився\n' + hoursText(item), left, 1); statements.push(seen(row, item)); continue; }
      if (!told && morning && ranges.some(([, b]) => b * 30 > minute)) { add(chat, 'Сьогодні, ' + dayName(today) + '\n' + hoursText(item), left, 1); statements.push(seen(row, item)); continue; }
      // Перше нагадування є в усіх, друге (ahead2) лише в оплачених. Якщо настав час обох, надсилаємо одне.
      const next = (ahead, last) => { const range = ranges.find(([a]) => a * 30 >= minute && a * 30 - ahead <= minute); return range && last !== today + '|' + range[0] ? range : null; };
      const first = next(row.ahead, row.reminded), second = paid > nowMs && row.ahead2 ? next(row.ahead2, row.reminded2) : null, range = first || second;
      if (!range) continue;
      add(chat, reminderText(item, range, minute), Math.max(10, range[0] * 30 - minute), 0);
      statements.push(env.DB.prepare('UPDATE subs SET reminded = ?, reminded2 = ? WHERE chat = ? AND queue = ?').bind(first ? today + '|' + first[0] : row.reminded, second ? today + '|' + second[0] : row.reminded2, chat, row.queue));
    }
    // Справи: одна справа на одне відключення, навіть якщо воно є в кількох чергах.
    if (!tasks.has(chat) || !inHours(rows[0], minute)) continue;
    const starts = [...new Set(rows.flatMap((row) => rangesOf(board[row.queue]?.slots || []).map(([a]) => a)))].filter((a) => a * 30 >= minute).sort((a, b) => a - b);
    for (const a of starts) {
      const due = tasks.get(chat).filter((x) => a * 30 - x.ahead <= minute && !(x.reminded.startsWith(today) && x.reminded.slice(11).split(',').includes(String(a))));
      if (!due.length) continue;
      add(chat, 'До ' + clock(a) + ', поки є світло:\n' + due.map((x) => '• ' + x.text).join('\n'), Math.max(10, a * 30 - minute), 0);
      for (const x of due) {
        x.reminded = (x.reminded.startsWith(today) ? x.reminded + ',' : today + '|') + a;
        statements.push(env.DB.prepare('UPDATE tasks SET reminded = ? WHERE id = ?').bind(x.reminded, x.id));
      }
    }
  }
  for (const [chat, { texts, until, kind }] of letters) statements.push(env.DB.prepare('INSERT INTO outbox (chat, until, kind, text) VALUES (?, ?, ?, ?)').bind(chat, until, kind, texts.join('\n\n')));
  for (let i = 0; i < statements.length; i += 100) await env.DB.batch(statements.slice(i, i + 100));
}

async function sendOutbox(env, nowMs, limit = SEND_LIMIT) {
  const { results } = await env.DB.prepare('SELECT id, chat, until, kind, text FROM outbox ORDER BY kind, id LIMIT ?').bind(limit).all();
  const rows = []; // прибирання чату коштує ще один запит; нагадування йдуть першими
  let cost = 0;
  for (const row of results) { cost += row.kind > 1 ? 2 : 1; if (cost <= limit) rows.push(row); }
  const statements = [];
  for (let i = 0; i < rows.length; i += 5) {
    await Promise.all(rows.slice(i, i + 5).map(async (row) => {
      const done = env.DB.prepare('DELETE FROM outbox WHERE id = ?').bind(row.id);
      if (row.until < nowMs) { statements.push(done); return; } // застаріле не надсилаємо
      const sent = await send(env, { chat_id: row.chat, text: row.text, reply_markup: row.kind === 3 ? menu(env, await mySettings(env, row.chat), nowMs) : { inline_keyboard: row.kind === 2 ? [RESTART, toSite()] : [toSite()] } }, nowMs).catch(() => ({ ok: false, status: 0 }));
      if (sent.ok) { statements.push(done); if (row.kind > 1) await wipe(env, row.chat, sent.result?.message_id ?? 0, nowMs); }
      else if (sent.status === 403 || sent.status === 400) statements.push(done, ...forget(env, row.chat)); // бота заблоковано
    }));
  }
  if (statements.length) await env.DB.batch(statements);
}
const RESTART = [{ text: 'Перезапустити бота', callback_data: 'r' }];
const NEW_DAY = 'Новий день. Щоб побачити відключення на сьогодні й отримувати нагадування, натисніть «Перезапустити бота». Ваші налаштування збережено.';
const WEEK_OVER = 'Щоб отримувати нагадування далі, відкрийте сайт, виберіть адресу й натисніть «Сповіщати в Telegram».';
const forget = (env, chat) => ['subs', 'outbox'].map((table) => env.DB.prepare('DELETE FROM ' + table + ' WHERE chat = ?').bind(chat));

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

const myQueues = async (env, chat, nowMs) => (await env.DB.prepare('SELECT queue, until FROM subs WHERE chat = ?1 AND (until > ?2 OR EXISTS (SELECT 1 FROM chats WHERE chat = ?1 AND paid > ?2)) ORDER BY queue').bind(chat, nowMs).all()).results;
const mySettings = async (env, chat) => { const row = await env.DB.prepare('SELECT start, stop, ahead, ahead2, active, paid, auto, asking FROM chats WHERE chat = ?').bind(chat).first(); return row ? { ...row, hours: [row.start, row.stop] } : { hours: DEFAULT_HOURS, ahead: DEFAULT_AHEAD, ahead2: 0, auto: 0, active: 0, paid: 0 }; };
const two = (hour) => String(hour).padStart(2, '0') + ':00';
const hoursName = ([a, b]) => (a === 0 && b === 24 ? 'протягом усієї доби' : 'з ' + two(a) + ' до ' + two(b));
const queueKeys = (board, offered, mine) => offered.filter((q) => board[q]).map((q) => [{ text: (mine.includes(q) ? '✓ ' : '') + board[q].button, callback_data: 'q' + q }]);
const BACK = [{ text: '‹ Назад', callback_data: 'h' }];
const DONE = [{ text: 'Готово', callback_data: 'g' }];
// Головне меню: кнопки внизу екрана. Telegram надсилає їхній напис звичайним повідомленням.
const MENU = { today: 'Відключення сьогодні', clear: 'Очистити чат', ahead: 'Час нагадування про відключення', hours: 'Час нагадування про графік', tasks: 'Мої справи перед відключенням', code: 'Активувати за номером або кодом', auto: 'Вимкнути автопоновлення' };
const TO_MENU = '‹ Назад до меню';
const menu = (env, { paid, auto }, nowMs) => ({ resize_keyboard: true, keyboard: [[MENU.today, MENU.clear], [MENU.ahead], [MENU.hours], ...(paid > nowMs ? [[MENU.tasks]] : []), ...(paid > nowMs && auto ? [[MENU.auto]] : []), ...(paid >= ALWAYS || !payReady(env) ? [] : [[MENU.code]])].map((row) => row.map((text) => ({ text }))) });

// Безкоштовно нагадування працюють для однієї черги, в оплачених до п'яти. Повертає false, якщо місця вже немає.
const PAID_QUEUES = 5;
async function addQueue(env, chat, queue, until, board, nowMs) {
  const mine = (await myQueues(env, chat, nowMs)).map((x) => x.queue), { paid } = await mySettings(env, chat);
  if (!mine.includes(queue)) {
    if (paid > nowMs) { if (mine.length >= PAID_QUEUES) return false; } else await env.DB.prepare('DELETE FROM subs WHERE chat = ?').bind(chat).run(); // нова черга замість попередньої
  }
  await follow(env, chat, queue, until, board, nowMs);
  return true;
}
async function follow(env, chat, queue, until, board, nowMs) {
  const { ahead, ahead2, hours } = await mySettings(env, chat);
  const item = board[queue], today = kyivDate(nowMs);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO chats (chat, start, stop, ahead) VALUES (?, ?, ?, ?)').bind(chat, ...DEFAULT_HOURS, DEFAULT_AHEAD),
    env.DB.prepare('UPDATE chats SET active = ? WHERE chat = ?').bind(nextRestart(nowMs, hours), chat),
    // Сьогоднішні години людина щойно побачила, тому вдруге їх не надсилаємо.
    env.DB.prepare('INSERT INTO subs (chat, queue, until, day, view, reminded, reminded2) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (chat, queue) DO UPDATE SET until = max(until, ?3), day = ?4, view = ?5, reminded = ?6, reminded2 = ?7')
      .bind(chat, queue, until, item.slots ? today : '', item.slots ? item.slots.join('') : '', item.slots ? today + '|' + soon(item.slots, kyivMinute(nowMs), ahead) : '', item.slots ? today + '|' + soon(item.slots, kyivMinute(nowMs), ahead2) : ''),
  ]);
}

function timeKeys(from) {
  if (from === undefined) return [[{ text: 'Уся доба', callback_data: 't0-24' }, { text: '07:00–23:00', callback_data: 't7-23' }], [{ text: 'Вибрати свої години', callback_data: 'tf' }], BACK];
  const hours = from === null ? Array.from({ length: 24 }, (_, h) => h) : Array.from({ length: 23 }, (_, i) => (from + i) % 24 + 1);
  const keys = hours.map((h) => ({ text: two(h), callback_data: from === null ? 'tf' + h : 't' + from + '-' + h }));
  return [...Array.from({ length: Math.ceil(keys.length / 4) }, (_, i) => keys.slice(i * 4, i * 4 + 4)), BACK];
}
const aheadKeys = (chosen) => { const key = (m) => ({ text: (chosen.includes(m) ? '✓ ' : '') + 'за ' + AHEAD[m], callback_data: 'a' + m }); return [[15, 30].map(key), [45, 60].map(key), [key(120)]]; };
const askTime = async (env, chat) => ({ text: 'У які години надсилати нагадування?\nЗараз: ' + hoursName((await mySettings(env, chat)).hours) + '.', reply_markup: { inline_keyboard: timeKeys() } });
const askAhead = async (env, chat, nowMs) => {
  const { ahead, ahead2, paid } = await mySettings(env, chat), twice = paid > nowMs;
  return { text: 'За скільки до відключення нагадати?' + (twice ? '\nМожна вибрати один або два варіанти.' : ''), reply_markup: { inline_keyboard: [...aheadKeys(twice ? [ahead, ahead2] : [ahead]), twice ? [{ text: 'Готово', callback_data: 'h' }] : BACK] } };
};
const aheadName = ({ ahead, ahead2, paid }, nowMs) => 'за ' + (paid > nowMs && ahead2 ? AHEAD[Math.max(ahead, ahead2)] + ' і за ' + AHEAD[Math.min(ahead, ahead2)] : AHEAD[ahead]);
const lifeText = ({ hours, paid, auto }, nowMs) => (paid >= ALWAYS ? 'Нагадування працюють автоматично, без оплати.' : paid > nowMs ? 'Автоматичні нагадування оплачено до ' + farDay(paid, nowMs) + (auto ? ', далі поновляться самі.' : '.') : 'Бот працює до завтра, ' + two(restartHour(hours)) + '. Потім його треба перезапустити.');

const CODE_KEY = [{ text: 'Активувати за номером або кодом', callback_data: 'c' }];
// Кнопку, що ділиться номером, Telegram показує лише внизу, на місці клавіатури.
const askCode = (env, chat, nowMs) => send(env, { chat_id: chat, text: 'Натисніть кнопку «Поділитися номером» внизу екрана, під полем для повідомлення.' + (payReady(env) ? '\n\nЯкщо на сайті ви не вказували телефон, надішліть сюди код зі сторінки оплати.' : ''), reply_markup: { keyboard: [[{ text: 'Поділитися номером', request_contact: true }], [{ text: TO_MENU }]], resize_keyboard: true, ...(payReady(env) ? { input_field_placeholder: 'Або введіть код' } : {}) } }, nowMs);

// ---- Справи перед відключенням (для оплаченого місяця) ----
const IDEAS = ['Зарядити павербанк', 'Увімкнути пральну машину', 'Зарядити телефон', 'Набрати води'];
const TASK_AHEAD = { ...AHEAD, 180: '3 години' };
const TASK_MAX = 10, TASK_LENGTH = 80;
async function tasksScreen(env, chat) {
  const mine = (await env.DB.prepare('SELECT id, text, ahead FROM tasks WHERE chat = ? AND ahead > 0 ORDER BY id').bind(chat).all()).results;
  const ideas = mine.length >= TASK_MAX ? [] : IDEAS.map((text, i) => ({ text, i })).filter((x) => !mine.some((y) => y.text === x.text));
  return {
    text: 'Про що нагадати перед відключенням?' + (mine.length ? '\n\nЗараз нагадую:\n' + mine.map((x) => '• ' + x.text + ', за ' + TASK_AHEAD[x.ahead]).join('\n') : '') + (mine.length >= TASK_MAX ? '\n\nЦе найбільше, що можна додати. Щоб додати нову справу, приберіть одну зі старих.' : ''),
    reply_markup: { inline_keyboard: [...ideas.map((x) => [{ text: x.text, callback_data: 'dp' + x.i }]), ...(mine.length >= TASK_MAX ? [] : [[{ text: 'Написати свій варіант', callback_data: 'dn' }]]), ...mine.map((x) => [{ text: '✕ Прибрати: ' + x.text, callback_data: 'dx' + x.id }]), BACK] },
  };
}
// Нова справа чекає з ahead = 0, доки людина не вибере час.
async function draftTask(env, chat, text) {
  await env.DB.prepare('DELETE FROM tasks WHERE chat = ? AND ahead = 0').bind(chat).run();
  const { id } = await env.DB.prepare('INSERT INTO tasks (chat, text) VALUES (?, ?) RETURNING id').bind(chat, text).first();
  const key = (m) => ({ text: 'за ' + TASK_AHEAD[m], callback_data: 'dt' + id + '-' + m });
  return { text: text + '\n\nЗа скільки до відключення нагадати?', reply_markup: { inline_keyboard: [[15, 30].map(key), [45, 60].map(key), [120, 180].map(key)] } };
}
async function taskTap(env, chat, data, edit, nowMs) {
  if (!((await mySettings(env, chat)).paid > nowMs)) return void (await send(env, { chat_id: chat, text: payReady(env) ? 'Справи працюють лише з оплаченими автоматичними нагадуваннями.' : 'Ця функція поки недоступна.', ...(payReady(env) ? { reply_markup: { inline_keyboard: [CODE_KEY] } } : {}) }, nowMs));
  const idea = data.match(/^dp(\d)$/), time = data.match(/^dt(\d+)-(\d+)$/), drop = data.match(/^dx(\d+)$/);
  if (data === 'd') return void (await (edit ? edit(await tasksScreen(env, chat)) : send(env, { chat_id: chat, ...(await tasksScreen(env, chat)) }, nowMs)));
  if (data === 'dn') {
    await env.DB.prepare('UPDATE chats SET asking = ? WHERE chat = ?').bind(nowMs, chat).run();
    return void (await send(env, { chat_id: chat, text: 'Напишіть одним повідомленням, про що нагадати. Наприклад: «Приготувати вечерю».', reply_markup: { force_reply: true, input_field_placeholder: 'Про що нагадати' } }, nowMs));
  }
  if (idea && IDEAS[idea[1]]) return void (await edit(await draftTask(env, chat, IDEAS[idea[1]])));
  if (time && TASK_AHEAD[time[2]]) await env.DB.prepare("UPDATE tasks SET ahead = ?, reminded = '' WHERE id = ? AND chat = ? AND (SELECT count(*) FROM tasks WHERE chat = ? AND ahead > 0) < ?").bind(Number(time[2]), Number(time[1]), chat, chat, TASK_MAX).run();
  else if (drop) await env.DB.prepare('DELETE FROM tasks WHERE id = ? AND chat = ?').bind(Number(drop[1]), chat).run();
  else return;
  await edit(await tasksScreen(env, chat));
}

// Головний екран: відключення на сьогодні й налаштування людини.
async function home(env, chat, board, nowMs) {
  const mine = await myQueues(env, chat, nowMs), settings = await mySettings(env, chat);
  if (mine.length && settings.active <= nowMs && settings.paid <= nowMs) return { text: NEW_DAY, reply_markup: { inline_keyboard: [RESTART, toSite()] } };
  if (!mine.length) return { text: WEEK_OVER, reply_markup: { inline_keyboard: [toSite()] } };
  return {
    text: 'Сьогодні, ' + dayName(kyivDate(nowMs)) + '\n\n' + mine.map((x) => hoursText(board[x.queue] || { name: 'Черга', slots: null })).join('\n\n')
      + '\n\nНагадаю ' + aheadName(settings, nowMs) + ' до відключення, ' + hoursName(settings.hours) + '.\n' + lifeText(settings, nowMs) + '\n\nДопомога: ' + SITE + '/#help',
    reply_markup: menu(env, settings, nowMs),
  };
}
// Вмикає збережені черги ще на день.
async function restart(env, chat, board, nowMs) {
  for (const x of await myQueues(env, chat, nowMs)) if (board[x.queue]) await follow(env, chat, x.queue, x.until, board, nowMs);
  return home(env, chat, board, nowMs);
}

// ---- Оплачений місяць ----
// Оплата проходить на сайті. Замовлення зберігає код і відбиток телефону чи пошти (HMAC), але не самі контакти.
const PRICES = { 1: 35, 3: 96, 6: 174, 12: 312 }; // місяців: грн. Ті самі ціни в public/pay.html і public/tariff.html
const ALWAYS = Date.UTC(2100, 0, 1); // безкоштовні номери з таблиці free
const LETTERS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const payReady = (env) => Boolean(env.DB) && env.PAY_TEST === '1'; // справжню оплату ще не підключено; без неї бот про платне не згадує
async function payKey(env) {
  if (!(await getMeta(env, 'pay_key'))) await env.DB.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('pay_key', ?)").bind([...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('')).run();
  return getMeta(env, 'pay_key');
}
async function print(env, text) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(await payKey(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
}
const printHex = async (env, text) => [...(await print(env, text))].map((x) => x.toString(16).padStart(2, '0')).join('');
const codeOf = async (env, id) => [...(await print(env, 'code:' + id))].slice(0, 10).map((x) => LETTERS[x % LETTERS.length]).join('');
function phoneDigits(value) {
  const digits = String(value).replace(/\D/g, '');
  return /^0\d{9}$/.test(digits) ? '38' + digits : /^\d{11,15}$/.test(digits) ? digits : '';
}
function monthsAfter(ms, months) {
  const from = new Date(ms), to = new Date(ms);
  to.setUTCMonth(to.getUTCMonth() + months);
  if (to.getUTCDate() !== from.getUTCDate()) to.setUTCDate(0); // 31 січня -> 28 лютого
  return to.getTime();
}
async function pay(env, request, url, nowMs) {
  const body = request.method === 'POST' ? JSON.parse((await request.text()).slice(0, 1000)) : {}, action = url.pathname.slice(5);
  const order = (id) => env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(String(id || '')).first();
  if (action === 'new' && request.method === 'POST') {
    const way = body.way, contact = way === 'phone' ? phoneDigits(body.contact) : way === 'email' ? String(body.contact || '').trim().toLowerCase() : '';
    if (!['phone', 'email', 'none'].includes(way) || (way === 'phone' && !contact) || (way === 'email' && !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(contact))) return json({ error: 'contact' }, 400, 0);
    const months = Number(body.months), amount = PRICES[months], id = crypto.randomUUID();
    if (!amount) return json({ error: 'months' }, 400, 0);
    await env.DB.prepare('INSERT INTO orders (id, created, amount, months, auto, contact, code) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, nowMs, amount, months, body.auto === true ? 1 : 0, contact ? await printHex(env, way + ':' + contact) : '', await codeOf(env, id)).run();
    return json({ id, amount, test: true }, 200, 0);
  }
  if (action === 'test' && request.method === 'POST') { // тестова оплата без грошей
    await env.DB.prepare('UPDATE orders SET paid = ? WHERE id = ? AND paid = 0').bind(nowMs, String(body.id || '')).run();
  } else if (action !== 'status') return json({ error: 'not_found' }, 404, 0);
  const row = await order(body.id || url.searchParams.get('id'));
  if (!row) return json({ error: 'not_found' }, 404, 0);
  return json(row.paid ? { paid: true, code: row.code, used: Boolean(row.chat), until: monthsAfter(row.paid, row.months), auto: Boolean(row.auto), test: true } : { paid: false, test: true }, 200, 0);
}
// Вмикає оплачений строк від дати оплати; якщо попередній ще триває, додає новий до нього. Повертає текст для людини.
async function activate(env, chat, row, nowMs) {
  const until = async () => farDay((await mySettings(env, chat)).paid, nowMs);
  if (!row || !row.paid) return 'Оплату за цим кодом не знайдено. Перевірте код на сторінці оплати.';
  if (row.chat === chat) return 'Цей код ви вже активували. Нагадування оплачено до ' + (await until()) + '.';
  const taken = row.chat ? [] : (await env.DB.prepare('UPDATE orders SET chat = ?1 WHERE id = ?2 AND chat IS NULL RETURNING id').bind(chat, row.id).all()).results;
  if (!taken.length) return 'Цей код уже використано в іншому Telegram.';
  const { paid } = await mySettings(env, chat);
  await env.DB.prepare('INSERT INTO chats (chat, start, stop, ahead, paid, auto) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT (chat) DO UPDATE SET paid = ?5, auto = ?6').bind(chat, ...DEFAULT_HOURS, DEFAULT_AHEAD, monthsAfter(paid > nowMs ? Math.max(paid, row.paid) : row.paid, row.months), row.auto ? row.months : 0).run();
  return 'Оплату отримано. Нагадування приходитимуть автоматично до ' + (await until()) + ', перезапускати бота не треба.';
}

// Спершу нове повідомлення, потім прибираємо решту: порожній чат Telegram показує як новий.
async function clearChat(env, chat, nowMs) {
  const sent = await send(env, { chat_id: chat, ...(await home(env, chat, await todayBoard(env, nowMs), nowMs)) }, nowMs);
  if (sent.ok) await wipe(env, chat, sent.result?.message_id ?? 0, nowMs);
}

async function botTap(env, tap, nowMs) {
  const chat = tap.message?.chat?.id, data = String(tap.data || '');
  if (!chat || tap.message.chat.type !== 'private') return;
  const answer = (text) => telegram(env, 'answerCallbackQuery', { callback_query_id: tap.id, ...(text ? { text } : {}) });
  const edit = (body) => telegram(env, 'editMessageText', { chat_id: chat, message_id: tap.message.message_id, ...body });
  if (data[0] === 'q') {
    const queue = data.slice(1), until = tap.message.date * 1000 + WEEK, board = await todayBoard(env, nowMs);
    if (!board[queue]) return void (await answer());
    if (!(until > nowMs)) return void (await answer('Тиждень минув. Відкрийте сайт і натисніть «Сповіщати в Telegram».'));
    const had = (await myQueues(env, chat, nowMs)).some((x) => x.queue === queue);
    if (had) await env.DB.prepare('DELETE FROM subs WHERE chat = ? AND queue = ?').bind(chat, queue).run();
    else if (!(await addQueue(env, chat, queue, until, board, nowMs))) return void (await answer('Можна вибрати до ' + PAID_QUEUES + ' черг. Спершу вимкніть одну з вибраних.'));
    await answer(board[queue].name + (had ? ': нагадування вимкнено' : ': нагадування ввімкнено'));
    const offered = (tap.message.reply_markup?.inline_keyboard || []).flat().map((x) => x.callback_data || '').filter((x) => x[0] === 'q').map((x) => x.slice(1));
    await telegram(env, 'editMessageReplyMarkup', { chat_id: chat, message_id: tap.message.message_id, reply_markup: { inline_keyboard: [...queueKeys(board, offered, (await myQueues(env, chat, nowMs)).map((x) => x.queue)), DONE, toSite()] } });
    return;
  }
  const mute = data === 'g' && !(await myQueues(env, chat, nowMs)).length;
  await answer(data === 'w' ? 'Чат очищено' : mute ? 'Спершу виберіть чергу' : '');
  if (mute) return;
  const close = async () => { const gone = await telegram(env, 'deleteMessage', { chat_id: chat, message_id: tap.message.message_id }); if (!gone.ok) await edit({ text: 'Меню внизу, під полем для повідомлення.' }); };
  const range = data.match(/^t(\d{1,2})-(\d{1,2})$/), from = data.match(/^tf(\d{1,2})?$/);
  const ahead = data.match(/^a(\d+)$/);
  if (data === 'w') await clearChat(env, chat, nowMs);
  else if (data === 'h') await close();
  else if (data === 'g') { await send(env, { chat_id: chat, ...(await home(env, chat, await todayBoard(env, nowMs), nowMs)) }, nowMs); await close(); }
  else if (data === 'A') await edit(await askAhead(env, chat, nowMs));
  else if (data === 'T') await edit(await askTime(env, chat));
  else if (data[0] === 'd') await taskTap(env, chat, data, edit, nowMs);
  else if (data === 'c') await askCode(env, chat, nowMs);
  else if (data === 'r') { await restart(env, chat, await todayBoard(env, nowMs), nowMs); await clearChat(env, chat, nowMs); }
  else if (data === 'a') await send(env, { chat_id: chat, ...(await askAhead(env, chat, nowMs)) }, nowMs);
  else if (ahead && AHEAD[ahead[1]]) {
    const minutes = Number(ahead[1]), now = await mySettings(env, chat), twice = now.paid > nowMs;
    let pair = [minutes, now.ahead2];
    if (twice) { // повторне натискання знімає вибір, але один варіант лишається завжди
      const chosen = [now.ahead, now.ahead2].filter(Boolean);
      pair = chosen.includes(minutes) ? (chosen.length > 1 ? chosen.filter((m) => m !== minutes) : chosen) : chosen.length > 1 ? [chosen[1], minutes] : [...chosen, minutes];
    }
    const [one, second = 0] = pair, board = await todayBoard(env, nowMs), today = kyivDate(nowMs), minute = kyivMinute(nowMs);
    // Про відключення, до якого лишилося менше за новий час, удруге не нагадуємо; про пізніші нагадаємо за новим часом.
    const marks = (await myQueues(env, chat, nowMs)).filter((x) => board[x.queue]?.slots).map((x) => env.DB.prepare('UPDATE subs SET reminded = ?, reminded2 = ? WHERE chat = ? AND queue = ? AND reminded LIKE ?').bind(today + '|' + soon(board[x.queue].slots, minute, one), today + '|' + soon(board[x.queue].slots, minute, second), chat, x.queue, today + '%'));
    await env.DB.batch([env.DB.prepare('INSERT INTO chats (chat, start, stop, ahead, ahead2) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (chat) DO UPDATE SET ahead = ?4, ahead2 = ?5').bind(chat, ...DEFAULT_HOURS, one, second), ...marks]);
    if (twice) await edit(await askAhead(env, chat, nowMs));
    else await edit({ text: 'Нагадаю за ' + AHEAD[minutes] + ' до відключення.', reply_markup: { inline_keyboard: [[{ text: 'Змінити', callback_data: 'A' }]] } });
  } else if (data === 't') await send(env, { chat_id: chat, ...(await askTime(env, chat)) }, nowMs);
  else if (from) {
    const hour = from[1] === undefined ? null : Number(from[1]);
    if (hour === null || hour < 24) await edit({ text: hour === null ? 'З котрої години надсилати нагадування?' : 'З ' + two(hour) + '. До котрої години?', reply_markup: { inline_keyboard: timeKeys(hour) } });
  } else if (range) {
    const [a, b] = [Number(range[1]), Number(range[2])];
    if (a > 23 || b < 1 || b > 24 || a === b) return;
    await env.DB.prepare('INSERT INTO chats (chat, start, stop, ahead) VALUES (?1, ?2, ?3, 30) ON CONFLICT (chat) DO UPDATE SET start = ?2, stop = ?3').bind(chat, a, b).run();
    const { active } = await mySettings(env, chat);
    if (active > nowMs) { // нова година перезапуску того самого дня
      const moved = nextRestart(nowMs, [a, b], kyivDate(active));
      await env.DB.prepare('UPDATE chats SET active = ? WHERE chat = ?').bind(moved > nowMs ? moved : nextRestart(nowMs, [a, b]), chat).run();
    }
    await edit({ text: 'Нагадування надходитимуть ' + hoursName([a, b]) + '.', reply_markup: { inline_keyboard: [[{ text: 'Змінити', callback_data: 'T' }]] } });
  }
}

async function botUpdate(env, update, nowMs = Date.now()) {
  if (update.callback_query) return botTap(env, update.callback_query, nowMs);
  const message = update.message, chat = message?.chat?.id;
  if (!chat || message.chat.type !== 'private') return;
  const say = (text, keys) => send(env, { chat_id: chat, text, ...(keys ? { reply_markup: { inline_keyboard: keys } } : {}) }, nowMs);
  if (message.message_id) await remember(env, chat, message.message_id, nowMs);
  let [command, payload = ''] = String(message.text || '').trim().split(/\s+/);
  const settings = await mySettings(env, chat), words = String(message.text || '').trim();
  const pressed = words === TO_MENU ? 'today' : Object.keys(MENU).find((key) => MENU[key] === words);
  if (pressed) {
    if (settings.asking) await env.DB.prepare('UPDATE chats SET asking = 0 WHERE chat = ?').bind(chat).run();
    await botUpdate(env, { message: { ...message, message_id: 0, text: { today: '/start', clear: '/clear', ahead: '/before', hours: '/time', tasks: '/tasks', code: '/code', auto: '/autooff' }[pressed] } }, nowMs);
    await telegram(env, 'deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {});
    return;
  }
  if (settings.asking > nowMs - 15 * 60000 && message.text) { // людина пише свою справу
    await env.DB.prepare('UPDATE chats SET asking = 0 WHERE chat = ?').bind(chat).run();
    if (!command.startsWith('/') && settings.paid > nowMs) {
      const text = message.text.replace(/\s+/g, ' ').trim();
      if (text.length > TASK_LENGTH) {
        await env.DB.prepare('UPDATE chats SET asking = ? WHERE chat = ?').bind(nowMs, chat).run();
        return void (await say('Задовго. Напишіть коротше, до ' + TASK_LENGTH + ' символів.'));
      }
      return void (await send(env, { chat_id: chat, ...(await draftTask(env, chat, text)) }, nowMs));
    }
  }
  const byCode = command === '/start' ? payload.match(/^p_([2-9A-Z]{10})(?:_(.+))?$/) : String(message.text || '').trim().toUpperCase().replace(/[\s-]/g, '').match(/^([2-9A-Z]{10})$/);
  if (command === '/autooff') {
    await env.DB.prepare('UPDATE chats SET auto = 0 WHERE chat = ?').bind(chat).run();
    const now = { ...settings, auto: 0 };
    return void (await send(env, { chat_id: chat, text: settings.auto && settings.paid > nowMs ? 'Автопоновлення вимкнено. Гроші більше не списуватимуться, а нагадування працюватимуть до ' + farDay(settings.paid, nowMs) + '.' : 'Автопоновлення не ввімкнено.', reply_markup: menu(env, now, nowMs) }, nowMs));
  }
  if (command === '/clear') return void (await clearChat(env, chat, nowMs));
  if (command === '/tasks') return void (await taskTap(env, chat, 'd', null, nowMs));
  if (command === '/code') {
    return void (await askCode(env, chat, nowMs));
  }
  if (message.contact) {
    const mineOnly = message.contact.user_id === message.from?.id, phone = phoneDigits(message.contact.phone_number);
    const mark = mineOnly && phone ? await printHex(env, 'phone:' + phone) : '';
    const free = mark && (await env.DB.prepare('SELECT contact FROM free WHERE contact = ?').bind(mark).first());
    if (free) await env.DB.prepare('INSERT INTO chats (chat, start, stop, ahead, paid) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (chat) DO UPDATE SET paid = ?5').bind(chat, ...DEFAULT_HOURS, DEFAULT_AHEAD, ALWAYS).run();
    const row = mark && !free ? await env.DB.prepare('SELECT * FROM orders WHERE contact = ? AND paid > 0 ORDER BY chat IS NOT NULL, paid LIMIT 1').bind(mark).first() : null;
    const text = !mineOnly ? 'Потрібен ваш власний номер. Натисніть кнопку «Поділитися номером».' : free ? 'Для вашого номера автоматичні нагадування безкоштовні й без терміну.' : row ? await activate(env, chat, row, nowMs) : payReady(env) ? 'Оплати з цим номером не знайдено. Надішліть сюди код зі сторінки оплати.' : 'Цього номера немає у списку.';
    await send(env, { chat_id: chat, text, reply_markup: menu(env, await mySettings(env, chat), nowMs) }, nowMs);
    await telegram(env, 'deleteMessage', { chat_id: chat, message_id: message.message_id }).catch(() => {}); // номер у чаті не лишаємо
    if (!row && !free) return;
    [command, payload] = ['/start', ''];
  } else if (byCode) {
    await send(env, { chat_id: chat, text: await activate(env, chat, await env.DB.prepare('SELECT * FROM orders WHERE code = ?').bind(byCode[1]).first(), nowMs) }, nowMs);
    [command, payload] = ['/start', byCode[2] || ''];
  }
  if (command === '/stop') {
    await env.DB.batch(forget(env, chat));
    return void (await say('Нагадування вимкнено. Щоб увімкнути їх знову, відкрийте сайт.', [toSite()]));
  }
  if (command === '/before') { const { text, reply_markup } = await askAhead(env, chat, nowMs); return void (await say(text, reply_markup.inline_keyboard)); }
  if (command === '/time') { const { text, reply_markup } = await askTime(env, chat); return void (await say(text, reply_markup.inline_keyboard)); }
  if (command === '/start' && payload.startsWith('owner_')) {
    const code = await getMeta(env, 'owner_code');
    if (code && payload === 'owner_' + code) {
      await env.DB.batch([env.DB.prepare("INSERT INTO meta (key, value) VALUES ('owner', ?1) ON CONFLICT (key) DO UPDATE SET value = ?1").bind(String(chat)), env.DB.prepare("DELETE FROM meta WHERE key = 'owner_code'")]);
      return void (await say('Готово. Сюди приходитимуть повідомлення, якщо графіки перестануть оновлюватися.'));
    }
  }
  let board = await todayBoard(env, nowMs);
  const head = 'Сьогодні, ' + dayName(kyivDate(nowMs)) + '\n\n';
  // Посилання із сайту: q3-1, u2107 або кілька черг через «_».
  const codes = command === '/start' ? [...new Set(payload.split('_').map((x) => (x[0] === 'q' ? x.slice(1).replace('-', '.') : x)))] : [];
  // Сайт саме зараз може реєструвати чергу Укрзалізниці, тож трохи чекаємо.
  for (let i = 0; i < 4 && codes.some((q) => /^u\d+$/.test(q) && !board[q]); i += 1) { await pause(env.PAUSE ?? 2000); board = await todayBoard(env, nowMs); }
  const offered = codes.filter((q) => board[q]);
  if (!offered.length && codes.some((q) => /^u\d+$/.test(q))) return void (await say('Не вдалося відкрити графік цієї черги. Поверніться на сайт і натисніть «Сповіщати в Telegram» ще раз.', [toSite()]));
  if (offered.length === 1) {
    if (!(await addQueue(env, chat, offered[0], nowMs + WEEK, board, nowMs))) await say('У вас уже ' + PAID_QUEUES + ' черг, більше додати не можна. Щоб прибрати всі й вибрати знову, надішліть /stop.');
    return void (await send(env, { chat_id: chat, ...(await home(env, chat, board, nowMs)) }, nowMs));
  }
  const mine = await myQueues(env, chat, nowMs);
  if (offered.length) {
    // Черги, які вже ввімкнено, продовжуємо: людина щойно прийшла із сайту.
    for (const x of mine) if (offered.includes(x.queue)) await follow(env, chat, x.queue, nowMs + WEEK, board, nowMs);
    return void (await say(head + offered.map((q) => hoursText(board[q])).join('\n\n') + '\n\nДля якої черги надсилати нагадування? ' + ((await mySettings(env, chat)).paid > nowMs ? 'Можна вибрати до ' + PAID_QUEUES + '.' : 'Можна вибрати одну.'), [...queueKeys(board, offered, mine.map((x) => x.queue)), DONE, toSite()]));
  }
  if (!mine.length) return void (await say('Знайдіть на сайті свою адресу й натисніть «Сповіщати в Telegram». Бот покаже години відключень на сьогодні й нагадає про них.', [...(payReady(env) ? [CODE_KEY] : []), toSite()]));
  await send(env, { chat_id: chat, ...(await restart(env, chat, board, nowMs)) }, nowMs);
}

export default {
  async scheduled(event, env) {
    // Адреси раз на годину, графіки кожні 15 хвилин, нагадування кожні 5, надсилання щохвилини.
    if (event.cron === ADDRESS_CRON) {
      if (botReady(env)) await env.DB.prepare('DELETE FROM orders WHERE paid = 0 AND created < ?').bind(Date.now() - 3 * 86400000).run().catch((e) => console.error('orders', e.message));
      return void (await syncAddresses(env));
    }
    const now = Date.now(), minute = new Date(event.scheduledTime).getUTCMinutes(), fresh = event.cron !== '* * * * *' || minute % 15 === 0;
    if (fresh) await sync(env);
    if (!botReady(env) || !(await ownsBot(env))) return;
    await setupBot(env);
    const used = fresh ? await syncUz(env, now) : 0;
    if (fresh || minute % 5 === 0) await plan(env, now);
    await sendOutbox(env, now, Math.min(SEND_LIMIT, 38 - used));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/tg/hook' && request.method === 'POST' && botReady(env)) {
      if (request.headers.get('x-telegram-bot-api-secret-token') !== (await hookSecret(env))) return json({ error: 'forbidden' }, 403, 0);
      try { await botUpdate(env, await request.json()); } catch (e) { console.error('hook', e.message); }
      return json({ ok: true }, 200, 0);
    }
    if (url.pathname.startsWith('/pay/')) {
      if (!payReady(env)) return json({ error: 'not_ready' }, 503, 0);
      try { return await pay(env, request, url, Date.now()); } catch (e) { console.error('pay', e.message); return json({ error: 'bad_request' }, 400, 0); }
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
        let r;
        for (let round = 1; round <= 6; round += 1) {
          if (round > 1) await pause(700);
          r = await askUz(uz[1] + '?' + q, { cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 300, '300-599': -1 } } }).catch((e) => { if (round === 6) throw e; return null; });
          if (r && r.status < 500) break;
        }
        // Сайт просить запам'ятати чергу перед переходом у бот.
        if (r.ok && uz[1] === 'search' && url.searchParams.has('bot') && env.DB) { await saveUz(env, q.toString(), await r.json(), Date.now()); return json({ ok: true }, 200, 0); }
        return r.ok ? json(await r.text(), 200, 300) : json({ error: 'uz_http_' + r.status }, 502, 0);
      } catch { return json({ error: 'uz_unavailable' }, 502, 0); }
    }
    return json({ error: 'not_found' }, 404);
  },
};

// Іконка бота (bot/avatar.jpg)
const AVATAR = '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';

const TELEGRAM_CHAT_ID = '-1001349211355';
const TELEGRAM_THREAD_ID = 930;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function clean(value, maxLength) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

async function adContact(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!env.SVITLO_TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'telegram_not_configured' }, 503);
  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const name = clean(body.name, 120);
  const contact = clean(body.contact, 160);
  const message = clean(body.message, 1000);
  if (body.topic === 'help' && !message) return json({ ok: false, error: 'message_required' }, 400);
  if (!name || !contact) return json({ ok: false, error: 'name_and_contact_required' }, 400);
  const text = [
    body.topic === 'help' ? '❓ Питання зі svitlo.yh-ua.com' : '📣 Нова заявка на рекламу зі svitlo.yh-ua.com', '',
    `Ім’я: ${name}`, `Контакт: ${contact}`,
    message ? `Повідомлення: ${message}` : '',
    `Час: ${new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }).format(new Date())}`,
  ].filter(Boolean).join('\n');
  const telegram = await fetch(`https://api.telegram.org/bot${env.SVITLO_TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, message_thread_id: TELEGRAM_THREAD_ID, text, disable_web_page_preview: true }),
  });
  if (!telegram.ok) return json({ ok: false, error: 'telegram_send_failed' }, 502);
  const result = await telegram.json();
  return result.ok ? json({ ok: true }) : json({ ok: false, error: 'telegram_send_failed' }, 502);
}

// Файл календаря з нагадуванням про відключення (iPhone, iPad, Mac).
function reminder(url) {
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  const queue = url.searchParams.get('queue') || '';
  const stamp = /^20\d{6}T\d{6}Z$/;
  if (!stamp.test(from) || !stamp.test(to) || to <= from || !/^\d{1,2}(\.\d{1,2})?$/.test(queue)) return json({ ok: false, error: 'bad_request' }, 400);
  const start = Date.parse(from.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
  if (Number.isNaN(start)) return json({ ok: false, error: 'bad_request' }, 400);
  const before = start - Date.now() > 35 * 60 * 1000 ? 30 : 5;
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//svitlo.yh-ua.com//UK', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
    `UID:${from}-${queue}@svitlo.yh-ua.com`, `DTSTAMP:${now}`, `DTSTART:${from}`, `DTEND:${to}`,
    'SUMMARY:Вимкнуть світло', `DESCRIPTION:Черга ${queue}. Графік може змінитися.`, 'URL:https://svitlo.yh-ua.com', 'TRANSP:TRANSPARENT',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Скоро вимкнуть світло', `TRIGGER:-PT${before}M`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ];
  return new Response(lines.join('\r\n'), {
    headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="svitlo.ics"', 'cache-control': 'no-store' },
  });
}

// ---- Сторінки для пошуку: область, черги, міста ----
// Графік на них видно одразу, без введення адреси. Дані ті самі, що й на головній: лише офіційні графіки.
const SYNC_URL = 'https://svitlo-sync.toxicz1993.workers.dev';
const SITE = 'https://svitlo.yh-ua.com';
const QUEUES = [1, 2, 3, 4, 5, 6].flatMap((n) => [n + '.1', n + '.2']);
const REGION = '/khmelnytska-oblast';
const TOWNS = { '/shepetivka': ['Шепетівка', 'Шепетівці'], '/slavuta': ['Славута', 'Славуті'], '/netishyn': ['Нетішин', 'Нетішині'], '/iziaslav': ['Ізяслав', 'Ізяславі'], '/polonne': ['Полонне', 'Полонному'] };
const queuePath = (queue) => '/cherha-' + queue.replace('.', '-');
const esc = (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const kyivDay = (shift) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date(Date.now() + shift * 86400000));
const dayLabel = (date, options = { day: 'numeric', month: 'long' }) => new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', ...options }).format(new Date(date + 'T12:00:00Z'));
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
const lasts = (slots) => [Math.floor(slots / 2) ? Math.floor(slots / 2) + ' год' : '', slots % 2 ? '30 хв' : ''].filter(Boolean).join(' ');
// null = оператор графіка ще не опублікував
function hours(data, date, queue) {
  const slots = data.schedules?.[date + '|' + queue]?.slots;
  return Array.isArray(slots) && slots.length === 48 ? rangesOf(slots) : null;
}
const hoursText = (ranges) => (!ranges ? 'Ще немає' : ranges.length ? ranges.map(([a, b]) => clock(a) + '–' + clock(b)).join(', ') : 'Відключень немає');
// Довідник адрес великий, тому тримаємо його розібраним 10 хвилин.
let book = null;
async function addressBook(env) {
  if (!book || Date.now() - book.at > 600000) {
    const places = (await load(env, 'addresses.json')).places || {};
    for (const path of STREET_TOWNS) places[TOWNS[path][0]] = Object.fromEntries(Object.entries(places[TOWNS[path][0]] || {}).map(([street, groups]) => [streetName(street), groups]));
    book = { at: Date.now(), places };
  }
  return book.places;
}
// Окремі сторінки вулиць: поки лише для Шепетівки.
const STREET_TOWNS = ['/shepetivka'];
const LATIN = { а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y', і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ь: '', ю: 'iu', я: 'ia' };
const slug = (street) => [...street.toLowerCase().replace(/^вул\.\s*/, '').replace(/[’'ʼ]/g, '')].map((c) => LATIN[c] ?? c).join('').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const streetOrder = (a, b) => a.replace(/^\S+\.\s*/, '').localeCompare(b.replace(/^\S+\.\s*/, ''), 'uk');
// У довіднику оператора трапляються злиті або скорочені назви; на сторінках пишемо їх так, як кажуть люди.
const KNOWN = { 'вул. Мирного П.': 'вул. Панаса Мирного', 'шосеНовоград-Волинське шосе': 'Новоград-Волинське шосе' };
const streetName = (street) => KNOWN[street] || street.replace(/^пр\.\s*/, 'просп. ').replace(/^шосе(?=\S)/, 'шосе ').replace(/["'ʼ]/g, '’');
const queuesOf = (groups) => [...new Set(Object.keys(groups).flatMap((k) => k.split('+')))].sort();
async function load(env, file) {
  try {
    const r = await fetch(SYNC_URL + '/' + file, { signal: AbortSignal.timeout(6000) });
    if (r.ok) return await r.json();
  } catch {}
  if (file !== 'addresses.json') return {};
  return (await env.ASSETS.fetch(SITE + '/data/addresses.json')).json();
}
function checkedText(data) {
  const at = new Date(data.checked_at || NaN);
  return Number.isNaN(at.valueOf()) ? '' : 'Остання перевірка: ' + new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(at) + '.';
}
function queueTable(data, queues) {
  const days = [kyivDay(0), kyivDay(1)];
  return '<table class="queues"><thead><tr><th scope="col">Черга</th><th scope="col">Сьогодні, ' + dayLabel(days[0]) + '</th><th scope="col">Завтра, ' + dayLabel(days[1]) + '</th></tr></thead><tbody>'
    + queues.map((q) => '<tr><th scope="row"><a href="' + queuePath(q) + '">' + q + '</a></th>' + days.map((date) => '<td>' + hoursText(hours(data, date, q)) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
}
function dayBlock(data, queue, shift) {
  const date = kyivDay(shift), name = shift ? 'завтра' : 'сьогодні', slots = data.schedules?.[date + '|' + queue]?.slots, ranges = hours(data, date, queue);
  const title = '<h2>Графік на ' + name + ', ' + dayLabel(date, { weekday: 'long', day: 'numeric', month: 'long' }) + '</h2>';
  if (!ranges) return title + '<p>Графіка на ' + name + ' ще немає: Хмельницькобленерго його не опублікувало.</p>';
  const paint = (off, key) => '--' + key + ':var(--' + (off ? 'off' : 'on') + ');--t' + key + ':var(--' + (off ? 'off' : 'on') + '-ink)', two = (n) => String(n).padStart(2, '0');
  const cell = (h) => '<li class="hour-cell" style="' + paint(slots[h * 2], 'a') + ';' + paint(slots[h * 2 + 1], 'b') + '"><span class="hour-label" aria-hidden="true"><span>' + two(h) + '</span><span>' + two(h + 1) + '</span></span></li>';
  return title + (ranges.length ? '<ul class="times">' + ranges.map(([a, b]) => '<li><b>' + clock(a) + '–' + clock(b) + '</b> без світла ' + lasts(b - a) + '</li>').join('') + '</ul>' : '<p>За графіком відключень немає.</p>')
    + '<div class="day" aria-hidden="true"><div class="day-parts">' + ['Ніч', 'Ранок', 'День', 'Вечір'].map((part, i) => '<div class="part"><h4>' + part + '</h4><ol>' + [0, 1, 2, 3, 4, 5].map((h) => cell(i * 6 + h)).join('') + '</ol></div>').join('') + '</div></div>';
}
const ADDRESS = '<p class="call">Зникло світло поза графіком? Телефонуйте в обленерго, цілодобово:<span><a href="tel:+380670105062">067 010 50 62</a><a href="tel:+380500105062">050 010 50 62</a></span></p><p class="call">Якщо будинок живиться від Укрзалізниці:<span><a href="tel:0800500058">0 800 500 058</a></span></p><p class="go"><a class="primary-button as-link" href="/">Знайти графік за адресою</a></p>';
const TOWN_LINKS = Object.entries(TOWNS).map(([path, [name]]) => '<a href="' + path + '">' + name + '</a>').join('');
const QUEUE_LINKS = QUEUES.map((q) => '<a href="' + queuePath(q) + '">Черга ' + q + '</a>').join('');
function page(request, path, title, description, body, status = 200) {
  // Шлях до сторінки для Google: головна, область або місто, сама сторінка.
  const town = path.match(/^(\/[a-z]+)\/./)?.[1], name = (body.match(/<h1>(.*?)<\/h1>/) || [])[1] || title;
  const trail = [['Світло у вашому домі', '/'], ...(path === REGION ? [] : [['Хмельницька область', REGION]]), ...(town ? [[TOWNS[town][0], town]] : []), [name, path]];
  const crumbs = JSON.stringify({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: trail.map(([label, to], i) => ({ '@type': 'ListItem', position: i + 1, name: label.replace(/&quot;/g, '"').replace(/&amp;/g, '&'), item: SITE + to })) }).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="uk" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <link rel="canonical" href="${SITE}${path}">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="icon" href="/icon-192.png" type="image/png" sizes="192x192">
  <link rel="apple-touch-icon" href="/icon-192.png">
  <meta name="theme-color" content="#1c2f74">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Світло у вашому домі">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${SITE}${path}">
  <meta property="og:locale" content="uk_UA">
  <meta property="og:image" content="${SITE}/og.png?v=2">
  <script type="application/ld+json">${crumbs}</script>
  <script>try { document.documentElement.dataset.theme = localStorage.getItem('svitlo-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); } catch {}</script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Fira+Sans:wght@400;500;700&family=Fira+Sans+Condensed:wght@500;600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/styles.css?v=d29">
</head>
<body>
  <main class="shell">
    <header class="topbar"><a class="brand" href="/">Світло <span>у вашому домі</span></a></header>
    <article class="info">
${body}
      <nav class="more" aria-label="Інші графіки"><h2>Інші графіки</h2><p><a href="${REGION}">Усі черги області</a>${TOWN_LINKS}</p><p>${QUEUE_LINKS}</p></nav>
    </article>
    <footer><span>Інформаційний сервіс. Не є оператором електромережі.</span><a href="/#help">Допомога</a></footer>
  </main>
</body>
</html>`;
  const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': status === 200 ? 'public, max-age=120' : 'no-store' };
  if (new URL(request.url).hostname !== new URL(SITE).hostname) headers['x-robots-tag'] = 'noindex';
  return new Response(html, { status, headers });
}
// Вулиця: години її черг і будинки кожної черги.
function streetPage(request, path, townPath, key, data, places, today) {
  const [name] = TOWNS[townPath] || [], found = STREET_TOWNS.includes(townPath) ? Object.entries(places[name] || {}).filter(([street]) => slug(street) === key) : [];
  if (!found.length) return null;
  const street = found[0][0], groups = {};
  for (const [, part] of found) for (const [k, houses] of Object.entries(part)) groups[k] = [...new Set([...(groups[k] || []), ...houses])]; // «400 річчя» і «400-річчя» це одна вулиця
  const queues = queuesOf(groups), full = name + ', ' + street, days = kyivDay(0);
  const now = queues.map((q) => q + ': ' + hoursText(hours(data, days, q)).toLowerCase()).join('; ');
  const sorted = (houses) => [...houses].sort((a, b) => a.localeCompare(b, 'uk', { numeric: true }));
  return page(request, path, 'Відключення світла ' + full + ': графік ГПВ на сьогодні', full + ', черга ' + queues.join(', ') + '. Без світла ' + today + ': ' + now + '. Графік погодинних відключень (ГПВ) за номером будинку.',
    '<p class="small"><a href="' + townPath + '">' + name + ', усі вулиці</a></p><h1>Відключення світла: ' + esc(full) + '</h1><p class="lead">' + (queues.length > 1 ? 'На цій вулиці кілька черг: ' + queues.join(', ') + '. Знайдіть нижче свій будинок.' : 'Уся вулиця належить до черги ' + queues[0] + '.') + '</p>'
    + '<h2>Години без світла</h2>' + queueTable(data, queues) + '<p class="small">' + checkedText(data) + '</p><h2>Будинки та черги</h2>'
    + Object.keys(groups).sort().map((k) => '<p class="houses"><b>' + (k.includes('+') ? 'Черги ' + k.split('+').join(' і ') : 'Черга ' + k) + '</b> ' + sorted(groups[k]).map(esc).join(', ') + '</p>').join('')
    + '<p class="small">Немає вашого будинку? Можливо, він живиться від Укрзалізниці, у неї інший графік. Перевірте його в пошуку за адресою.</p>' + ADDRESS);
}
async function sitemap(env) {
  const places = await addressBook(env);
  const paths = ['/', REGION, ...Object.keys(TOWNS), ...QUEUES.map(queuePath), ...STREET_TOWNS.flatMap((town) => [...new Set(Object.keys(places[TOWNS[town][0]] || {}).map(slug))].filter(Boolean).sort().map((key) => town + '/' + key))];
  return new Response('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + paths.map((path) => '  <url><loc>' + SITE + path + '</loc></url>\n').join('') + '</urlset>\n', { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
}
async function searchPage(request, env, path) {
  const today = dayLabel(kyivDay(0)), data = await load(env, 'schedules.json');
  // Не плутаємо «не завантажилось» із «оператор не опублікував».
  if (!data.checked_at) return page(request, path, 'Графік відключень світла | Світло у вашому домі', 'Графік відключень світла Хмельницькобленерго.', '<h1>Графік не завантажився</h1><p class="lead">Оновіть сторінку за хвилину.</p>' + ADDRESS, 503);
  if (path === REGION) {
    return page(request, path, 'Відключення світла Хмельницькобленерго: графік ГПВ на сьогодні й завтра, усі черги', 'Графік погодинних відключень (ГПВ) у Хмельницькій області для черг 1.1–6.2 на сьогодні, ' + today + ', і на завтра. Години без світла для кожної черги й адреси.',
      '<h1>Графік відключень світла, Хмельницька область</h1><p class="lead">Графік погодинних відключень (ГПВ) Хмельницькобленерго для всіх 12 черг.</p><h2>Години без світла</h2>' + queueTable(data, QUEUES) + '<p class="small">' + checkedText(data) + '</p>' + ADDRESS);
  }
  const queue = path.match(/^\/cherha-([1-6])-([12])$/);
  if (queue) {
    const q = queue[1] + '.' + queue[2], all = await addressBook(env);
    const now = hours(data, kyivDay(0), q);
    const places = Object.entries(all).filter(([, streets]) => Object.values(streets).some((s) => Object.keys(s).some((k) => k.split('+').includes(q)))).map(([name]) => name).sort((a, b) => a.localeCompare(b, 'uk'));
    const towns = Object.values(TOWNS).map(([town]) => town).filter((town) => places.includes(town));
    const links = Object.fromEntries(Object.entries(TOWNS).map(([p, [name]]) => [name, p]));
    return page(request, path, 'Черга ' + q + ': відключення світла сьогодні, графік ГПВ Хмельницькобленерго', 'Черга ' + q + ', ' + today + ': ' + (!now ? 'графік ще не опубліковано' : now.length ? 'без світла ' + hoursText(now) : 'відключень немає') + '. Графік погодинних відключень (ГПВ)' + (towns.length ? ': ' + towns.join(', ') + '.' : '.'),
      '<h1>Черга ' + q + ': графік відключень світла</h1><p class="lead">Графік погодинних відключень (ГПВ) Хмельницькобленерго.</p>' + dayBlock(data, q, 0) + dayBlock(data, q, 1) + '<p class="small">' + checkedText(data) + '</p>'
      + '<p class="notify"><a class="remind" id="bot" href="https://t.me/svitlo_yh_bot?start=q' + queue[1] + '-' + queue[2] + '">Сповіщати в Telegram</a><span>Бот нагадає про відключення черги ' + q + '.</span></p>'
      + "<script>if (matchMedia('(hover: hover) and (pointer: fine)').matches) document.getElementById('bot').href = 'tg://resolve?domain=svitlo_yh_bot&start=q" + queue[1] + '-' + queue[2] + "';</script>"
      + (places.length ? '<h2>Де є черга ' + q + '</h2><p>Шепетівський РЕМ: ' + places.map((name) => (links[name] ? '<a href="' + links[name] + '">' + esc(name) + '</a>' : esc(name))).join(', ') + '.</p>' : '') + ADDRESS);
  }
  const [, townPath, streetSlug] = path.match(/^(\/[a-z]+)\/([a-z0-9-]+)$/) || [];
  if (streetSlug) return streetPage(request, path, townPath, streetSlug, data, await addressBook(env), today);
  const [name, where] = TOWNS[path], places = await addressBook(env);
  const streets = Object.entries(places[name] || {}).map(([street, groups]) => [street, queuesOf(groups)]).sort((a, b) => streetOrder(a[0], b[0]));
  const queues = QUEUES.filter((q) => streets.some(([, list]) => list.includes(q)));
  const own = STREET_TOWNS.includes(path);
  return page(request, path, 'Відключення світла ' + name + ': графік ГПВ на сьогодні й завтра за чергами та вулицями', 'Коли вимкнуть світло у ' + where + ' сьогодні, ' + today + ', і завтра: години без світла для кожної черги та вулиці. Графік погодинних відключень (ГПВ).',
    '<h1>Графік відключень світла, ' + name + '</h1><p class="lead">Графік погодинних відключень (ГПВ) Хмельницькобленерго: черги та вулиці, які до них належать.</p><h2>Години без світла</h2>' + queueTable(data, queues.length ? queues : QUEUES) + '<p class="small">' + checkedText(data) + ' Деякі адреси живляться від Укрзалізниці, у них інший графік: його видно в пошуку за адресою.</p>' + ADDRESS
    + (streets.length ? '<h2>Вулиці та черги</h2><p class="small">Якщо біля вулиці кілька черг, вони різні для різних будинків.</p><ul class="streets">' + streets.map(([street, list]) => '<li>' + (own ? '<a class="street" href="' + path + '/' + slug(street) + '">' + esc(street) + '</a> ' : '<span>' + esc(street) + '</span> ') + list.map((q) => '<a href="' + queuePath(q) + '">' + q + '</a>').join(', ') + '</li>').join('') + '</ul>' : ''));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ad-contact') return adContact(request, env);
    if (url.pathname === '/api/reminder.ics') return reminder(url);
    const street = url.pathname.match(/^(\/[a-z]+)\/[a-z0-9-]+$/);
    if (url.pathname === '/sitemap.xml' || url.pathname === REGION || TOWNS[url.pathname] || (street && STREET_TOWNS.includes(street[1])) || /^\/cherha-[1-6]-[12]$/.test(url.pathname)) {
      // Готову сторінку тримаємо дві хвилини, щоб не збирати її для кожного відвідувача.
      const key = new Request(url.origin + url.pathname), cache = globalThis.caches?.default;
      const saved = await cache?.match(key);
      if (saved) return saved;
      const ready = url.pathname === '/sitemap.xml' ? await sitemap(env) : await searchPage(request, env, url.pathname);
      if (!ready) return env.ASSETS.fetch(request); // такої вулиці немає: звичайна сторінка 404
      if (cache && ready.ok) ctx?.waitUntil(cache.put(key, ready.clone()));
      return ready;
    }
    return env.ASSETS.fetch(request);
  },
};

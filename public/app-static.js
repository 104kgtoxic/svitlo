const $ = (id) => document.getElementById(id);
const DATA_URL = 'data/addresses.json';
const UZ_API = 'https://energy.uz.gov.ua/api/outages';
const UZ_REGION_ID = 12;
const SYNC_URL = 'https://svitlo-sync.toxicz1993.workers.dev';
// Платний тариф показуємо лише на тестовому сайті, доки не підключено банк.
const PAID_OPEN = location.hostname !== 'svitlo.yh-ua.com';
const region = $('region');
const settlement = $('settlement');
const street = $('street');
const house = $('house');
const result = $('result');
let snapshot = null;
let selectedSettlement = null;
let selectedStreet = null;
let selectedStreetLabel = '';
let selectedStreetMeta = null;
let liveStreets = [];
let liveHouses = [];
let uzStreetCatalog = [];
let selectedAddress = null;

const regions = [{ value: 'khmelnytskyi', label: 'Хмельницька область' }];

const themeToggle = $('theme-toggle');
const themeStore = { get() { try { return localStorage.getItem('svitlo-theme'); } catch { return null; } }, set(value) { try { localStorage.setItem('svitlo-theme', value); } catch {} } };
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  if (!themeToggle) return;
  const label = theme === 'dark' ? 'Світла тема' : 'Темна тема';
  themeToggle.setAttribute('aria-label', label);
  themeToggle.querySelector('span').textContent = label;
}
setTheme(themeStore.get() || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
themeToggle?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(next);
  themeStore.set(next);
});

function esc(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

async function loadSnapshot() {
  snapshot = expandPlaces(await loadPlaces());
  await loadSchedules();
}

// Адреси й черги: свіжий список із Cloudflare, а якщо він недоступний, копія на сайті.
async function loadPlaces() {
  for (const url of [SYNC_URL + '/addresses.json', DATA_URL]) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('addresses HTTP ' + response.status);
      const data = await response.json();
      if (data.places && Object.keys(data.places).length) return data.places;
    } catch (error) {
      console.warn('Address list unavailable', url, error);
    }
  }
  throw new Error('no address list');
}

function expandPlaces(places) {
  const order = new Intl.Collator('uk', { numeric: true }).compare;
  const operators = {};
  const operator = (queue) => operators[queue] ||= { operator: 'АТ «Хмельницькобленерго»', supplier_name: 'АТ «Хмельницькобленерго»', supplier_slug: 'khmelnytska_oblast_oblenergo', queue, source: 'hoe_official_xlsx' };
  const data = { settlements: [], streets: [], houses: {}, assignments: {}, schedules: {} };
  Object.keys(places).sort(order).forEach((city, cityIndex) => {
    const cityId = 'c' + cityIndex;
    data.settlements.push({ value: cityId, label: city });
    Object.keys(places[city]).sort(order).forEach((label, streetIndex) => {
      const id = cityId + '-' + streetIndex;
      const houses = [];
      data.streets.push({ value: id, label, settlement: cityId });
      for (const [queues, list] of Object.entries(places[city][label])) {
        const items = queues.split('+').map(operator);
        for (const item of list) { houses.push(item); data.assignments[id + '|' + item] = items; }
      }
      data.houses[id] = houses.sort(order);
    });
  });
  return data;
}

// Свіжі графіки обленерго: невеликий файл, який Cloudflare оновлює за розкладом.
async function loadSchedules() {
  try {
    const response = await fetch(SYNC_URL + '/schedules.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('schedules HTTP ' + response.status);
    const live = await response.json();
    if (!live.checked_at) return;
    snapshot.schedules = live.schedules;
    snapshot.fetched_at = live.checked_at;
  } catch (error) {
    console.warn('Live schedules unavailable', error);
  }
}

function kyivDateParts(offsetDays = 0) {
  const date = new Date(Date.now() + offsetDays * 86400000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function kyivClock() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date());
  return Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
}

async function uzGet(path, params) {
  const query = new URLSearchParams(params);
  let lastError;
  for (const base of [UZ_API, SYNC_URL + '/uz']) {
    try {
      const response = await fetch(base + '/' + path + '?' + query.toString(), { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('UZ API HTTP ' + response.status);
      return await response.json();
    } catch (error) { lastError = error; }
  }
  throw lastError;
}

function uzCityName(label) {
  const clean = String(label || '').replace(/^(м\.|с\.|смт|с-ще)\s*/i, '').trim();
  return `м. ${clean}`;
}

function normalizedStreetLabel(label) {
  return String(label || '').replace(/^(вул\.|вулиця)\s*/i, '').trim().toLocaleLowerCase('uk');
}

function compareHouseLabels(left, right) {
  const split = (value) => String(value || '').toLocaleUpperCase('uk').replace(/\s+/g, '').split('/').map((part) => {
    const match = part.match(/^(\d+)(.*)$/);
    return { number: match ? Number(match[1]) : Number.POSITIVE_INFINITY, suffix: match ? match[2] : part };
  });
  const a = split(left);
  const b = split(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const aa = a[index] || { number: -1, suffix: '' };
    const bb = b[index] || { number: -1, suffix: '' };
    if (aa.number !== bb.number) return aa.number - bb.number;
    const suffixOrder = aa.suffix.localeCompare(bb.suffix, 'uk', { numeric: true, sensitivity: 'base' });
    if (suffixOrder) return suffixOrder;
  }
  return String(left).localeCompare(String(right), 'uk', { numeric: true, sensitivity: 'base' });
}

async function loadUzStreetsForSettlement(item) {
  try {
    const city = uzCityName(item.label);
    const names = await uzGet('streets', { region_id: UZ_REGION_ID, city });
    if (!Array.isArray(names)) return [];
    return names.map((label) => ({
      value: `uz:${city}:${label}`,
      label,
      uz: true,
      uzCity: city,
      uzStreet: label,
    }));
  } catch (error) {
    console.warn('UZ streets unavailable', error);
    return [];
  }
}

async function loadUzHouses(streetMeta) {
  if (!streetMeta?.uzCity || !streetMeta?.uzStreet) return [];
  try {
    const houses = await uzGet('houses', {
      region_id: UZ_REGION_ID,
      city: streetMeta.uzCity,
      street: streetMeta.uzStreet,
    });
    return Array.isArray(houses) ? houses.map((value) => ({ value, label: value, uz: true })) : [];
  } catch (error) {
    console.warn('UZ houses unavailable', error);
    return [];
  }
}

function uzScheduleFor(queue, offset) {
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const intervals = queue?.schedule?.[dayNames[new Date(kyivDateParts(offset) + 'T12:00:00Z').getUTCDay()]] || [];
  const slots = Array.from({ length: 48 }, () => 0);
  intervals.forEach((interval) => {
    const match = String(interval).match(/(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})/);
    if (!match) return;
    const start = Math.floor(Number(match[1]) * 2 + Number(match[2]) / 30);
    let end = Math.ceil(Number(match[3]) * 2 + Number(match[4]) / 30);
    if (end <= start) end = 48; // 20:30–00:00
    for (let slot = start; slot < Math.min(end, 48); slot += 1) slots[slot] = 1;
  });
  return { slots, today: Array.from({ length: 24 }, (_, hour) => (slots[hour * 2] || slots[hour * 2 + 1] ? 1 : 0)), today_possible: [], intervals: intervals.map((value) => ({ label: value })), source: 'energy.uz.gov.ua' };
}

async function findUzAssignments(streetMeta, houseValue) {
  if (!streetMeta?.uzCity || !streetMeta?.uzStreet || !houseValue) return [];
  try {
    const data = await uzGet('search', {
      region_id: UZ_REGION_ID,
      city: streetMeta.uzCity,
      street: streetMeta.uzStreet,
      house: houseValue,
    });
    if (!Array.isArray(data?.queues)) return [];
    return data.queues.map((queue) => ({
      operator: 'АТ «Укрзалізниця»',
      supplier_name: 'АТ «Укрзалізниця»',
      supplier_slug: 'ukrzaliznytsia',
      queue: queue.number,
      uzId: queue.id,
      uzPlace: { region_id: UZ_REGION_ID, city: streetMeta.uzCity, street: streetMeta.uzStreet, house: houseValue },
      source: 'energy.uz.gov.ua',
      uzSchedule: [uzScheduleFor(queue, 0), uzScheduleFor(queue, 1)],
    }));
  } catch (error) {
    console.warn('UZ address lookup unavailable', error);
    return [];
  }
}

function setupCombobox(input, menu, getItems, onSelect, allowFreeValue = false) {
  let requestId = 0;
  const render = async () => {
    const current = ++requestId;
    const query = input.value.trim().toLocaleLowerCase('uk');
    const source = await getItems(query);
    if (current !== requestId) return;
    const items = source.filter((item) => item.label.toLocaleLowerCase('uk').includes(query));
    menu.replaceChildren();
    if (!items.length) {
      if (allowFreeValue && input.value.trim()) {
        const button = document.createElement('button');
        button.className = 'suggestion manual-suggestion';
        button.type = 'button';
        button.textContent = `Показати номер «${input.value.trim()}»`;
        button.addEventListener('click', () => {
          const value = input.value.trim();
          menu.classList.remove('open');
          input.setAttribute('aria-expanded', 'false');
          Promise.resolve(onSelect({ value, label: value, manual: true }));
        });
        menu.append(button);
      } else {
        const empty = document.createElement('div');
        empty.className = 'empty-suggestion';
        empty.textContent = 'Нічого не знайдено';
        menu.append(empty);
      }
    } else {
      items.forEach((item) => {
        const button = document.createElement('button');
        button.className = 'suggestion';
        button.type = 'button';
        button.textContent = item.label;
        button.addEventListener('click', () => {
          input.value = item.label;
          menu.classList.remove('open');
          input.setAttribute('aria-expanded', 'false');
          Promise.resolve(onSelect(item));
        });
        menu.append(button);
      });
    }
    menu.classList.add('open');
    input.setAttribute('aria-expanded', 'true');
  };
  input.addEventListener('focus', render);
  input.addEventListener('input', render);
  input.addEventListener('keydown', (event) => { if (event.key === 'Escape') menu.classList.remove('open'); });
  document.addEventListener('click', (event) => { if (!input.parentElement.contains(event.target)) menu.classList.remove('open'); });
}

function resetInput(input, menu, placeholder, disabled) {
  input.value = '';
  input.placeholder = placeholder;
  input.disabled = disabled;
  menu.replaceChildren();
  menu.classList.remove('open');
}

function streetItems(query) {
  const source = liveStreets.length ? liveStreets : (snapshot?.streets || []);
  return source.filter((item) => !query || item.label.toLocaleLowerCase('uk').includes(query));
}

function houseItems(query) {
  const values = liveHouses.length ? liveHouses : (snapshot?.houses?.[selectedStreet] || []).map((value) => ({ value, label: value }));
  const normalizedQuery = query.toLocaleLowerCase('uk');
  return values
    .filter((item) => !normalizedQuery || item.label.toLocaleLowerCase('uk').includes(normalizedQuery))
    .sort((left, right) => {
      if (!normalizedQuery) return compareHouseLabels(left.label, right.label);
      const leftLabel = left.label.toLocaleLowerCase('uk');
      const rightLabel = right.label.toLocaleLowerCase('uk');
      const leftRank = leftLabel === normalizedQuery ? 0 : (leftLabel.startsWith(normalizedQuery) ? 1 : 2);
      const rightRank = rightLabel === normalizedQuery ? 0 : (rightLabel.startsWith(normalizedQuery) ? 1 : 2);
      return leftRank - rightRank || compareHouseLabels(left.label, right.label);
    });
}

// day: 0 = сьогодні, 1 = завтра
function scheduleFor(item, day) {
  return item.uzSchedule ? item.uzSchedule[day] : snapshot?.schedules?.[`${kyivDateParts(day)}|${item.queue}`] || null;
}

// 48 проміжків по 30 хвилин: 1 = світла немає
function scheduleSlots(schedule) {
  if (Array.isArray(schedule?.slots) && schedule.slots.length === 48) return schedule.slots.map((value) => (value ? 1 : 0));
  const hours = Array.isArray(schedule?.today) ? schedule.today : [];
  return Array.from({ length: 48 }, (_, slot) => ([1, 2, 3].includes(hours[Math.floor(slot / 2)]) ? 1 : 0));
}

function slotLabel(slot) {
  return String(Math.floor(slot / 2)).padStart(2, '0') + (slot % 2 ? ':30' : ':00');
}

function durationLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours ? hours + ' год' : '', rest ? rest + ' хв' : ''].filter(Boolean).join(' ') || '0 хв';
}

function minuteOfDay() {
  const clock = kyivClock();
  return Number(clock.hour) * 60 + Number(clock.minute);
}

function hourCell(hour, slots, possible, currentHour) {
  const first = slots[hour * 2] === 1;
  const second = slots[hour * 2 + 1] === 1;
  const maybe = !first && !second && [1, 2, 3].includes(possible[hour]);
  const middle = slotLabel(hour * 2 + 1);
  const status = first && second ? 'світла немає'
    : (first ? 'світла немає до ' + middle
      : (second ? 'світла немає з ' + middle : (maybe ? 'можливе відключення' : 'світло є')));
  const paint = (off, name) => '--' + name + ':var(--' + (off ? 'off' : 'on') + ');--t' + name + ':var(--' + (off ? 'off' : 'on') + '-ink)';
  const two = (value) => String(value).padStart(2, '0');
  const isNow = hour === currentHour;
  return '<li class="hour-cell' + (maybe ? ' possible' : '') + (isNow ? ' now' : '') + '" style="' + paint(first, 'a') + ';' + paint(second, 'b') + '" aria-label="'
    + two(hour) + ':00–' + two(hour + 1) + ':00, ' + status + (isNow ? ', зараз' : '') + '"><span class="hour-label" aria-hidden="true">' + '<span>' + two(hour) + '</span><span>' + two(hour + 1) + '</span></span></li>';
}

function outageRanges(slots) {
  const ranges = [];
  let start = null;
  slots.concat([0]).forEach((value, slot) => {
    if (value && start === null) start = slot;
    if (!value && start !== null) { ranges.push([start, slot]); start = null; }
  });
  return ranges;
}

// Час за Києвом у форматі календаря (UTC), з урахуванням літнього часу.
function calendarStamp(minutes) {
  const [year, month, day] = kyivDateParts().split('-').map(Number);
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Kyiv', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(new Date(guess)).map((part) => [part.type, Number(part.value)]));
  const offset = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - guess;
  return new Date(guess - offset).toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function reminderLink(start, end, queue, day) {
  if (!day && start * 30 <= minuteOfDay()) return '';
  const from = calendarStamp(day * 1440 + start * 30);
  const to = calendarStamp(day * 1440 + end * 30);
  const apple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  // На iPhone лише Safari одразу пропонує додати подію. Chrome, Viber та інші зберігають файл, тому просимо їх відкрити його в Safari.
  const agent = navigator.userAgent;
  const notSafari = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|YaBrowser|DuckDuckGo/.test(agent) || (/iPhone|iPad|iPod/.test(agent) && !/Version\/[\d.]+.*Safari\//.test(agent) && !navigator.standalone);
  const href = apple
    ? (notSafari ? 'x-safari-' + location.origin : '') + '/api/reminder.ics?' + new URLSearchParams({ from, to, queue })
    : 'https://calendar.google.com/calendar/render?' + new URLSearchParams({ action: 'TEMPLATE', text: 'Вимкнуть світло', dates: from + '/' + to, details: 'Черга ' + queue + '. Графік може змінитися: https://svitlo.yh-ua.com' });
  return '<a class="remind" href="' + esc(href) + '"' + (apple ? '' : ' target="_blank" rel="noopener"') + ' aria-label="Додати в календар відключення о ' + slotLabel(start) + '"><span class="wide">Додати в календар</span><span class="narrow">У календар</span></a>';
}

function renderStatus(slots) {
  const now = minuteOfDay();
  const current = Math.floor(now / 30);
  const off = slots[current] === 1;
  let next = current + 1;
  while (next < 48 && (slots[next] === 1) === off) next += 1;
  const line = next < 48
    ? (off ? 'Світла немає до ' : 'Світло є до ') + slotLabel(next)
    : (off ? 'Світла немає до кінця дня' : (slots.includes(1) ? 'Сьогодні більше не вимикатимуть' : 'Сьогодні не вимикатимуть'));
  const left = next < 48 ? (off ? 'Увімкнуть через ' : 'Вимкнуть через ') + durationLabel(next * 30 - now) : '';
  return '<p class="status-line">' + line + '</p>' + (left ? '<p class="status-left">' + left + '</p>' : '');
}

function checkedLabel() {
  const checked = snapshot?.fetched_at ? new Date(snapshot.fetched_at) : null;
  if (!checked || Number.isNaN(checked.valueOf())) return '';
  return new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(checked);
}

// Укрзалізниця публікує графік на тиждень: пишемо його години, а не те, чи є світло зараз.
function renderWeeklyStatus(ranges) {
  const next = ranges.find(([, end]) => end * 30 > minuteOfDay());
  const line = next ? 'За графіком без світла ' + slotLabel(next[0]) + '–' + slotLabel(next[1])
    : (ranges.length ? 'За графіком сьогодні відключень більше немає' : 'За графіком сьогодні відключень немає');
  return '<p class="status-line">' + line + '</p>';
}

function dateLabel(day, options) {
  return new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', ...options }).format(new Date(kyivDateParts(day) + 'T12:00:00Z'));
}

function renderTomorrowStatus(ranges) {
  return '<p class="status-line">' + (ranges.length ? 'Графік на завтра' : 'За графіком завтра відключень немає') + '</p>';
}

// Код черги для бота: q3-1 (обленерго) або u2107 (Укрзалізниця).
function botCode(item) {
  if (item.uzSchedule) return Number.isInteger(item.uzId) ? 'u' + item.uzId : '';
  const queue = String(item.queue).match(/^([1-6])\.([12])$/);
  return queue ? 'q' + queue[1] + '-' + queue[2] : '';
}

// Бот отримує черги всіх збережених адрес, щоб людина вибрала потрібну. Самі адреси не передаємо.
function notifyLink() {
  const codes = [...new Set([...shownAssignments.map(botCode), ...addresses.list.flatMap((item) => item.codes || [])].filter(Boolean))];
  while (codes.join('_').length > 64) codes.pop();
  if (!codes.length) return '';
  const start = codes.join('_');
  // На комп'ютері відкриваємо програму Telegram напряму: t.me у частини мереж недоступний.
  const desktop = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const app = 'tg://resolve?domain=svitlo_yh_bot&start=' + start;
  return '<p class="notify"><a class="remind" href="' + (desktop ? esc(app) + '"' : 'https://t.me/svitlo_yh_bot?start=' + start + '" target="_blank" rel="noopener"') + '>Сповіщати в Telegram</a>'
    + '<span>Бот покаже години відключень на сьогодні й нагадає про них.'
    + (desktop ? ' Якщо програми Telegram немає, <a href="https://web.telegram.org/k/#?tgaddr=' + encodeURIComponent(app) + '" target="_blank" rel="noopener">відкрийте його у браузері</a>.' : '') + '</span></p>'
    + (!PAID_OPEN ? '' : '<p class="auto">Щоб не перезапускати бота щодня, <a href="/pay">увімкніть нагадування на місяць</a>. <a href="/tariff">Ознайомтесь з тарифом</a>.</p>');
}

// Бот має знати графік черги Укрзалізниці, тому перед переходом програма один раз його читає.
$('result-body').addEventListener('click', (event) => {
  if (!event.target.closest('.notify a')) return;
  const places = [...shownAssignments.map((item) => item.uzPlace), ...addresses.list.map((item) => item.uzPlace)].filter(Boolean).map((place) => new URLSearchParams({ ...place, bot: 1 }).toString());
  new Set(places).forEach((query) => { fetch(SYNC_URL + '/uz/search?' + query, { keepalive: true }).catch(() => {}); });
});

// Офіційні номери операторів мережі. Обленерго: hoe.com.ua, номери для повідомлень про відсутність світла.
const PHONES = {
  khmelnytska_oblast_oblenergo: ['в обленерго, цілодобово', ['067 010 50 62', '050 010 50 62']],
  ukrzaliznytsia: ['в Укрзалізницю, цілодобово й безкоштовно', ['0 800 500 058']],
};
function callLine(slug) {
  if (!PHONES[slug]) return '';
  const [where, phones] = PHONES[slug];
  return '<p class="call">Зникло світло поза графіком? Телефонуйте ' + where + ':<span>'
    + phones.map((phone) => '<a href="tel:' + phone.replace(/ /g, '').replace(/^0(?!800)/, '+380') + '">' + phone + '</a>').join('') + '</span></p>';
}

function renderSchedule(item, index, all) {
  // Кілька черг одного оператора: номери показуємо один раз.
  const call = all.findIndex((other) => other.supplier_slug === item.supplier_slug) === index ? callLine(item.supplier_slug) : '';
  const day = shownDay;
  const dayName = day ? 'завтра' : 'сьогодні';
  const schedule = scheduleFor(item, day);
  const name = '<p class="provider-name"><b>Черга ' + esc(item.queue) + '</b>, ' + esc(providerLabel(item)) + '</p>';
  const checked = checkedLabel();
  if (!schedule && !checked) {
    return '<section class="provider">' + name + '<p class="status-line">Графік не завантажився</p><p class="no-schedule">Сервіс графіків зараз не відповідає. Оновіть сторінку за кілька хвилин.</p>' + call + '</section>';
  }
  if (!schedule || !Array.isArray(schedule.today) || !schedule.today.length) {
    return '<section class="provider">' + name + '<p class="status-line">Графіка на ' + dayName + ' ще немає</p><p class="no-schedule">Оператор його не опублікував.'
      + (checked ? ' Остання перевірка: ' + checked + '.' : '') + '</p>' + call + '</section>';
  }
  const slots = scheduleSlots(schedule);
  const possible = Array.isArray(schedule.today_possible) ? schedule.today_possible : [];
  const currentHour = day ? -1 : Math.floor(minuteOfDay() / 60);
  const parts = ['Ніч', 'Ранок', 'День', 'Вечір'].map((title, index) => '<div class="part"><h4>' + title + '</h4><ol>'
    + Array.from({ length: 6 }, (_, offset) => hourCell(index * 6 + offset, slots, possible, currentHour)).join('') + '</ol></div>').join('');
  const ranges = outageRanges(slots);
  const hasHalf = ranges.some(([start, end]) => start % 2 || end % 2);
  const hasMaybe = possible.some((value) => [1, 2, 3].includes(value));
  const legend = '<ul class="legend"><li><i class="key on"></i>Світло є</li><li><i class="key off"></i>Світла немає</li>'
    + (hasHalf ? '<li><i class="key half"></i>Немає пів години</li>' : '')
    + (hasMaybe ? '<li><i class="key possible"></i>Можливе відключення</li>' : '')
    + (day ? '' : '<li><i class="key now"></i>Поточна година</li>') + '</ul>';
  const list = ranges.length ? '<div class="outages">' + ranges.map(([start, end]) => '<p class="outage"><b>' + slotLabel(start) + '–' + slotLabel(end) + '</b><span><i>без світла </i>' + durationLabel((end - start) * 30) + '</span>' + reminderLink(start, end, item.queue, day) + '</p>').join('') + '</div>'
    + (ranges.some(([start]) => day || start * 30 > minuteOfDay()) ? '<p class="remind-note">Календар нагадає про відключення. Якщо графік зміниться, додайте його ще раз.</p>' : '') : '';
  const date = dateLabel(day, { weekday: 'long', day: 'numeric', month: 'long' });
  return '<section class="provider">' + name + (day ? renderTomorrowStatus(ranges) : (item.uzSchedule ? renderWeeklyStatus(ranges) : renderStatus(slots))) + call
    + '<div class="day" role="group" aria-label="Графік на ' + dayName + ', ' + date + '"><div class="day-parts">' + parts + '</div>' + legend + '</div>' + list
    + '<p class="checked">Графік на ' + dayName + ', ' + date + '.' + (item.uzSchedule || !checked ? '' : ' Перевірено ' + checked + '.') + '</p>' + '</section>';
}

function providerLabel(item) {
  return item.operator || item.supplier_name || 'надавач не вказаний';
}

let shownDay = 0;
let shownAssignments = [];

function renderDays() {
  $('day-tabs').innerHTML = ['Сьогодні', 'Завтра'].map((title, day) => '<button type="button" data-day="' + day + '" aria-pressed="' + (day === shownDay) + '">'
    + title + '<span>, ' + dateLabel(day, { day: 'numeric', month: 'long' }) + '</span></button>').join('');
}

$('day-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-day]');
  if (!button) return;
  shownDay = Number(button.dataset.day);
  renderResult(shownAssignments, $('result-address').textContent);
  $('day-tabs').querySelector('[aria-pressed="true"]').focus();
});

// Надсилаємо чергу й години, а не адресу людини.
function shareText() {
  const title = 'Графік на ' + (shownDay ? 'завтра' : 'сьогодні') + ', ' + dateLabel(shownDay, { day: 'numeric', month: 'long' });
  const lines = shownAssignments.map((item) => {
    const schedule = scheduleFor(item, shownDay);
    const ranges = schedule?.today?.length ? outageRanges(scheduleSlots(schedule)) : null;
    return 'Черга ' + item.queue + ', ' + providerLabel(item) + ': '
      + (!ranges ? 'графіка ще немає' : (ranges.length ? 'без світла ' + ranges.map(([start, end]) => slotLabel(start) + '–' + slotLabel(end)).join(', ') : 'відключень немає'));
  });
  return [title, ...lines, 'Графік за вашою адресою: https://svitlo.yh-ua.com'].join('\n');
}

$('share').addEventListener('click', async () => {
  const text = shareText();
  const note = $('share-note');
  note.hidden = true;
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ text }); return; } catch (error) { if (error.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(text);
    note.textContent = 'Скопійовано. Вставте в повідомлення.';
  } catch {
    note.textContent = text;
  }
  note.hidden = false;
});

function renderResult(assignments, addressLabel) {
  shownAssignments = assignments;
  $('share').hidden = $('day-tabs').hidden = !assignments.length;
  $('share-note').hidden = true;
  renderDays();
  $('result-address').textContent = addressLabel;
  document.body.classList.add('has-result');
  $('result-body').innerHTML = assignments.length
    ? assignments.map(renderSchedule).join('') + notifyLink()
    : '<div class="address-warning"><strong>Не знайшли чергу для цього номера</strong><span>Оператор не вказав її у своїх списках. Перевірте номер будинку або зателефонуйте в обленерго.</span></div>' + callLine('khmelnytska_oblast_oblenergo');
}

// Адреси зберігаються лише в цьому браузері.
const MAX_ADDRESSES = 6;
const sameAddress = (a, b) => a.settlement === b.settlement && a.street === b.street && a.house === b.house;
const addresses = (() => {
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const valid = (item) => item && item.settlement && item.street && item.house;
  const stored = read('svitlo-addresses');
  const list = (Array.isArray(stored?.list) ? stored.list : [read('svitlo-address')]).filter(valid).slice(0, MAX_ADDRESSES);
  return { list, current: Math.max(0, Math.min(Number(stored?.current) || 0, list.length - 1)) };
})();
let addingAddress = false;
let unsavedResult = false;
let showTicket = 0;

function storeAddresses() {
  try {
    localStorage.setItem('svitlo-addresses', JSON.stringify(addresses));
    localStorage.removeItem('svitlo-address');
  } catch {}
}

function saveAddress(entry) {
  const known = addresses.list.findIndex((item) => sameAddress(item, entry));
  if (known >= 0) {
    addresses.list[known] = entry;
    // Таку адресу вже збережено: друга копія не потрібна.
    if (!addingAddress && known !== addresses.current) addresses.list.splice(addresses.current, 1);
  } else if (addingAddress) addresses.list.push(entry);
  else addresses.list[addresses.current] = entry;
  addresses.current = addresses.list.findIndex((item) => sameAddress(item, entry));
  addingAddress = false;
  storeAddresses();
}

function renderAddresses() {
  const { list, current } = addresses;
  const oneTown = list.every((item) => item.settlement === list[0].settlement);
  $('address-tabs').hidden = list.length < 2;
  $('address-tabs').innerHTML = list.map((item, index) => '<button type="button" data-address="' + index + '" aria-pressed="' + (index === current && !unsavedResult) + '">'
    + esc((oneTown ? '' : item.settlement + ', ') + item.street.replace(/^вул\.\s*/, '') + ', ' + item.house) + '</button>').join('');
  $('address-tabs').querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('add-address').hidden = !list.length || list.length >= MAX_ADDRESSES || unsavedResult;
  $('remove-address').hidden = list.length < 2 || unsavedResult;
  $('back').hidden = !list.length;
}

function openAddress(index) {
  addresses.current = index;
  addingAddress = unsavedResult = false;
  showTicket += 1;
  storeAddresses();
  showLoading(addresses.list[index]);
  if (snapshot) restoreAddress(addresses.list[index]);
}

function showLoading(saved) {
  $('result-address').textContent = `${saved.settlement}, ${saved.street}, ${saved.house}`;
  $('share').hidden = $('day-tabs').hidden = true;
  renderAddresses();
  $('result-body').innerHTML = '<p class="no-schedule">Завантажуємо графік…</p>';
  document.body.classList.add('has-result');
  result.hidden = false;
}

function showForm(message = '') {
  showTicket += 1;
  renderAddresses();
  $('form-error').textContent = message;
  $('form-error').hidden = !message;
  document.body.classList.remove('has-result');
  result.hidden = true;
}

async function restoreAddress(saved) {
  const ticket = showTicket;
  const failed = 'Не вдалося відкрити адресу ' + saved.street + ', ' + saved.house + '. Введіть її ще раз.';
  const city = snapshot.settlements.find((item) => item.label === saved.settlement);
  if (!city) return showForm(failed);
  settlement.value = city.label;
  await selectSettlement(city);
  if (ticket !== showTicket) return;
  const streetItem = liveStreets.find((item) => item.label === saved.street);
  if (!streetItem) return showForm(failed);
  street.value = streetItem.label;
  await selectStreet(streetItem);
  if (ticket !== showTicket) return;
  house.value = saved.house;
  await showSelectedAddress(saved.house);
}

async function showSelectedAddress(houseValue) {
  if (!selectedSettlement || !selectedStreet || !houseValue) return;
  const ticket = ++showTicket;
  $('form-error').hidden = true;
  const addressLabel = `${selectedSettlement.label}, ${selectedStreetLabel}, ${houseValue}`;
  selectedAddress = { settlement: selectedSettlement.katottg, street: selectedStreet, house: houseValue, label: addressLabel };
  const assignments = [...(snapshot?.assignments?.[`${selectedStreet}|${houseValue}`] || [])];
  const uzAssignments = await findUzAssignments(selectedStreetMeta, houseValue);
  uzAssignments.forEach((item) => {
    if (!assignments.some((existing) => existing.supplier_slug === item.supplier_slug && existing.queue === item.queue)) assignments.push(item);
  });
  if (ticket !== showTicket) return;
  shownDay = 0;
  unsavedResult = !assignments.length;
  if (assignments.length) saveAddress({ settlement: selectedSettlement.label, street: selectedStreetLabel, house: houseValue, codes: assignments.map(botCode).filter(Boolean), uzPlace: assignments.find((item) => item.uzPlace)?.uzPlace });
  renderAddresses();
  renderResult(assignments, addressLabel);
  result.hidden = false;
  window.scrollTo({ top: 0 });
}

let refreshInFlight = false;
async function refreshLiveData() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    if (!snapshot) await loadSnapshot(); else await loadSchedules();
    if (result.hidden || !selectedAddress || !selectedStreet || !house.value) return;
    const ticket = showTicket;
    const addressLabel = selectedAddress.label;
    const assignments = [...(snapshot?.assignments?.[`${selectedStreet}|${house.value}`] || [])];
    const uzAssignments = await findUzAssignments(selectedStreetMeta, house.value);
    uzAssignments.forEach((item) => {
      if (!assignments.some((existing) => existing.supplier_slug === item.supplier_slug && existing.queue === item.queue)) assignments.push(item);
    });
    if (ticket === showTicket) renderResult(assignments, addressLabel);
  } catch (error) {
    console.warn('Automatic outage refresh unavailable', error);
  } finally {
    refreshInFlight = false;
  }
}

setupCombobox(region, $('region-options'), async (query) => regions.filter((item) => item.label.toLocaleLowerCase('uk').includes(query)), async (item) => {
  region.value = item.label;
  resetInput(settlement, $('settlement-options'), 'Місто чи село', false);
  resetInput(street, $('street-options'), 'Після населеного пункту', true);
  resetInput(house, $('house-options'), 'Після вулиці', true);
  result.hidden = true;
});

// Якщо людина швидко вибрала інше, відповідь на попередній вибір ігноруємо.
let pickTurn = 0;

async function selectSettlement(item) {
  const turn = ++pickTurn;
  selectedSettlement = item;
  liveStreets = (snapshot?.streets || []).filter((streetItem) => streetItem.settlement === item.value);
  const catalog = await loadUzStreetsForSettlement(item);
  if (turn !== pickTurn) return;
  uzStreetCatalog = catalog;
  const byName = new Map(liveStreets.map((streetItem) => [normalizedStreetLabel(streetItem.label), streetItem]));
  uzStreetCatalog.forEach((uzItem) => {
    const existing = byName.get(normalizedStreetLabel(uzItem.label));
    if (existing) existing.uzCity = uzItem.uzCity, existing.uzStreet = uzItem.uzStreet, existing.uz = true;
    else liveStreets.push(uzItem);
  });
  selectedStreet = null;
  selectedStreetMeta = null;
  resetInput(street, $('street-options'), 'Назва вулиці', false);
  resetInput(house, $('house-options'), 'Після вулиці', true);
}
setupCombobox(settlement, $('settlement-options'), async () => snapshot?.settlements || [], selectSettlement);

async function selectStreet(item) {
  const turn = ++pickTurn;
  selectedStreet = item.value;
  selectedStreetLabel = item.label;
  selectedStreetMeta = item.uz ? item : uzStreetCatalog.find((uzItem) => normalizedStreetLabel(uzItem.label) === normalizedStreetLabel(item.label)) || null;
  liveHouses = (snapshot?.houses?.[selectedStreet] || []).map((value) => ({ value, label: value }));
  const uzHouses = await loadUzHouses(selectedStreetMeta);
  if (turn !== pickTurn) return;
  const knownHouses = new Set(liveHouses.map((houseItem) => houseItem.value));
  uzHouses.forEach((houseItem) => { if (!knownHouses.has(houseItem.value)) liveHouses.push(houseItem); });
  resetInput(house, $('house-options'), 'Номер', false);
}
setupCombobox(street, $('street-options'), streetItems, selectStreet);

setupCombobox(house, $('house-options'), houseItems, (item) => { house.value = item.label; showSelectedAddress(item.value); }, true);

$('address-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (!region.value || !selectedSettlement || !selectedStreet || !house.value) {
    $('form-error').textContent = 'Оберіть область, населений пункт, вулицю та номер будинку.';
    $('form-error').hidden = false;
    return;
  }
  showSelectedAddress(house.value);
});

$('change-address').addEventListener('click', () => { if (!unsavedResult) addingAddress = false; showForm(); window.scrollTo({ top: 0 }); street.focus(); });

$('add-address').addEventListener('click', () => {
  addingAddress = true;
  showForm();
  if (selectedSettlement) {
    pickTurn += 1;
    selectedStreet = selectedStreetMeta = null;
    resetInput(street, $('street-options'), 'Назва вулиці', false);
    resetInput(house, $('house-options'), 'Після вулиці', true);
  }
  window.scrollTo({ top: 0 });
  (street.disabled ? settlement : street).focus();
});

$('remove-address').addEventListener('click', () => {
  addresses.list.splice(addresses.current, 1);
  openAddress(Math.min(addresses.current, addresses.list.length - 1));
  $('change-address').focus();
});

$('back').addEventListener('click', () => { openAddress(addresses.current); window.scrollTo({ top: 0 }); });

$('address-tabs').addEventListener('click', (event) => {
  const button = event.target.closest('[data-address]');
  if (!button) return;
  const index = Number(button.dataset.address);
  if (index === addresses.current && !unsavedResult) return;
  openAddress(index);
  $('address-tabs').querySelector('[aria-pressed="true"]').focus();
});

// Кожне рекламне місце з banners.json показує до двох оголошень по черзі.
async function renderBanners() {
  const root = $('banners-root');
  if (!root) return;
  const config = await fetch('banners.json?v=2', { cache: 'no-store' }).then((response) => response.json());
  const actual = (ad) => ad.title && (!ad.until || new Date(ad.until + 'T23:59:59') >= new Date());
  const card = (ad) => {
    const site = /^https:\/\//.test(ad.url || '') ? ad.url : '';
    const tel = /^tel:\+?\d+$/.test(ad.phoneHref || '') ? ad.phoneHref : '';
    const main = site || tel;
    return '<div class="bn-ad">' + (ad.image ? '<div class="bn-pic"><img src="' + esc(ad.image) + '" alt=""></div>' : '')
      + '<div class="bn-text"><p class="bn-top">Реклама<span class="bn-badge">' + esc(ad.badge || '') + '</span></p><p class="bn-title">' + esc(ad.title) + '</p><p class="bn-note">' + esc(ad.note || '') + '</p><div class="bn-actions">'
      + (main ? '<a class="bn-btn" href="' + esc(main) + '"' + (site ? ' target="_blank"' : '') + ' rel="sponsored noopener">' + esc(ad.button || 'Детальніше') + '</a>' : '')
      + (tel ? '<a class="bn-link" href="' + esc(tel) + '">' + esc(ad.phone || '') + '</a>' : '') + '</div></div></div>';
  };
  root.innerHTML = (config.slots || []).map((slot) => {
    const ads = (slot.ads || []).filter(actual).slice(0, 2);
    if (!ads.length) return '<div class="bn-free"><span>Тут може бути ваша реклама.</span><button type="button" data-open-ad-contact>Розмістити рекламу</button></div>';
    // Одна реклама: друге місце в каруселі пропонуємо іншому рекламодавцю.
    const cards = ads.map(card);
    const names = ads.map((ad) => ad.title);
    if (cards.length < 2) {
      cards.push('<div class="bn-ad bn-empty"><p class="bn-title">Тут може бути ваша реклама</p><button class="bn-btn" type="button" data-open-ad-contact>Розмістити рекламу</button></div>');
      names.push('вільне місце');
    }
    return '<aside class="bn-slot" aria-label="Реклама"><div class="bn-track">' + cards.join('') + '</div><div class="bn-dots">'
      + names.map((name, index) => '<button type="button" aria-label="Реклама ' + (index + 1) + ' з 2: ' + esc(name) + '"></button>').join('') + '</div></aside>';
  }).join('');
  root.querySelectorAll('.bn-slot').forEach(startCarousel);
  root.querySelectorAll('[data-open-ad-contact]').forEach((button) => button.addEventListener('click', () => $('ad-contact-dialog')?.showModal()));
}
// Заявка на рекламу й питання до нас надходять власнику сайту.
function contactForm(id, topic, texts) {
  const dialog = $(id + '-dialog'), form = $(id + '-form'), note = $(id + '-note');
  if (!form) return;
  $(id + '-close').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    note.textContent = 'Надсилаємо…';
    note.hidden = false;
    fetch('/api/ad-contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...Object.fromEntries(new FormData(form).entries()), topic }),
    }).then(async (response) => {
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.ok) throw new Error(payload.error || 'send_failed');
      note.textContent = texts.sent;
      form.reset();
    }).catch((error) => {
      note.textContent = error.message === 'telegram_not_configured' ? 'Це тестовий сайт, повідомлення з нього не надсилаються.' : texts.failed;
    }).finally(() => { submit.disabled = false; });
  });
}
contactForm('ad-contact', 'ad', { sent: 'Дякуємо! Заявку надіслано. Ми зв’яжемося з вами.', failed: 'Не вдалося надіслати заявку. Спробуйте ще раз або зателефонуйте нам.' });
contactForm('help', 'help', { sent: 'Дякуємо! Питання надіслано. Ми вам відповімо.', failed: 'Не вдалося надіслати. Спробуйте ще раз за хвилину.' });
$('help-open')?.addEventListener('click', () => $('help-dialog').showModal());
if (location.hash === '#help') $('help-dialog')?.showModal();
// Змінює рекламу раз на 7 секунд, доки людина не торкнеться банера. Гортається й пальцем.
function startCarousel(slot) {
  const track = slot.querySelector('.bn-track');
  const dots = [...slot.querySelectorAll('.bn-dots button')];
  if (dots.length < 2) return;
  let index = 0;
  const mark = () => {
    index = Math.min(dots.length - 1, Math.round(track.scrollLeft / track.clientWidth));
    dots.forEach((dot, at) => dot.setAttribute('aria-current', String(at === index)));
    [...track.children].forEach((ad, at) => { ad.inert = at !== index; });
  };
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const show = (at) => track.scrollTo({ left: at * track.clientWidth, behavior: still ? 'auto' : 'smooth' });
  let hovered = false;
  const timer = still ? 0 : setInterval(() => { if (!hovered && !document.hidden) show((index + 1) % dots.length); }, 7000);
  const stop = () => clearInterval(timer);
  dots.forEach((dot, at) => dot.addEventListener('click', () => { stop(); show(at); }));
  track.addEventListener('scroll', mark, { passive: true });
  slot.addEventListener('pointerenter', () => { hovered = true; });
  slot.addEventListener('pointerleave', () => { hovered = false; });
  slot.addEventListener('touchstart', stop, { passive: true });
  slot.addEventListener('focusin', stop);
  window.addEventListener('resize', () => track.scrollTo({ left: index * track.clientWidth }));
  mark();
}
renderBanners().catch((error) => console.warn('Banner config unavailable', error));

if (addresses.list.length) showLoading(addresses.list[addresses.current]);

loadSnapshot().then(() => {
  region.value = regions[0].label;
  resetInput(settlement, $('settlement-options'), 'Місто чи село', false);
  if (!result.hidden && addresses.list.length) return restoreAddress(addresses.list[addresses.current]);
}).catch(() => showForm('Дані тимчасово недоступні. Спробуйте оновити сторінку.'));

// Keep an already-open page current without a full reload.
setInterval(refreshLiveData, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshLiveData();
});

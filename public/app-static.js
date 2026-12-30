const $ = (id) => document.getElementById(id);
const DATA_URL = 'data/hoe-shepetivka.json';
const UZ_API = 'https://energy.uz.gov.ua/api/outages';
const UZ_REGION_ID = 12;
const SYNC_URL = 'https://svitlo-sync.toxicz1993.workers.dev';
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
  if (themeToggle) themeToggle.textContent = theme === 'dark' ? 'Світла тема' : 'Темна тема';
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
  const response = await fetch(`${DATA_URL}?v=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`data HTTP ${response.status}`);
  snapshot = await response.json();
  await loadSchedules();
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

function uzScheduleForToday(queue) {
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const intervals = queue?.schedule?.[dayNames[new Date(kyivDateParts() + 'T12:00:00Z').getUTCDay()]] || [];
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
      source: 'energy.uz.gov.ua',
      uzSchedule: uzScheduleForToday(queue),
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

function currentSchedule(queue) {
  return snapshot?.schedules?.[`${kyivDateParts()}|${queue}`] || null;
}

function tomorrowSchedule(queue, assignment) {
  if (assignment?.uzSchedule?.tomorrow && Array.isArray(assignment.uzSchedule.tomorrow)) {
    return { ...assignment.uzSchedule, today: assignment.uzSchedule.tomorrow };
  }
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day = tomorrow.toISOString().slice(0, 10);
  return snapshot?.schedules?.[`${day}|${queue}`] || null;
}

function buildIntervals(values, possible) {
  const states = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const value = values?.[hour];
    const maybe = possible?.[hour];
    states.push(value === 1 || value === 2 || value === 3 ? 'off' : (maybe === 1 || maybe === 2 || maybe === 3 ? 'possible' : null));
  }
  const intervals = [];
  let active = null;
  states.concat([null]).forEach((kind, hour) => {
    if (kind && (!active || active.kind !== kind)) {
      if (active) intervals.push(active);
      active = { kind, start: hour, end: hour + 1 };
    } else if (kind && active) active.end = hour + 1;
    else if (!kind && active) { intervals.push(active); active = null; }
  });
  return intervals.map(({ kind, start, end }) => ({ kind, start: `${String(start).padStart(2, '0')}:00`, end: `${String(end % 24).padStart(2, '0')}:00` }));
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

function hourlyCells(schedule) {
  const slots = scheduleSlots(schedule);
  const possible = Array.isArray(schedule?.today_possible) ? schedule.today_possible : [];
  return Array.from({ length: 24 }, (_, hour) => {
    const first = slots[hour * 2] === 1;
    const second = slots[hour * 2 + 1] === 1;
    const off = first || second;
    const maybe = !off && (possible[hour] === 1 || possible[hour] === 2 || possible[hour] === 3);
    const kind = off ? (first && second ? 'off' : (first ? 'half half-first' : 'half half-second')) : (maybe ? 'possible' : 'on');
    const label = String(hour).padStart(2, '0') + ':00–' + String((hour + 1) % 24).padStart(2, '0') + ':00';
    const compactLabel = String(hour).padStart(2, '0') + '–' + String((hour + 1) % 24).padStart(2, '0');
    const status = off ? (first && second ? 'Відключення' : (first ? 'Відключення до ' + slotLabel(hour * 2 + 1) : 'Відключення з ' + slotLabel(hour * 2 + 1))) : (maybe ? 'Можливе відключення' : 'Є електроенергія');
    const icon = off ? '×' : (maybe ? '!' : '✓');
    const isNow = hour === Number(kyivClock().hour);
    return '<div class="hour-cell ' + kind + (isNow ? ' now' : '') + '" aria-label="' + esc(label + ': ' + status) + '"><span class="hour-label">' + esc(compactLabel) + '</span><strong class="hour-icon" aria-hidden="true">' + icon + '</strong><span class="hour-status">' + esc(status) + '</span></div>';
  }).join('');
}

function renderSchedule(queue, assignment) {
  const schedule = assignment?.uzSchedule || currentSchedule(queue);
  const tomorrow = tomorrowSchedule(queue, assignment);
  const date = new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  const updatedDate = snapshot?.fetched_at ? new Date(snapshot.fetched_at) : new Date();
  const hasSourceTimestamp = !Number.isNaN(updatedDate.valueOf());
  const updated = new Intl.DateTimeFormat('uk-UA', { hour: '2-digit', minute: '2-digit' }).format(hasSourceTimestamp ? updatedDate : new Date());
  const updatedLabel = snapshot?.fetched_at ? 'Дані оновлено о ' : 'Дані перевірено о ';
  const content = schedule && Array.isArray(schedule.today) && schedule.today.length
    ? '<div class="hourly-scroll" tabindex="0" aria-label="Погодинний графік"><div class="hourly-list">' + hourlyCells(schedule) + '</div></div>' +
      '<div class="hourly-legend"><span><i class="legend-swatch now"></i>Актуальний час</span><span><i class="legend-swatch off"></i>Світла немає</span><span><i class="legend-swatch possible"></i>Можливе відключення</span></div>' +
      '<div class="schedule-summary"><strong>' + scheduleSummary(schedule) + '</strong><span>' + updatedLabel + updated + '</span></div>'
    : '<div class="schedule-empty">Графік ще не опубліковано</div>';
  // Until a real tomorrow schedule exists, do not render a dead tab.
  // The message makes the data state explicit to the visitor.
  const tomorrowControl = '';
  return '<section class="schedule-card"><div class="schedule-card-heading"><div><h3>Графік відключень</h3><span>Черга ' + esc(queue) + ', ' + date + '</span></div><div class="day-tabs"><button type="button" class="active">Сьогодні</button>' + tomorrowControl + '</div></div>' + content + '</section>';
}

function scheduleSummary(schedule) {
  const ranges = [];
  let start = null;
  scheduleSlots(schedule).concat([0]).forEach((value, slot) => {
    if (value && start === null) start = slot;
    if (!value && start !== null) {
      ranges.push(slotLabel(start) + '–' + slotLabel(slot));
      start = null;
    }
  });
  return ranges.length ? ranges.join(', ') + ' · Світла немає' : 'Сьогодні запланованих відключень немає';
}
function providerLabel(item) {
  return item.operator || item.supplier_name || 'Надавач послуг не вказаний';
}

function groupAssignmentsByProvider(assignments) {
  const groups = new Map();
  assignments.forEach((item) => {
    const key = item.supplier_slug || providerLabel(item);
    if (!groups.has(key)) groups.set(key, { name: providerLabel(item), items: [] });
    groups.get(key).items.push(item);
  });
  return [...groups.values()];
}

function renderProviderGroup(group, index, date) {
  const panelId = 'provider-panel-' + index;
  const items = group.items;
  const queues = items.map((item) => '<span class="provider-queue">Черга ' + esc(item.queue) + '</span>').join('');
  const toggle = groupsCount > 1 ? '<button class="provider-toggle" type="button" aria-expanded="' + (index === 0) + '" aria-controls="' + panelId + '"><span class="provider-toggle-copy"><span class="queue-label">Надавач послуг</span><strong>' + esc(group.name) + '</strong></span><span class="provider-chevron" aria-hidden="true">⌄</span></button>' : '';
  return '<section class="provider-panel ' + (index === 0 ? 'is-open' : '') + '">' + toggle + '<div class="provider-panel-body" id="' + panelId + '" ' + (index === 0 ? '' : 'hidden') + '><div class="provider-context"><span>' + esc(group.name) + '</span>' + queues + '</div>' + items.map((item) => renderSchedule(item.queue, item)).join('') + '</div></section>';
}
let groupsCount = 0;

function renderStatusHero(assignments) {
  const item = assignments[0];
  const schedule = item?.uzSchedule || currentSchedule(item?.queue);
  if (!schedule || !Array.isArray(schedule.today) || !schedule.today.length) return '';
  const clock = kyivClock();
  const slots = scheduleSlots(schedule);
  const minuteOfDay = Number(clock.hour) * 60 + Number(clock.minute);
  const current = Math.floor(minuteOfDay / 30);
  const off = slots[current] === 1;
  const label = off ? 'Світла немає' : 'Світло є';
  let next = current + 1;
  while (next < 48 && (slots[next] === 1) === off) next += 1;
  const nextText = next < 48 ? (off ? 'Увімкнуть о ' : 'Вимкнуть о ') + slotLabel(next) : 'До кінця дня';
  const minutesLeft = next < 48 ? Math.max(0, next * 30 - minuteOfDay) : 0;
  const left = next < 48
    ? 'через ' + (minutesLeft >= 60 ? Math.floor(minutesLeft / 60) + ' год' + (minutesLeft % 60 ? ' ' + (minutesLeft % 60) + ' хв' : '') : minutesLeft + ' хв')
    : 'змін більше немає';
  return '<section class="status-hero ' + (off ? 'is-off' : '') + '" aria-live="polite"><div><small>Зараз ' + clock.hour + ':' + clock.minute + '</small><strong>' + label + '</strong></div><div class="status-next"><b>' + nextText + '</b><span>' + left + '</span></div></section>';
}

function renderResult(assignments, addressLabel) {
  $('result-address').textContent = addressLabel;
  const fetched = snapshot?.fetched_at ? new Date(snapshot.fetched_at) : null;
  $('freshness').textContent = fetched && !Number.isNaN(fetched.valueOf())
    ? `Дані оновлено ${new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(fetched)}`
    : 'Дані оновлено';
  const date = new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  const missing = !assignments.length ? '<div class="address-warning"><strong>Чергу для цього номера не знайдено</strong><span>Номер показано, але офіційний оператор наразі не надав для нього прив’язку до черги. Дані не вигадуємо — перевірте оновлення пізніше.</span></div>' : '';
  const providers = groupAssignmentsByProvider(assignments);
  groupsCount = providers.length;
  $('result-body').innerHTML = missing + renderStatusHero(assignments) + providers.map((group, index) => renderProviderGroup(group, index, date)).join('');
  $('result-body').querySelectorAll('.provider-toggle').forEach((button) => {
    button.addEventListener('click', () => {
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      const open = button.getAttribute('aria-expanded') === 'true';
      button.setAttribute('aria-expanded', String(!open));
      button.closest('.provider-panel').classList.toggle('is-open', !open);
      panel.hidden = open;
    });
  });
}

async function showSelectedAddress(houseValue) {
  if (!selectedSettlement || !selectedStreet || !houseValue) return;
  $('form-error').hidden = true;
  const addressLabel = `${selectedSettlement.label}, ${selectedStreetLabel}, ${houseValue}`;
  selectedAddress = { settlement: selectedSettlement.katottg, street: selectedStreet, house: houseValue, label: addressLabel };
  const assignments = [...(snapshot?.assignments?.[`${selectedStreet}|${houseValue}`] || [])];
  const uzAssignments = await findUzAssignments(selectedStreetMeta, houseValue);
  uzAssignments.forEach((item) => {
    if (!assignments.some((existing) => existing.supplier_slug === item.supplier_slug && existing.queue === item.queue)) assignments.push(item);
  });
  renderResult(assignments, addressLabel);
  result.hidden = false;
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

let refreshInFlight = false;
async function refreshLiveData() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    if (!snapshot) await loadSnapshot(); else await loadSchedules();
    if (!selectedAddress || !selectedStreet || !house.value) return;
    const addressLabel = selectedAddress.label;
    const assignments = [...(snapshot?.assignments?.[`${selectedStreet}|${house.value}`] || [])];
    const uzAssignments = await findUzAssignments(selectedStreetMeta, house.value);
    uzAssignments.forEach((item) => {
      if (!assignments.some((existing) => existing.supplier_slug === item.supplier_slug && existing.queue === item.queue)) assignments.push(item);
    });
    renderResult(assignments, addressLabel);
  } catch (error) {
    console.warn('Automatic outage refresh unavailable', error);
  } finally {
    refreshInFlight = false;
  }
}

setupCombobox(region, $('region-options'), async (query) => regions.filter((item) => item.label.toLocaleLowerCase('uk').includes(query)), async (item) => {
  region.value = item.label;
  resetInput(settlement, $('settlement-options'), 'Введіть населений пункт', false);
  resetInput(street, $('street-options'), 'Спочатку оберіть населений пункт', true);
  resetInput(house, $('house-options'), 'Спочатку оберіть вулицю', true);
  result.hidden = true;
});

setupCombobox(settlement, $('settlement-options'), async () => snapshot?.settlements || [], async (item) => {
  selectedSettlement = item;
  liveStreets = (snapshot?.streets || []).filter((streetItem) => streetItem.settlement === item.value);
  uzStreetCatalog = await loadUzStreetsForSettlement(item);
  const byName = new Map(liveStreets.map((streetItem) => [normalizedStreetLabel(streetItem.label), streetItem]));
  uzStreetCatalog.forEach((uzItem) => {
    const existing = byName.get(normalizedStreetLabel(uzItem.label));
    if (existing) existing.uzCity = uzItem.uzCity, existing.uzStreet = uzItem.uzStreet, existing.uz = true;
    else liveStreets.push(uzItem);
  });
  selectedStreet = null;
  selectedStreetMeta = null;
  resetInput(street, $('street-options'), 'Введіть вулицю', false);
  resetInput(house, $('house-options'), 'Спочатку оберіть вулицю', true);
  result.hidden = true;
});

setupCombobox(street, $('street-options'), streetItems, async (item) => {
  selectedStreet = item.value;
  selectedStreetLabel = item.label;
  selectedStreetMeta = item.uz ? item : uzStreetCatalog.find((uzItem) => normalizedStreetLabel(uzItem.label) === normalizedStreetLabel(item.label)) || null;
  liveHouses = (snapshot?.houses?.[selectedStreet] || []).map((value) => ({ value, label: value }));
  const uzHouses = await loadUzHouses(selectedStreetMeta);
  const knownHouses = new Set(liveHouses.map((houseItem) => houseItem.value));
  uzHouses.forEach((houseItem) => { if (!knownHouses.has(houseItem.value)) liveHouses.push(houseItem); });
  resetInput(house, $('house-options'), 'Введіть номер', false);
  result.hidden = true;
});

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

$('change-address').addEventListener('click', () => { street.focus(); window.scrollTo({ top: $('address-form').getBoundingClientRect().top + window.scrollY - 24, behavior: 'smooth' }); });

async function renderBanners() {
  const root = $('banners-root');
  if (!root) return;
  const config = await fetch('banners.json?v=1', { cache: 'no-store' }).then((response) => response.json());
  const shop = config.shop || {};
  const partner = config.partner || {};
  const partnerActive = Boolean(partner.active) && (!partner.until || new Date(partner.until + 'T23:59:59') >= new Date());
  const shopImage = shop.image
    ? '<img src="' + esc(shop.image) + '" alt="" loading="lazy">'
    : '<svg viewBox="0 0 520 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><rect width="520" height="240" fill="#f7e4b3"/><rect x="260" width="260" height="240" fill="#8fb1a8"/><rect x="42" y="28" width="100" height="180" fill="#7d4e2b"/><rect x="56" y="44" width="72" height="150" fill="#91603a"/><circle cx="390" cy="80" r="44" fill="#eef5f3"/></svg>';
  const shopBadge = shop.badge ? '<span class="bn-badge">' + esc(shop.badge) + '</span>' : '<span class="bn-badge"></span>';
  const shopPhone = shop.phone && shop.phoneHref ? '<a class="bn-link" href="' + esc(shop.phoneHref) + '">' + esc(shop.phone) + '</a>' : '';
  const partnerOrFree = partnerActive
    ? '<div class="bn-wrap"><aside class="bn bn-ad" aria-label="Реклама"><div class="bn-pic"><img src="' + esc(partner.image) + '" alt=""></div><div class="bn-text"><div class="bn-top"><span>Реклама</span><span class="bn-badge">' + esc(partner.badge || '') + '</span></div><p class="bn-title">' + esc(partner.title || '') + '</p><p class="bn-note">' + esc(partner.note || '') + '</p><div class="bn-actions"><a class="bn-btn" href="' + esc(partner.url || '#') + '" target="_blank" rel="sponsored noopener">' + esc(partner.button || 'Детальніше') + '</a></div></div></aside></div>'
    : '<div class="bn-wrap"><aside class="bn bn-ad bn-free" aria-label="Вільне рекламне місце"><div class="bn-pic"><svg viewBox="0 0 520 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><g transform="rotate(-6 260 120)"><rect x="132" y="50" width="256" height="140" rx="16" fill="#23346b"/><rect x="154" y="74" width="110" height="14" rx="7" fill="#fff"/><rect x="154" y="98" width="82" height="10" rx="5" fill="#9fb0e0"/><rect x="154" y="140" width="76" height="28" rx="9" fill="#fbdf83"/><rect x="284" y="68" width="86" height="104" rx="11" fill="#3d56a6"/><circle cx="346" cy="93" r="9" fill="#fbdf83"/></g></svg></div><div class="bn-text"><div class="bn-top"><span>Рекламне місце вільне</span></div><p class="bn-title">Тут може бути ваша реклама</p><p class="bn-note">Її побачать ті, хто перевіряє графік світла</p><div class="bn-actions"><button class="bn-btn" type="button" data-open-ad-contact>Розмістити рекламу</button></div></div></aside></div>';
  root.innerHTML = '<div class="bn-wrap"><aside class="bn bn-shop" aria-label="Реклама магазину YOUR HOME"><div class="bn-pic">' + shopImage + '</div><div class="bn-text"><div class="bn-top"><span>Реклама</span>' + shopBadge + '</div><p class="bn-title">' + esc(shop.title || '') + '</p><p class="bn-note">' + esc(shop.note || '') + '</p><div class="bn-actions"><a class="bn-btn" href="' + esc(shop.url || 'https://www.yh-ua.com') + '" target="_blank" rel="sponsored noopener">' + esc(shop.button || 'До каталогу') + '</a>' + shopPhone + '</div></div></aside></div>' + partnerOrFree;
  root.querySelectorAll('[data-open-ad-contact]').forEach((button) => button.addEventListener('click', () => $('ad-contact-dialog')?.showModal()));
}
const adDialog = $('ad-contact-dialog');
$('ad-contact-close')?.addEventListener('click', () => adDialog?.close());
$('ad-contact-form')?.addEventListener('submit', (event) => {
  event.preventDefault();
  const note = $('ad-contact-note');
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  const data = Object.fromEntries(new FormData(form).entries());
  submit.disabled = true;
  note.textContent = 'Надсилаємо заявку…';
  note.hidden = false;
  fetch('/api/ad-contact', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  }).then(async (response) => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload.ok) throw new Error(payload.error || 'send_failed');
    note.textContent = 'Дякуємо! Заявку надіслано. Ми зв’яжемося з вами.';
    form.reset();
  }).catch(() => {
    note.textContent = 'Не вдалося надіслати заявку. Спробуйте ще раз або зателефонуйте нам.';
  }).finally(() => { submit.disabled = false; });
});
renderBanners().catch((error) => console.warn('Banner config unavailable', error));

loadSnapshot().then(() => {
  region.value = regions[0].label;
  resetInput(settlement, $('settlement-options'), 'Введіть населений пункт', false);
}).catch(() => {
  $('form-error').textContent = 'Дані тимчасово недоступні. Спробуйте оновити сторінку.';
  $('form-error').hidden = false;
});

// Keep an already-open page current without a full reload.
setInterval(refreshLiveData, 5 * 60 * 1000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshLiveData();
});

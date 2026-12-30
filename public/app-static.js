const $ = (id) => document.getElementById(id);
const DATA_URL = 'data/hoe-shepetivka.json';
const region = $('region');
const settlement = $('settlement');
const street = $('street');
const house = $('house');
const result = $('result');
let snapshot = null;
let selectedSettlement = null;
let selectedStreet = null;
let selectedStreetLabel = '';
let liveStreets = [];
let liveHouses = [];
let selectedAddress = null;

const regions = [{ value: 'khmelnytskyi', label: 'Хмельницька область' }];

function esc(value) {
  return String(value ?? '').replace(/[&<>'"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
}

async function loadSnapshot() {
  const response = await fetch(`${DATA_URL}?v=${Date.now()}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`data HTTP ${response.status}`);
  snapshot = await response.json();
}

function setupCombobox(input, menu, getItems, onSelect) {
  let requestId = 0;
  const render = async () => {
    const current = ++requestId;
    const query = input.value.trim().toLocaleLowerCase('uk');
    const source = await getItems(query);
    if (current !== requestId) return;
    const items = source.filter((item) => item.label.toLocaleLowerCase('uk').includes(query));
    menu.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-suggestion';
      empty.textContent = 'Нічого не знайдено';
      menu.append(empty);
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
  return liveStreets.length ? liveStreets : (snapshot?.streets || []).filter((item) => !query || item.label.toLocaleLowerCase('uk').includes(query));
}

function houseItems(query) {
  const values = liveHouses.length ? liveHouses : (snapshot?.houses?.[selectedStreet] || []).map((value) => ({ value, label: value }));
  return values.filter((item) => !query || item.label.toLocaleLowerCase('uk').includes(query));
}

function currentSchedule(queue) {
  const day = new Date().toISOString().slice(0, 10);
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

function renderSchedule(queue) {
  const schedule = currentSchedule(queue);
  const intervals = schedule?.intervals || buildIntervals(schedule?.today, schedule?.today_possible);
  const content = intervals.length
    ? intervals.map((item) => `<span class="time-pill ${esc(item.kind || 'off')}">${esc(item.start)}–${esc(item.end)}</span>`).join('')
    : `<span class="schedule-empty">${schedule ? 'Відключень за графіком немає' : 'Графік ще не опубліковано'}</span>`;
  return `<div class="hourly-block"><div class="hourly-heading"><strong>Черга ${esc(queue)}</strong></div><div class="interval-list">${content}</div></div>`;
}

function renderResult(assignments, addressLabel) {
  $('result-address').textContent = addressLabel;
  const fetched = snapshot?.fetched_at ? new Date(snapshot.fetched_at) : null;
  $('freshness').textContent = fetched && !Number.isNaN(fetched.valueOf())
    ? `Дані оновлено ${new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(fetched)}`
    : 'Дані оновлено';
  const queues = assignments.map((item) => `<div class="queue-item primary"><span class="queue-label">Черга</span><strong class="queue-number">${esc(item.queue)}</strong></div>`).join('');
  const date = new Intl.DateTimeFormat('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
  $('result-body').innerHTML = `<div class="queue-grid">${queues || '<div class="schedule-empty">Для цієї адреси чергу не знайдено</div>'}</div><div class="schedule-intro"><strong>Відключення на ${date}</strong></div>${assignments.map((item) => renderSchedule(item.queue)).join('')}`;
}

async function showSelectedAddress(houseValue) {
  if (!selectedSettlement || !selectedStreet || !houseValue) return;
  $('form-error').hidden = true;
  const addressLabel = `${selectedSettlement.label}, ${selectedStreetLabel}, ${houseValue}`;
  selectedAddress = { settlement: selectedSettlement.katottg, street: selectedStreet, house: houseValue, label: addressLabel };
  const assignments = snapshot?.assignments?.[`${selectedStreet}|${houseValue}`] || [];
  renderResult(assignments, addressLabel);
  result.hidden = false;
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

setupCombobox(region, $('region-options'), async (query) => regions.filter((item) => item.label.toLocaleLowerCase('uk').includes(query)), async (item) => {
  region.value = item.label;
  resetInput(settlement, $('settlement-options'), 'Введіть місто', false);
  resetInput(street, $('street-options'), 'Спочатку оберіть населений пункт', true);
  resetInput(house, $('house-options'), 'Спочатку оберіть вулицю', true);
  result.hidden = true;
});

setupCombobox(settlement, $('settlement-options'), async (query) => [{ value: 'UA68060330010023704', katottg: 'UA68060330010023704', label: 'м. Шепетівка' }].filter((item) => item.label.toLocaleLowerCase('uk').includes(query)), async (item) => {
  selectedSettlement = item;
  liveStreets = snapshot?.streets || [];
  selectedStreet = null;
  resetInput(street, $('street-options'), 'Введіть вулицю', false);
  resetInput(house, $('house-options'), 'Спочатку оберіть вулицю', true);
  result.hidden = true;
});

setupCombobox(street, $('street-options'), streetItems, async (item) => {
  selectedStreet = item.value;
  selectedStreetLabel = item.label;
  liveHouses = (snapshot?.houses?.[selectedStreet] || []).map((value) => ({ value, label: value }));
  resetInput(house, $('house-options'), 'Введіть номер', false);
  result.hidden = true;
});

setupCombobox(house, $('house-options'), houseItems, (item) => { house.value = item.label; showSelectedAddress(item.value); });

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

loadSnapshot().then(() => {
  region.value = regions[0].label;
  selectedSettlement = { value: 'UA68060330010023704', katottg: 'UA68060330010023704', label: 'м. Шепетівка' };
  liveStreets = snapshot.streets || [];
  resetInput(settlement, $('settlement-options'), 'Введіть місто', false);
}).catch(() => {
  $('form-error').textContent = 'Дані тимчасово недоступні. Спробуйте оновити сторінку.';
  $('form-error').hidden = false;
});

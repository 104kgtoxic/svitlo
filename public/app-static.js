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

function hourlyCells(schedule) {
  const values = Array.isArray(schedule?.today) ? schedule.today : [];
  const possible = Array.isArray(schedule?.today_possible) ? schedule.today_possible : [];
  return Array.from({ length: 24 }, (_, hour) => {
    const off = values[hour] === 1 || values[hour] === 2 || values[hour] === 3;
    const maybe = !off && (possible[hour] === 1 || possible[hour] === 2 || possible[hour] === 3);
    const kind = off ? 'off' : (maybe ? 'possible' : 'on');
    const label = `${String(hour).padStart(2, '0')}:00–${String((hour + 1) % 24).padStart(2, '0')}:00`;
    const status = off ? 'Відключення' : (maybe ? 'Можливе відключення' : 'Є електроенергія');
    const icon = off ? '×' : (maybe ? '!' : '✓');
    return `<div class="hour-cell ${kind}" aria-label="${esc(`${label}: ${status}`)}"><span class="hour-label">${esc(label)}</span><strong class="hour-icon" aria-hidden="true">${icon}</strong><span class="hour-status">${esc(status)}</span></div>`;
  }).join('');
}

function renderSchedule(queue) {
  const schedule = currentSchedule(queue);
  const content = schedule && Array.isArray(schedule.today) && schedule.today.length
    ? `<div class="hourly-legend"><span><i class="legend-swatch on"></i>Є електроенергія</span><span><i class="legend-swatch off"></i>Відключення</span><span><i class="legend-swatch possible"></i>Можливе</span></div><div class="hourly-scroll" tabindex="0" aria-label="Погодинний графік, прокрутіть горизонтально на вузькому екрані"><div class="hourly-list">${hourlyCells(schedule)}</div></div>`
    : `<span class="schedule-empty">Графік ще не опубліковано</span>`;
  return `<div class="hourly-block"><div class="hourly-heading"><strong>Черга ${esc(queue)}</strong><span>погодинний графік</span></div>${content}</div>`;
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
  const panelId = `provider-panel-${index}`;
  const items = group.items;
  const queues = items.map((item) => `<div class="queue-item primary"><div class="queue-topline"><span class="queue-label">Черга</span><span class="provider-source">${esc(providerLabel(item))}</span></div><strong class="queue-number">${esc(item.queue)}</strong></div>`).join('');
  return `<section class="provider-panel ${index === 0 ? 'is-open' : ''}">
    <button class="provider-toggle" type="button" aria-expanded="${index === 0}" aria-controls="${panelId}">
      <span class="provider-toggle-copy"><span class="queue-label">Надавач послуг</span><strong>${esc(group.name)}</strong></span>
      <span class="provider-chevron" aria-hidden="true">⌄</span>
    </button>
    <div class="provider-panel-body" id="${panelId}" ${index === 0 ? '' : 'hidden'}>
      <div class="queue-grid">${queues}</div>
      <div class="schedule-intro"><strong>Погодинний графік на ${date}</strong><span>24 години</span></div>
      ${items.map((item) => renderSchedule(item.queue)).join('')}
    </div>
  </section>`;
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
  $('result-body').innerHTML = `${missing}${providers.map((group, index) => renderProviderGroup(group, index, date)).join('')}`;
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
  const assignments = snapshot?.assignments?.[`${selectedStreet}|${houseValue}`] || [];
  renderResult(assignments, addressLabel);
  result.hidden = false;
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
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

loadSnapshot().then(() => {
  region.value = regions[0].label;
  resetInput(settlement, $('settlement-options'), 'Введіть населений пункт', false);
}).catch(() => {
  $('form-error').textContent = 'Дані тимчасово недоступні. Спробуйте оновити сторінку.';
  $('form-error').hidden = false;
});

const $ = (id) => document.getElementById(id);
const SYNC_URL = 'https://svitlo-sync.toxicz1993.workers.dev';
const KEY = 'svitlo-order';
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  drop(key) { try { localStorage.removeItem(key); } catch {} },
};
try {
  document.documentElement.dataset.theme = localStorage.getItem('svitlo-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
} catch {}

const saved = store.get('svitlo-addresses')?.list || [];
let order = store.get(KEY); // { id, way }: щоб код не загубився, якщо сторінку закрили

async function call(action, body) {
  const response = await fetch(SYNC_URL + '/pay/' + action, body ? { method: 'POST', body: JSON.stringify(body) } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  if (data.test) $('test-note').hidden = false;
  return data;
}
function show(name) {
  for (const id of ['order', 'checkout', 'done']) $(id).hidden = id !== name;
  window.scrollTo(0, 0);
}
function fail(text) { $('error').textContent = text; $('error').hidden = !text; }

const way = () => document.querySelector('[name="way"]:checked').value;
function showContact() {
  const phone = way() === 'phone';
  $('contact-row').hidden = way() === 'none';
  $('contact-title').textContent = phone ? 'Номер, на якому у вас Telegram' : 'Електронна пошта';
  Object.assign($('contact'), { type: phone ? 'tel' : 'email', inputMode: phone ? 'tel' : 'email', autocomplete: phone ? 'tel' : 'email', placeholder: phone ? '067 123 45 67' : 'name@example.com' });
  fail('');
}
// Суцільний номер телефон сприймає як одне слово й ставить курсор лише в кінець. Після введення ділимо його на групи,
// щоб можна було торкнутися потрібних цифр. Під час набору нічого не змінюємо, щоб курсор не стрибав.
$('contact').addEventListener('blur', () => {
  if (way() !== 'phone') return;
  const local = $('contact').value.replace(/\D/g, '').match(/^(38)?(0\d{2})(\d{3})(\d{2})(\d{2})$/);
  if (local) $('contact').value = (local[1] ? '+38 ' : '') + local.slice(2).join(' ');
});
document.querySelectorAll('[name="way"]').forEach((input) => input.addEventListener('change', () => { $('contact').value = ''; showContact(); }));

const plan = () => document.querySelector('[name="months"]:checked');
function showPlan() {
  const months = Number(plan().value), price = plan().dataset.price;
  const every = { 1: 'щомісяця', 3: 'кожні 3 місяці', 6: 'кожні 6 місяців', 12: 'щороку' }[months];
  $('pay').textContent = 'Сплатити ' + price + ' грн';
  $('auto-note').textContent = $('auto').checked ? price + ' грн ' + every + '. Вимкнути можна будь-коли в боті.' : 'Якщо не вмикати, оплата буде одна.';
}
document.querySelectorAll('[name="months"], #auto').forEach((input) => input.addEventListener('change', showPlan));

$('order').addEventListener('submit', async (event) => {
  event.preventDefault();
  fail('');
  const button = $('order').querySelector('.primary-button');
  button.disabled = true;
  try {
    const { id } = await call('new', { way: way(), contact: $('contact').value, months: Number(plan().value), auto: $('auto').checked });
    order = { id, way: way() };
    store.set(KEY, order);
    show('checkout');
  } catch (error) {
    fail(error.message === 'contact' ? (way() === 'phone' ? 'Перевірте номер телефону, наприклад 067 123 45 67.' : 'Перевірте адресу пошти.')
      : error.message === 'not_ready' ? 'Оплата ще не працює.' : 'Не вдалося почати оплату. Спробуйте ще раз за хвилину.');
    if (error.message === 'contact') $('contact').focus();
  } finally { button.disabled = false; }
});

$('confirm').addEventListener('click', async () => {
  try { done(await call('test', { id: order.id })); } catch { show('order'); fail('Оплата не пройшла. Спробуйте ще раз.'); }
});
$('cancel').addEventListener('click', () => { store.drop(KEY); show('order'); });
$('again').addEventListener('click', () => { store.drop(KEY); show('order'); });

function done({ code, until, auto, test }) {
  const date = (options) => new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', ...options }).format(new Date(until)), year = new Date(until).getFullYear();
  $('until').textContent = date({ day: 'numeric', month: 'long' }) + (year === new Date().getFullYear() ? '' : ' ' + year + ' року') + (auto ? ', далі поновиться автоматично' : '');
  $('code').textContent = code.slice(0, 5) + '-' + code.slice(5);
  const start = ['p_' + code, ...new Set(saved.flatMap((item) => item.codes || []))];
  while (start.join('_').length > 64) start.pop();
  const app = 'tg://resolve?domain=svitlo_yh_bot&start=' + start.join('_');
  const desktop = matchMedia('(hover: hover) and (pointer: fine)').matches;
  $('activate').href = desktop ? app : 'https://t.me/svitlo_yh_bot?start=' + start.join('_');
  $('web').href = 'https://web.telegram.org/k/#?tgaddr=' + encodeURIComponent(app);
  $('web-row').hidden = !desktop;
  $('later').textContent = order.way === 'phone' ? 'Якщо кнопка не спрацює, відкрийте бота @svitlo_yh_bot, натисніть «Активувати за номером або кодом», а потім «Поділитися номером».'
    : 'Якщо кнопка не спрацює, надішліть цей код боту @svitlo_yh_bot.' + (order.way === 'email' ? (test ? ' У тестовому режимі лист не надсилаємо.' : ' Він також прийде вам на пошту.') : '') + (order.way === 'none' ? ' Збережіть код: без контактів відновити його не вийде.' : '');
  show('done');
}
// Бот має знати графік черги Укрзалізниці ще до активації.
$('activate').addEventListener('click', () => {
  saved.filter((item) => item.uzPlace).forEach((item) => { fetch(SYNC_URL + '/uz/search?' + new URLSearchParams({ ...item.uzPlace, bot: 1 }), { keepalive: true }).catch(() => {}); });
});
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('code').textContent); $('copy').textContent = 'Скопійовано'; } catch { getSelection().selectAllChildren($('code')); }
});

showContact();
showPlan();
if (order?.id) call('status?id=' + encodeURIComponent(order.id)).then((data) => { if (data.paid) done(data); else store.drop(KEY); }).catch(() => {});

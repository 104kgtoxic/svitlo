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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ad-contact') return adContact(request, env);
    if (url.pathname === '/api/reminder.ics') return reminder(url);
    return env.ASSETS.fetch(request);
  },
};

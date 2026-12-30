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

async function sendAdContact(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!env.SVITLO_TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'telegram_not_configured' }, 503);

  let body;
  try { body = await request.json(); } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const name = clean(body.name, 120);
  const contact = clean(body.contact, 160);
  const message = clean(body.message, 1000);
  const address = clean(body.address, 240);
  if (!name || !contact) return json({ ok: false, error: 'name_and_contact_required' }, 400);

  const text = [
    '📣 Нова заявка на рекламу зі svitlo.yh-ua.com',
    '',
    `Ім’я: ${name}`,
    `Контакт: ${contact}`,
    message ? `Повідомлення: ${message}` : '',
    address ? `Адреса на момент заявки: ${address}` : '',
    `Час: ${new Intl.DateTimeFormat('uk-UA', { timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short' }).format(new Date())}`,
  ].filter(Boolean).join('\n');

  const telegram = await fetch(`https://api.telegram.org/bot${env.SVITLO_TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, message_thread_id: TELEGRAM_THREAD_ID, text, disable_web_page_preview: true }),
  });
  if (!telegram.ok) return json({ ok: false, error: 'telegram_send_failed' }, 502);
  const result = await telegram.json();
  return result.ok ? json({ ok: true }) : json({ ok: false, error: 'telegram_send_failed' }, 502);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/ad-contact') return sendAdContact(request, env);
    return env.ASSETS.fetch(request);
  }
};

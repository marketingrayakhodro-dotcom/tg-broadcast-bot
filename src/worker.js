// ربات تلگرام «ارسال همگانی» با پیش‌نمایش و تأیید — کلادفلر ورکرز
// Secretها: BOT_TOKEN، ADMIN_ID، WEBHOOK_SECRET
// KV binding: SUBS

const DRAFT_TTL = 86400;
const NL = String.fromCharCode(10);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/setwebhook') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const res = await setWebhook(env, url.origin + '/webhook/' + env.WEBHOOK_SECRET);
      return json(res);
    }

    if (request.method === 'GET') return new Response('bot is running');
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    if (env.WEBHOOK_SECRET && url.pathname !== '/webhook/' + env.WEBHOOK_SECRET) {
      return new Response('not found', { status: 404 });
    }

    let update;
    try {
      update = await request.json();
    } catch (e) {
      return new Response('bad request', { status: 400 });
    }

    ctx.waitUntil(ensureWebhook(env, url).catch(function (e) { console.error('ensureWebhook', e); }));
    ctx.waitUntil(handleUpdate(update, env).catch(function (e) { console.error('handleUpdate', e); }));
    return new Response('ok');
  }
};

function setWebhook(env, hookUrl) {
  return tg(env, 'setWebhook', { url: hookUrl, allowed_updates: ['message', 'callback_query'] });
}

// یک بار وبهوک را با allowed_updates کامل ثبت می‌کند تا دکمه‌های تأیید کار کنند
async function ensureWebhook(env, url) {
  const flag = await env.SUBS.get('cfg:webhook_v2');
  if (flag) return;
  const res = await setWebhook(env, url.origin + url.pathname);
  if (res && res.ok) await env.SUBS.put('cfg:webhook_v2', '1');
}

async function handleUpdate(update, env) {
  if (update.callback_query) return handleCallback(update.callback_query, env);

  const msg = update.message || update.edited_message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return;

  const chatId = msg.chat.id;
  const from = msg.from || {};
  const text = (msg.text || '').trim();
  const isAdmin = String(from.id) === String(env.ADMIN_ID);

  if (text.indexOf('/start') === 0) {
    await saveSubscriber(env, chatId, from);
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: 'سلام 👋' + NL + 'ثبت شدید. از این به بعد پیام‌های ما رو همین‌جا دریافت می‌کنید.'
    });
  }

  if (text.indexOf('/stop') === 0) {
    await env.SUBS.delete('u:' + chatId);
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'لغو شد. هر وقت خواستید با /start دوباره عضو بشید.' });
  }

  if (!isAdmin) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'این ربات فقط پیام‌های مدیر را منتشر می‌کند.' });
  }

  if (text.indexOf('/stats') === 0) {
    const n = await countSubscribers(env);
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'تعداد مشترکین: ' + n });
  }

  if (text.indexOf('/help') === 0) {
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: 'هر پیامی بفرستید (متن، عکس، ویدیو، فایل، فوروارد…) اول به‌عنوان پیش‌نمایش برمی‌گردد و بعد از تأیید شما برای همهٔ مشترکین ارسال می‌شود.' + NL + NL + '/stats آمار مشترکین' + NL + '/cancel لغو پیش‌نویس فعلی'
    });
  }

  if (text.indexOf('/cancel') === 0) {
    const token = await env.SUBS.get('draftadmin:' + chatId);
    if (token) {
      await env.SUBS.delete('draft:' + token);
      await env.SUBS.delete('draftadmin:' + chatId);
    }
    return tg(env, 'sendMessage', { chat_id: chatId, text: '🗑 پیش‌نویس پاک شد. هیچ پیامی ارسال نشد.' });
  }

  return createDraft(env, msg);
}

async function createDraft(env, msg) {
  const chatId = msg.chat.id;

  const prev = await env.SUBS.get('draftadmin:' + chatId);
  if (prev) {
    await env.SUBS.delete('draft:' + prev);
    await env.SUBS.delete('draftadmin:' + chatId);
  }

  const token = randomToken();
  const draft = {
    from_chat_id: msg.chat.id,
    message_id: msg.message_id,
    text: msg.text || null,
    created_at: new Date().toISOString()
  };

  await env.SUBS.put('draft:' + token, JSON.stringify(draft), { expirationTtl: DRAFT_TTL });
  await env.SUBS.put('draftadmin:' + chatId, token, { expirationTtl: DRAFT_TTL });

  const count = await countSubscribers(env);
  const preview = await copyMessage(env, chatId, draft);

  if (!preview.ok) {
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: '⚠️ پیش‌نمایش ساخته نشد: ' + (preview.description || 'خطای ناشناخته') + NL + 'هیچ پیامی ارسال نشد.'
    });
  }

  return tg(env, 'sendMessage', {
    chat_id: chatId,
    text: '👀 این همون پیامیه که می‌ره. مقصد: ' + count + ' نفر.' + NL + 'تأیید می‌کنید؟',
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ ارسال', callback_data: 'ok:' + token },
        { text: '❌ لغو', callback_data: 'no:' + token }
      ]]
    }
  });
}

async function handleCallback(cq, env) {
  const fromId = String((cq.from && cq.from.id) || '');

  if (fromId !== String(env.ADMIN_ID)) {
    return tg(env, 'answerCallbackQuery', {
      callback_query_id: cq.id,
      text: 'فقط مدیر می‌تونه تأیید کنه.',
      show_alert: true
    });
  }

  const bits = String(cq.data || '').split(':');
  const action = bits[0];
  const token = bits[1] || '';

  if (action === 'no') {
    await env.SUBS.delete('draft:' + token);
    await env.SUBS.delete('draftadmin:' + fromId);
    await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'لغو شد.' });
    return editControl(env, cq, '❌ لغو شد — هیچ پیامی ارسال نشد.');
  }

  if (action !== 'ok') {
    return tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });
  }

  const raw = await env.SUBS.get('draft:' + token);
  if (!raw) {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'این پیش‌نویس منقضی شده.', show_alert: true });
    return editControl(env, cq, '⌛️ پیش‌نویس منقضی شده — دوباره پیام رو بفرستید.');
  }

  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'در حال ارسال…' });
  await editControl(env, cq, '⏳ در حال ارسال…');

  const draft = JSON.parse(raw);
  const result = await broadcast(env, draft);

  await env.SUBS.delete('draft:' + token);
  await env.SUBS.delete('draftadmin:' + fromId);

  return editControl(env, cq, '📤 ارسال شد' + NL + '✅ موفق: ' + result.sent + NL + '🚫 بلاک/حذف: ' + result.removed + NL + '⚠️ خطا: ' + result.failed);
}

async function editControl(env, cq, text) {
  const m = cq.message;
  if (!m) return;
  const r = await tg(env, 'editMessageText', {
    chat_id: m.chat.id,
    message_id: m.message_id,
    text: text,
    reply_markup: { inline_keyboard: [] }
  });
  if (!r.ok) return tg(env, 'sendMessage', { chat_id: m.chat.id, text: text });
  return r;
}

function randomToken() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

async function saveSubscriber(env, chatId, from) {
  await env.SUBS.put(
    'u:' + chatId,
    JSON.stringify({
      id: chatId,
      username: from.username || null,
      first_name: from.first_name || null,
      joined_at: new Date().toISOString()
    })
  );
}

async function listSubscribers(env) {
  const keys = [];
  let cursor;
  do {
    const page = await env.SUBS.list({ prefix: 'u:', cursor: cursor });
    keys.push.apply(keys, page.keys.map(function (k) { return k.name; }));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return keys;
}

async function countSubscribers(env) {
  return (await listSubscribers(env)).length;
}

async function broadcast(env, draft) {
  const keys = await listSubscribers(env);
  let sent = 0;
  let removed = 0;
  let failed = 0;

  for (const key of keys) {
    const chatId = key.slice(2);
    const res = await copyMessage(env, chatId, draft);

    if (res.ok) {
      sent++;
    } else if (res.error_code === 403) {
      await env.SUBS.delete(key);
      removed++;
    } else if (res.error_code === 429) {
      const wait = (res.parameters && res.parameters.retry_after ? res.parameters.retry_after : 3) * 1000;
      await sleep(wait);
      const retry = await copyMessage(env, chatId, draft);
      if (retry.ok) sent++;
      else failed++;
    } else {
      failed++;
    }

    await sleep(50);
  }

  return { sent: sent, removed: removed, failed: failed };
}

async function copyMessage(env, chatId, draft) {
  const r = await tg(env, 'copyMessage', {
    chat_id: chatId,
    from_chat_id: draft.from_chat_id,
    message_id: draft.message_id
  });
  if (r.ok) return r;

  if (draft.text) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: draft.text, disable_web_page_preview: true });
  }
  return r;
}

async function tg(env, method, payload) {
  const res = await fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  try {
    return await res.json();
  } catch (e) {
    return { ok: false, error_code: res.status, description: 'invalid response' };
  }
}

function json(obj) {
  return new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } });
}

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

// ربات تلگرام «ارسال همگانی» — کلادفلر ورکرز
// Secretها: BOT_TOKEN، ADMIN_ID، WEBHOOK_SECRET
// KV binding: SUBS

const DRAFT_TTL = 86400;
const WIZ_TTL = 3600;
const NL = String.fromCharCode(10);
const HOOK_FLAG = 'cfg:webhook_v3';

const FOOTER = [
  'اعلام قیمت و تماس:',
  '.',
  'خانم سهیل:',
  '+989367216605',
  '.',
  '.',
  '<b>رایـا خـودرو</b>',
  'اعتمـــاد ارزشمـــند اســـت',
  'rayakhodro.com'
].join(NL);

const URGENCY = ['فوری', 'خیلی فوری', 'تحویل فردا'];

const FIELDS = [
  { key: 'name', label: 'نام خودرو' },
  { key: 'model', label: 'مدل خودرو' },
  { key: 'color', label: 'رنگ خودرو' }
];

const START_KEYBOARD = {
  inline_keyboard: [[{ text: '🚗 شروع', callback_data: 'wiz:start' }]]
};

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

/* ---------- telegram ---------- */

async function tg(env, method, payload) {
  const res = await fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  try {
    return await res.json();
  } catch (e) {
    return { ok: false, description: 'bad response' };
  }
}

function setWebhook(env, hookUrl) {
  return tg(env, 'setWebhook', { url: hookUrl, allowed_updates: ['message', 'callback_query'] });
}

async function ensureWebhook(env, url) {
  const flag = await env.SUBS.get(HOOK_FLAG);
  if (flag) return;
  const res = await setWebhook(env, url.origin + url.pathname);
  if (res && res.ok) await env.SUBS.put(HOOK_FLAG, '1');
}

function copyMessage(env, toChatId, draft) {
  return tg(env, 'copyMessage', {
    chat_id: toChatId,
    from_chat_id: draft.from_chat_id,
    message_id: draft.message_id
  });
}

function sendText(env, chatId, text) {
  return tg(env, 'sendMessage', {
    chat_id: chatId,
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  });
}

/* ---------- update router ---------- */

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
    if (isAdmin) {
      return tg(env, 'sendMessage', {
        chat_id: chatId,
        text: 'سلام 👋' + NL + 'برای ساخت پیام آماده خودرو دکمهٔ «شروع» رو بزنید.' + NL + NL + 'آمار مشترکین: /stats' + NL + 'راهنما: /help',
        reply_markup: START_KEYBOARD
      });
    }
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
      text: [
        'دکمهٔ «شروع» یا /new: ساخت پیام آماده خودرو (نام، مدل، رنگ، ضرورت خرید)',
        '/stats آمار مشترکین',
        '/cancel لغو فرم یا پیش‌نویس فعلی',
        '',
        'هر پیام آزاد (متن، عکس، فایل…) هم اول به‌عنوان پیش‌نمایش برمی‌گردد و بعد از تأیید ارسال می‌شود.'
      ].join(NL)
    });
  }

  if (text.indexOf('/cancel') === 0) {
    await clearWizard(env, chatId);
    await clearDraft(env, chatId);
    return tg(env, 'sendMessage', { chat_id: chatId, text: '🗑 لغو شد. هیچ پیامی ارسال نشد.' });
  }

  if (text.indexOf('/new') === 0) {
    return startWizard(env, chatId);
  }

  const wiz = await getWizard(env, chatId);
  if (wiz) return wizardInput(env, chatId, text, wiz);

  return createDraft(env, msg);
}

/* ---------- wizard ---------- */

function startWizard(env, chatId) {
  return clearDraft(env, chatId).then(function () {
    const wiz = { step: 0, data: {} };
    return saveWizard(env, chatId, wiz).then(function () {
      return askStep(env, chatId, wiz);
    });
  });
}

function getWizard(env, chatId) {
  return env.SUBS.get('wiz:' + chatId).then(function (raw) {
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  });
}

function saveWizard(env, chatId, wiz) {
  return env.SUBS.put('wiz:' + chatId, JSON.stringify(wiz), { expirationTtl: WIZ_TTL });
}

function clearWizard(env, chatId) {
  return env.SUBS.delete('wiz:' + chatId);
}

async function askStep(env, chatId, wiz) {
  if (wiz.step < FIELDS.length) {
    const f = FIELDS[wiz.step];
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: '📝 ' + f.label + ' رو بفرستید.' + NL + NL + 'مرحله ' + (wiz.step + 1) + ' از 4 — انصراف: /cancel'
    });
  }
  return tg(env, 'sendMessage', {
    chat_id: chatId,
    text: '⏳ میزان ضرورت در خرید رو انتخاب کنید:',
    reply_markup: {
      inline_keyboard: URGENCY.map(function (u, i) {
        return [{ text: u, callback_data: 'urg:' + i }];
      })
    }
  });
}

async function wizardInput(env, chatId, text, wiz) {
  if (!text) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'فقط متن قبول می‌کنم. دوباره بفرستید یا /cancel.' });
  }
  const f = FIELDS[wiz.step];
  if (!f) return askStep(env, chatId, wiz);
  wiz.data[f.key] = text.slice(0, 120);
  wiz.step = wiz.step + 1;
  await saveWizard(env, chatId, wiz);
  return askStep(env, chatId, wiz);
}

/* ---------- message builder ---------- */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildMessage(d, urgency) {
  return [
    '🔴 خریدار  خودروی',
    'نام خودرو: <b>' + esc(d.name) + '</b>',
    'مدل خودرو: <b>' + esc(d.model) + '</b>',
    'رنگ خودرو: <b>' + esc(d.color) + '</b>',
    '<b>' + esc(urgency) + '</b>',
    '',
    FOOTER
  ].join(NL);
}

/* ---------- drafts ---------- */

async function createTextDraft(env, chatId, body) {
  await clearDraft(env, chatId);

  const token = randomToken();
  await env.SUBS.put('draft:' + token, JSON.stringify({ type: 'text', text: body, created_at: new Date().toISOString() }), { expirationTtl: DRAFT_TTL });
  await env.SUBS.put('draftadmin:' + chatId, token, { expirationTtl: DRAFT_TTL });

  const count = await countSubscribers(env);
  const preview = await sendText(env, chatId, body);

  if (!preview.ok) {
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: '⚠️ پیش‌نمایش ساخته نشد: ' + (preview.description || 'خطای ناشناخته') + NL + 'هیچ پیامی ارسال نشد.'
    });
  }

  return tg(env, 'sendMessage', {
    chat_id: chatId,
    text: '👀 پیش‌نمایش بالا. مقصد: ' + count + ' نفر.' + NL + 'تأیید می‌کنید؟',
    reply_markup: {
      inline_keyboard: [[
        { text: '✅ ارسال', callback_data: 'ok:' + token },
        { text: '❌ لغو', callback_data: 'no:' + token }
      ]]
    }
  });
}

async function createDraft(env, msg) {
  const chatId = msg.chat.id;
  await clearDraft(env, chatId);

  const token = randomToken();
  const draft = {
    type: 'copy',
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

function clearDraft(env, chatId) {
  return env.SUBS.get('draftadmin:' + chatId).then(function (token) {
    if (!token) return null;
    return env.SUBS.delete('draft:' + token).then(function () {
      return env.SUBS.delete('draftadmin:' + chatId);
    });
  });
}

/* ---------- callbacks ---------- */

async function handleCallback(cq, env) {
  const chatId = cq.message && cq.message.chat ? cq.message.chat.id : null;
  const userId = cq.from ? cq.from.id : null;
  const data = cq.data || '';

  await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id });

  if (!chatId) return;

  if (String(userId) !== String(env.ADMIN_ID)) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'این ربات فقط پیام‌های مدیر را منتشر می‌کند.' });
  }

  if (data === 'wiz:start') {
    return startWizard(env, chatId);
  }

  if (data.indexOf('urg:') === 0) {
    const urgency = URGENCY[Number(data.slice(4))];
    const wiz = await getWizard(env, chatId);
    if (!wiz || !urgency) {
      return tg(env, 'sendMessage', { chat_id: chatId, text: 'فرم منقضی شده. دکمهٔ «شروع» رو بزنید.' });
    }
    await clearWizard(env, chatId);
    return createTextDraft(env, chatId, buildMessage(wiz.data, urgency));
  }

  if (data.indexOf('ok:') === 0) {
    const token = data.slice(3);
    const owner = await env.SUBS.get('draftadmin:' + chatId);
    if (owner !== token) {
      return tg(env, 'sendMessage', { chat_id: chatId, text: 'این پیش‌نویس معتبر نیست یا منقضی شده.' });
    }
    const raw = await env.SUBS.get('draft:' + token);
    if (!raw) {
      return tg(env, 'sendMessage', { chat_id: chatId, text: 'پیش‌نویس پیدا نشد. دوباره بسازید.' });
    }

    let draft;
    try { draft = JSON.parse(raw); } catch (e) { draft = null; }
    if (!draft) {
      return tg(env, 'sendMessage', { chat_id: chatId, text: 'پیش‌نویس خراب است. دوباره بسازید.' });
    }

    const total = await countSubscribers(env);
    await tg(env, 'sendMessage', { chat_id: chatId, text: '⏳ در حال ارسال به ' + total + ' نفر…' });

    const r = await broadcast(env, draft);

    await env.SUBS.delete('draft:' + token);
    await env.SUBS.delete('draftadmin:' + chatId);

    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: '✅ ارسال تمام شد.' + NL + 'موفق: ' + r.sent + NL + 'ناموفق: ' + r.failed + NL + 'حذف‌شده (بلاک): ' + r.removed
    });
  }

  if (data.indexOf('no:') === 0) {
    const token = data.slice(3);
    await env.SUBS.delete('draft:' + token);
    await env.SUBS.delete('draftadmin:' + chatId);
    return tg(env, 'sendMessage', { chat_id: chatId, text: '🗑 لغو شد. هیچ پیامی ارسال نشد.' });
  }
}

/* ---------- broadcast ---------- */

function sleep(ms) {
  return new Promise(function (r) { setTimeout(r, ms); });
}

async function broadcast(env, draft) {
  const ids = await listSubscribers(env);
  let sent = 0;
  let failed = 0;
  let removed = 0;

  for (let i = 0; i < ids.length; i++) {
    const chatId = ids[i];
    let res = await deliver(env, chatId, draft);

    if (res && res.ok) {
      sent++;
    } else if (res && res.error_code === 429) {
      const wait = ((res.parameters && res.parameters.retry_after) || 3) * 1000;
      await sleep(Math.min(wait, 10000));
      res = await deliver(env, chatId, draft);
      if (res && res.ok) sent++;
      else failed++;
    } else if (res && res.error_code === 403) {
      await env.SUBS.delete('u:' + chatId);
      removed++;
    } else {
      failed++;
    }

    await sleep(50);
  }

  return { sent: sent, failed: failed, removed: removed, total: ids.length };
}

function deliver(env, chatId, draft) {
  if (draft.type === 'text') return sendText(env, chatId, draft.text);
  return copyMessage(env, chatId, draft);
}

/* ---------- storage ---------- */

function saveSubscriber(env, chatId, from) {
  return env.SUBS.put('u:' + chatId, JSON.stringify({
    id: chatId,
    username: from.username || null,
    first_name: from.first_name || null,
    joined_at: new Date().toISOString()
  }));
}

async function listSubscribers(env) {
  const out = [];
  let cursor = null;
  do {
    const page = await env.SUBS.list({ prefix: 'u:', cursor: cursor });
    for (let i = 0; i < page.keys.length; i++) {
      out.push(page.keys[i].name.slice(2));
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return out;
}

async function countSubscribers(env) {
  return (await listSubscribers(env)).length;
}

/* ---------- utils ---------- */

function randomToken() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, '0');
  }
  return s;
}

function json(obj) {
  return new Response(JSON.stringify(obj), {
    headers: { 'content-type': 'application/json; charset=utf-8' }
  });
}

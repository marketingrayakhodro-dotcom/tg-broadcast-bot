// ربات تلگرام «ارسال همگانی» — کلادفلر ورکرز
// Secretها: BOT_TOKEN، ADMIN_ID، WEBHOOK_SECRET
// KV binding: SUBS

const DRAFT_TTL = 86400;
const WIZ_TTL = 3600;
const NL = String.fromCharCode(10);

const FOOTER = [
  'اعلام قیمت و تماس:',
  '.',
  'خانم سهیل:',
  '+989367216605',
  '.',
  '.',
  'رایـا خـودرو',
  'اعتمـــاد ارزشمـــند اســـت',
  'rayakhodro.com'
].join(NL);

const URGENCY = ['فوری', 'خیلی فوری', 'تحویل فردا'];

const FIELDS = [
  { key: 'name', label: 'نام خودرو' },
  { key: 'model', label: 'مدل خودرو' },
  { key: 'color', label: 'رنگ خودرو' }
];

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
    if (isAdmin) {
      return tg(env, 'sendMessage', {
        chat_id: chatId,
        text: 'سلام 👋' + NL + 'ساخت پیام آماده: /new' + NL + 'آمار مشترکین: /stats' + NL + 'راهنما: /help'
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
        '/new ساخت پیام آماده خودرو (نام، مدل، رنگ، ضرورت خرید)',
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
    await clearDraft(env, chatId);
    const wiz = { step: 0, data: {} };
    await saveWizard(env, chatId, wiz);
    return askStep(env, chatId, wiz);
  }

  const wiz = await getWizard(env, chatId);
  if (wiz) return wizardInput(env, chatId, text, wiz);

  return createDraft(env, msg);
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

function buildMessage(d, urgency) {
  return [
    'نام خودرو: ' + d.name,
    'مدل خودرو: ' + d.model,
    'رنگ خودرو: ' + d.color,
    'میزان ضرورت در خرید: ' + urgency,
    '',
    FOOTER
  ].join(NL);
}

async function createTextDraft(env, chatId, body) {
  await clearDraft(env, chatId);

  const token = randomToken();
  await env.SUBS.put('draft:' + token, JSON.stringify({ type: 'text', text: body, created_at: new Date().toISOString() }), { expirationTtl: DRAFT_TTL });
  await env.SUBS.put('draftadmin:' + chatId, token, { expirationTtl: DRAFT_TTL });

  const count = await countSubscribers(env);
  const preview = await tg(env, 'sendMessage', { chat_id: chatId, text: body });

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

async function clearDraft(env, chatId) {
  const prev = await env.SUBS.get('draftadmin:' + chatId);
  if (!prev) return;
  await env.SUBS.delete('draft:' + prev);
  await env.SUBS.delete('draftadmin:' + chatId);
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

  if (action === 'urg') {
    const idx = parseInt(bits[1], 10);
    const wiz = await getWizard(env, fromId);
    if (!wiz || wiz.step < FIELDS.length || !URGENCY[idx]) {
      await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'این فرم منقضی شده. با /new شروع کنید.', show_alert: true });
      return;
    }
    await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'در حال ساخت پیش‌نمایش…' });
    if (cq.message) {
      await tg(env, 'editMessageText', {
        chat_id: cq.message.chat.id,
        message_id: cq.message.message_id,
        text: '⏳ ضرورت خرید: ' + URGENCY[idx],
        reply_markup: { inline_keyboard: [] }
      });
    }
    await clearWizard(env, fromId);
    return createTextDraft(env, fromId, buildMessage(wiz.data, URGENCY[idx]));
  }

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

function tg(env, method, payload) {
  return fetch('https://api.telegram.org/bot' + env.BOT_TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  }).then(function (r) { return r.json(); }).catch(function (e) { return { ok: false, description: String(e) }; });
}

function copyMessage(env, chatId, draft) {
  return tg(env, 'copyMessage', { chat_id: chatId, from_chat_id: draft.from_chat_id, message_id: draft.message_id });
}

function json(obj) {
  return new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json; charset=utf-8' } });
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
    const res = draft.type === 'text'
      ? await tg(env, 'sendMessage', { chat_id: chatId, text: draft.text })
      : await copyMessage(env, chatId, draft);

    if (res.ok) { sent++; continue; }

    const desc = String(res.description || '');
    if (res.error_code === 403 || desc.indexOf('blocked') >= 0 || desc.indexOf('chat not found') >= 0 || desc.indexOf('deactivated') >= 0) {
      await env.SUBS.delete(key);
      removed++;
    } else {
      failed++;
    }
  }

  return { sent: sent, removed: removed, failed: failed };
}

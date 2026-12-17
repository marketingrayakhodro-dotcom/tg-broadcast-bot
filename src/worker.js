// ربات تلگرام «ارسال همگانی» روی کلادفلر ورکرز
// هر کسی ربات را /start کند ذخیره می‌شود؛ هر پیامی که ادمین بفرستد برای همه ارسال می‌شود.
//
// Secretها (از طریق wrangler secret put یا داشبورد):
//   BOT_TOKEN      توکن ربات از @BotFather
//   ADMIN_ID       آیدی عددی خودتان (از @userinfobot)
//   WEBHOOK_SECRET (اختیاری) بخش مخفی مسیر وبهوک
// KV binding: SUBS

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // مسیر کمکی برای ثبت وبهوک: /setwebhook?key=<WEBHOOK_SECRET>
    if (request.method === 'GET' && url.pathname === '/setwebhook') {
      if (!env.WEBHOOK_SECRET || url.searchParams.get('key') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      const hookUrl = `${url.origin}/webhook/${env.WEBHOOK_SECRET}`;
      const res = await tg(env, 'setWebhook', { url: hookUrl, allowed_updates: ['message'] });
      return json(res);
    }

    if (request.method === 'GET') return new Response('bot is running');
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });

    // اگر WEBHOOK_SECRET تنظیم شده باشد، فقط همان مسیر پذیرفته می‌شود
    if (env.WEBHOOK_SECRET && url.pathname !== `/webhook/${env.WEBHOOK_SECRET}`) {
      return new Response('not found', { status: 404 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response('bad request', { status: 400 });
    }

    // تلگرام منتظر پاسخ نمی‌ماند؛ پردازش را جدا ادامه می‌دهیم
    ctx.waitUntil(handleUpdate(update, env).catch((e) => console.error('handleUpdate', e)));
    return new Response('ok');
  },
};

async function handleUpdate(update, env) {
  const msg = update.message || update.edited_message;
  if (!msg || !msg.chat || msg.chat.type !== 'private') return;

  const chatId = msg.chat.id;
  const from = msg.from || {};
  const text = (msg.text || '').trim();
  const isAdmin = String(from.id) === String(env.ADMIN_ID);

  if (text.startsWith('/start')) {
    await saveSubscriber(env, chatId, from);
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: 'سلام 👋\nثبت شدید. از این به بعد پیام‌های ما رو همین‌جا دریافت می‌کنید.',
    });
  }

  if (text.startsWith('/stop')) {
    await env.SUBS.delete(`u:${chatId}`);
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'لغو شد. هر وقت خواستید با /start دوباره عضو بشید.' });
  }

  if (!isAdmin) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: 'این ربات فقط پیام‌های مدیر را منتشر می‌کند.' });
  }

  if (text.startsWith('/stats')) {
    const n = await countSubscribers(env);
    return tg(env, 'sendMessage', { chat_id: chatId, text: `تعداد مشترکین: ${n}` });
  }

  if (text.startsWith('/help')) {
    return tg(env, 'sendMessage', {
      chat_id: chatId,
      text: 'هر پیامی بفرستید (متن، عکس، ویدیو، فایل، فوروارد…) برای همهٔ مشترکین ارسال می‌شود.\n/stats آمار مشترکین',
    });
  }

  // ادمین: هر پیام دیگری = ارسال همگانی
  const result = await broadcast(env, msg);
  await tg(env, 'sendMessage', {
    chat_id: chatId,
    text: `📤 ارسال شد\n✅ موفق: ${result.sent}\n🚫 بلاک/حذف: ${result.removed}\n⚠️ خطا: ${result.failed}`,
    reply_to_message_id: msg.message_id,
    allow_sending_without_reply: true,
  });
}

async function saveSubscriber(env, chatId, from) {
  await env.SUBS.put(
    `u:${chatId}`,
    JSON.stringify({
      id: chatId,
      username: from.username || null,
      first_name: from.first_name || null,
      joined_at: new Date().toISOString(),
    })
  );
}

async function listSubscribers(env) {
  const keys = [];
  let cursor;
  do {
    const page = await env.SUBS.list({ prefix: 'u:', cursor });
    keys.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return keys;
}

async function countSubscribers(env) {
  return (await listSubscribers(env)).length;
}

// کپی پیام ادمین برای هر مشترک (متن، عکس، ویدیو، فایل، آلبوم، فوروارد…)
async function broadcast(env, msg) {
  const keys = await listSubscribers(env);
  let sent = 0;
  let removed = 0;
  let failed = 0;

  for (const key of keys) {
    const chatId = key.slice(2);
    const res = await copyMessage(env, chatId, msg);

    if (res.ok) {
      sent++;
    } else if (res.error_code === 403) {
      // کاربر ربات را بلاک کرده یا چت را بسته
      await env.SUBS.delete(key);
      removed++;
    } else if (res.error_code === 429) {
      // محدودیت نرخ تلگرام؛ کمی صبر و یک بار تلاش مجدد
      const wait = (res.parameters && res.parameters.retry_after ? res.parameters.retry_after : 3) * 1000;
      await sleep(wait);
      const retry = await copyMessage(env, chatId, msg);
      if (retry.ok) sent++;
      else failed++;
    } else {
      failed++;
    }

    await sleep(50); // ~20 پیام بر ثانیه، زیر سقف تلگرام
  }

  return { sent, removed, failed };
}

async function copyMessage(env, chatId, msg) {
  const payload = {
    chat_id: chatId,
    from_chat_id: msg.chat.id,
    message_id: msg.message_id,
  };
  const r = await tg(env, 'copyMessage', payload);
  if (r.ok) return r;

  // اگر کپی نشد (مثلاً محتوای محافظت‌شده) متن را جدا می‌فرستیم
  if (msg.text) {
    return tg(env, 'sendMessage', { chat_id: chatId, text: msg.text, disable_web_page_preview: true });
  }
  return r;
}

async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  try {
    return await res.json();
  } catch {
    return { ok: false, error_code: res.status, description: 'invalid response' };
  }
}

function json(obj) {
  return new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

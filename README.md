# ربات تلگرام ارسال همگانی (Cloudflare Workers)

ربات تلگرامی که روی **Cloudflare Workers** اجرا می‌شود (بدون سرور). هر کسی ربات را `/start` کند در لیست مشترکین ذخیره می‌شود و هر پیامی که **ادمین** بفرستد، برای همهٔ مشترکین ارسال می‌شود.

## امکانات

- ثبت خودکار مشترک با `/start` و حذف با `/stop`
- ارسال هر نوع پیام از طرف ادمین: متن، عکس، ویدیو، فایل، فوروارد، آلبوم
- حذف خودکار مشترکینی که ربات را بلاک کرده‌اند (خطای 403)
- مدیریت محدودیت نرخ تلگرام (خطای 429 با retry)
- `/stats` برای دیدن تعداد مشترکین
- ذخیره‌سازی روی Cloudflare KV

## پیش‌نیازها

- حساب Cloudflare (همین حالا وصل است)
- توکن ربات از [@BotFather](https://t.me/BotFather)
- آیدی عددی خودتان از [@userinfobot](https://t.me/userinfobot)

## نصب

```bash
npm install -g wrangler
wrangler login

# ساخت KV (اگر از قبل ساخته نشده)
wrangler kv namespace create SUBS
# مقدار id را در wrangler.toml جای‌گذاری کنید

# تنظیم Secretها
wrangler secret put BOT_TOKEN
wrangler secret put ADMIN_ID
wrangler secret put WEBHOOK_SECRET   # یک رشتهٔ تصادفی

# انتشار
wrangler deploy
```

## اتصال وبهوک

بعد از deploy، آدرس ورکر را بگیرید (مثل `https://tg-broadcast-bot.<subdomain>.workers.dev`) و در مرورگر باز کنید:

```
https://tg-broadcast-bot.<subdomain>.workers.dev/setwebhook?key=<WEBHOOK_SECRET>
```

پاسخ `{"ok":true}` یعنی ربات آماده است. در تلگرام `/start` بزنید و بعد هر پیامی بفرستید.

## تنظیمات

| Secret | توضیح |
| --- | --- |
| `BOT_TOKEN` | توکن ربات از BotFather |
| `ADMIN_ID` | آیدی عددی ادمین (تنها کسی که می‌تواند ارسال همگانی کند) |
| `WEBHOOK_SECRET` | اختیاری؛ بخش مخفی مسیر وبهوک |

| Binding | نوع | توضیح |
| --- | --- | --- |
| `SUBS` | KV | لیست مشترکین |

## نکته‌های تلگرام

- ربات تا وقتی کسی به آن پیام نداده باشد نمی‌تواند به او پیام بدهد؛ پس فقط کاربرانی که `/start` کرده‌اند پیام می‌گیرند.
- سقف ارسال تلگرام حدود ۳۰ پیام در ثانیه است؛ کد با فاصلهٔ ۵۰ میلی‌ثانیه و retry روی 429 کار می‌کند.
- برای لیست‌های چندصدهزار نفره، ارسال را با Cloudflare Queues یا Cron به چند اجرا تقسیم کنید (محدودیت ۳۰ ثانیهٔ CPU هر اجرا).

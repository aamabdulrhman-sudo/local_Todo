const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const webpush = require('web-push');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT) || 3999;
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET || 'todo-office-secret-2026';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@mydo.aaam.sa';

app.set('trust proxy', 1);

// ---------- قاعدة البيانات ----------
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'office.db');
const db = new sqlite3.Database(DB_PATH);

// ---------- أدوات مساعدة ----------
const dbAll = (sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r))));
const dbGet = (sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => (e ? rej(e) : res(r))));
const dbRun = (sql, p = []) =>
  new Promise((res, rej) =>
    db.run(sql, p, function (e) {
      e ? rej(e) : res({ id: this.lastID, changes: this.changes });
    })
  );

async function initDb() {
  await dbRun(`CREATE TABLE IF NOT EXISTS users (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    username              TEXT UNIQUE NOT NULL,
    password_hash         TEXT NOT NULL,
    full_name             TEXT NOT NULL DEFAULT '',
    role                  TEXT NOT NULL DEFAULT 'user',
    whatsapp_phone        TEXT NOT NULL DEFAULT '',
    whatsapp_enabled      INTEGER NOT NULL DEFAULT 0,
    reminder_lead_minutes INTEGER NOT NULL DEFAULT 0,
    reminder_timezone     TEXT NOT NULL DEFAULT 'Asia/Riyadh',
    daily_digest_enabled  INTEGER NOT NULL DEFAULT 0,
    daily_digest_time     TEXT NOT NULL DEFAULT '09:00',
    last_digest_date      TEXT NOT NULL DEFAULT '',
    quiet_hours_enabled   INTEGER NOT NULL DEFAULT 0,
    quiet_start           TEXT NOT NULL DEFAULT '22:00',
    quiet_end             TEXT NOT NULL DEFAULT '07:00',
    notify_shared_tasks   INTEGER NOT NULL DEFAULT 1,
    created_at            TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS app_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS task_reminder_deliveries (
    task_id   INTEGER NOT NULL,
    user_id   INTEGER NOT NULL,
    remind_at TEXT NOT NULL,
    sent_at   TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (task_id, user_id, remind_at)
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS task_lists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'private',   -- private | public
    created_by INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS list_members (
    list_id   INTEGER NOT NULL,
    user_id   INTEGER NOT NULL,
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (list_id, user_id)
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id     INTEGER,                          -- NULL = مهمة شخصية
    owner_id    INTEGER NOT NULL,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'todo',     -- todo | in_progress | done
    priority    TEXT NOT NULL DEFAULT 'medium',   -- low | medium | high
    due_date    TEXT,
    remind_at   TEXT,                             -- وقت التذكير (ISO UTC)
    reminded    INTEGER NOT NULL DEFAULT 0,       -- 0 = لم يُرسل بعد | 1 = تم الإرسال
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    endpoint   TEXT UNIQUE NOT NULL,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  await dbRun(`CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    task_id    INTEGER,
    type       TEXT NOT NULL DEFAULT 'reminder',
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    is_read    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
}

// ترحيل قاعدة بيانات قديمة (إضافة الأعمدة الناقصة)
async function migrate() {
  const cols = (await dbAll('PRAGMA table_info(tasks)')).map((c) => c.name);
  if (!cols.includes('owner_id')) {
    await dbRun('ALTER TABLE tasks ADD COLUMN owner_id INTEGER');
    if (cols.includes('created_by'))
      await dbRun('UPDATE tasks SET owner_id = created_by WHERE owner_id IS NULL');
  }
  if (!cols.includes('list_id')) {
    await dbRun('ALTER TABLE tasks ADD COLUMN list_id INTEGER');
  }
  if (!cols.includes('remind_at')) {
    await dbRun('ALTER TABLE tasks ADD COLUMN remind_at TEXT');
  }
  if (!cols.includes('reminded')) {
    await dbRun('ALTER TABLE tasks ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0');
  }
  // إلغاء القوائم العامة نهائياً: تحويل أي قائمة عامة سابقة إلى خاصة وضمان عضوية مُنشئها
  await dbRun("UPDATE task_lists SET visibility = 'private' WHERE visibility != 'private'");
  await dbRun('INSERT OR IGNORE INTO list_members (list_id, user_id) SELECT id, created_by FROM task_lists');

  // إضافة أعمدة إعدادات الواتساب وأوقات التذكير للمستخدمين القدامى
  const userCols = (await dbAll('PRAGMA table_info(users)')).map((c) => c.name);
  const addUserCol = async (name, def) => {
    if (!userCols.includes(name)) await dbRun(`ALTER TABLE users ADD COLUMN ${name} ${def}`);
  };
  await addUserCol('whatsapp_phone', "TEXT NOT NULL DEFAULT ''");
  await addUserCol('whatsapp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  await addUserCol('reminder_lead_minutes', 'INTEGER NOT NULL DEFAULT 0');
  await addUserCol('reminder_timezone', "TEXT NOT NULL DEFAULT 'Asia/Riyadh'");
  await addUserCol('daily_digest_enabled', 'INTEGER NOT NULL DEFAULT 0');
  await addUserCol('daily_digest_time', "TEXT NOT NULL DEFAULT '09:00'");
  await addUserCol('last_digest_date', "TEXT NOT NULL DEFAULT ''");
  await addUserCol('quiet_hours_enabled', 'INTEGER NOT NULL DEFAULT 0');
  await addUserCol('quiet_start', "TEXT NOT NULL DEFAULT '22:00'");
  await addUserCol('quiet_end', "TEXT NOT NULL DEFAULT '07:00'");
  await addUserCol('notify_shared_tasks', 'INTEGER NOT NULL DEFAULT 1');
}

// ---------- إعداد Web Push (VAPID) ----------
let vapidKeys = null;

function setupWebPush() {
  try {
    if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
      vapidKeys = {
        publicKey: process.env.VAPID_PUBLIC_KEY,
        privateKey: process.env.VAPID_PRIVATE_KEY,
      };
    } else {
      const vapidFile = path.join(DATA_DIR, 'vapid.json');
      if (fs.existsSync(vapidFile)) {
        vapidKeys = JSON.parse(fs.readFileSync(vapidFile, 'utf8'));
      } else {
        vapidKeys = webpush.generateVAPIDKeys();
        fs.writeFileSync(vapidFile, JSON.stringify(vapidKeys, null, 2), 'utf8');
      }
    }
    webpush.setVapidDetails(VAPID_SUBJECT, vapidKeys.publicKey, vapidKeys.privateKey);
  } catch (e) {
    console.error('Web Push setup error:', e.message);
    vapidKeys = null;
  }
}

// ---------- البث المباشر للإشعارات (SSE) ----------
const sseClients = new Map(); // userId -> Set<res>

function pushSse(userId, event, data) {
  const set = sseClients.get(Number(userId));
  if (!set || !set.size) return;
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of set) {
    try {
      res.write(payload);
    } catch {
      set.delete(res);
    }
  }
}

// ---------- أدوات الواتساب وأوقات التذكير الخاصة بكل مستخدم ----------
const VALID_LEAD_MINUTES = [0, 5, 10, 15, 30, 60, 120, 180, 1440];

function normalizeWhatsAppPhone(raw) {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  // تحويل الرقم السعودي المحلي 05xxxxxxxx تلقائياً إلى 9665xxxxxxxx
  if (digits.length === 10 && digits.startsWith('05')) {
    digits = '966' + digits.slice(1);
  } else if (digits.length === 9 && digits.startsWith('5')) {
    digits = '966' + digits;
  }
  return digits;
}

function isValidTimeHHMM(val) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(val || ''));
}

function isValidTimeZone(tz) {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: String(tz) });
    return true;
  } catch {
    return false;
  }
}

function getLocalDateTimeParts(date, timeZone) {
  const tz = isValidTimeZone(timeZone) ? timeZone : 'Asia/Riyadh';
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  const hh = Number(parts.hour || 0);
  const mm = Number(parts.minute || 0);
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    timeStr: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    minutesOfDay: hh * 60 + mm,
  };
}

function toMinutesOfDay(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

function isInQuietHours(user, now = new Date()) {
  if (!user || !user.quiet_hours_enabled) return false;
  if (!isValidTimeHHMM(user.quiet_start) || !isValidTimeHHMM(user.quiet_end)) return false;
  const { minutesOfDay } = getLocalDateTimeParts(now, user.reminder_timezone);
  const start = toMinutesOfDay(user.quiet_start);
  const end = toMinutesOfDay(user.quiet_end);
  if (start === end) return false;
  if (start < end) {
    return minutesOfDay >= start && minutesOfDay < end;
  }
  // امتداد ليلي مثل 22:00 حتى 07:00
  return minutesOfDay >= start || minutesOfDay < end;
}

async function getWhatsAppConfig() {
  const rows = await dbAll("SELECT key, value FROM app_settings WHERE key LIKE 'whatsapp_%'");
  const map = {};
  for (const r of rows) map[r.key] = r.value;
  return {
    provider: map.whatsapp_provider || process.env.WHATSAPP_PROVIDER || 'none',
    apiUrl: map.whatsapp_api_url || process.env.WHATSAPP_API_URL || '',
    apiKey: map.whatsapp_api_key || process.env.WHATSAPP_API_KEY || '',
    session: map.whatsapp_session || process.env.WHATSAPP_SESSION || 'default',
    phoneNumberId: map.whatsapp_phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    templateName: map.whatsapp_template_name || process.env.WHATSAPP_TEMPLATE_NAME || '',
    templateLang: map.whatsapp_template_lang || process.env.WHATSAPP_TEMPLATE_LANG || 'ar',
  };
}

async function setAppSetting(key, value) {
  await dbRun(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    [key, String(value ?? '')]
  );
}

async function sendWhatsAppMessage(phone, text) {
  const cleanPhone = normalizeWhatsAppPhone(phone);
  if (!cleanPhone || cleanPhone.length < 9) {
    return { ok: false, reason: 'invalid_phone', error: 'رقم الواتساب غير صالح' };
  }
  const cfg = await getWhatsAppConfig();
  if (!cfg.provider || cfg.provider === 'none') {
    return { ok: false, reason: 'not_configured', error: 'بوابة الواتساب غير مُعدّة من قِبل المدير بعد' };
  }

  try {
    let url = '';
    let headers = { 'Content-Type': 'application/json' };
    let payload = {};

    if (cfg.provider === 'waha') {
      if (!cfg.apiUrl) return { ok: false, error: 'رابط WAHA غير محدد' };
      url = cfg.apiUrl.replace(/\/+$/, '') + '/api/sendText';
      if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
      payload = { session: cfg.session || 'default', chatId: `${cleanPhone}@c.us`, text };
    } else if (cfg.provider === 'evolution') {
      if (!cfg.apiUrl) return { ok: false, error: 'رابط Evolution API غير محدد' };
      const instance = encodeURIComponent(cfg.session || 'maktab');
      url = cfg.apiUrl.replace(/\/+$/, '') + `/message/sendText/${instance}`;
      if (cfg.apiKey) headers['apikey'] = cfg.apiKey;
      payload = { number: cleanPhone, text };
    } else if (cfg.provider === 'meta') {
      if (!cfg.phoneNumberId || !cfg.apiKey) {
        return { ok: false, error: 'معرّف الرقم أو رمز الوصول لـ Meta Cloud API ناقص' };
      }
      url = `https://graph.facebook.com/v21.0/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
      headers['Authorization'] = `Bearer ${cfg.apiKey}`;
      if (cfg.templateName) {
        payload = {
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'template',
          template: {
            name: cfg.templateName,
            language: { code: cfg.templateLang || 'ar' },
            components: [
              {
                type: 'body',
                parameters: [{ type: 'text', text: text.replace(/\n+/g, ' — ').slice(0, 900) }],
              },
            ],
          },
        };
      } else {
        payload = {
          messaging_product: 'whatsapp',
          to: cleanPhone,
          type: 'text',
          text: { body: text },
        };
      }
    } else if (cfg.provider === 'webhook') {
      if (!cfg.apiUrl) return { ok: false, error: 'رابط Webhook غير محدد' };
      url = cfg.apiUrl;
      if (cfg.apiKey) headers['Authorization'] = `Bearer ${cfg.apiKey}`;
      payload = { phone: cleanPhone, text, app: 'todo-office' };
    } else {
      return { ok: false, error: 'مزوّد واتساب غير معروف' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      return { ok: false, error: `رفضت بوابة الواتساب الطلب (${resp.status}) ${errText.slice(0, 120)}` };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `تعذر الاتصال ببوابة الواتساب: ${e.message}` };
  }
}

async function notifyUser(
  userId,
  { taskId = null, type = 'reminder', title, body = '', url = '/', sendWhatsApp = true, whatsappText = null }
) {
  const uid = Number(userId);
  const r = await dbRun(
    'INSERT INTO notifications (user_id, task_id, type, title, body) VALUES (?, ?, ?, ?, ?)',
    [uid, taskId, type, String(title || 'إشعار جديد'), String(body || '')]
  );
  const notif = await dbGet('SELECT * FROM notifications WHERE id = ?', [r.id]);

  // 1) بث فوري للمتصفحات المفتوحة / تطبيق أندرويد المفتوح
  pushSse(uid, 'notification', notif);

  // 2) إرسال Web Push للأجهزة المشتركة (حتى لو المتصفح مغلق)
  let pushSent = 0;
  let pushTotal = 0;
  if (vapidKeys) {
    const subs = await dbAll('SELECT * FROM push_subscriptions WHERE user_id = ?', [uid]);
    pushTotal = subs.length;
    const payload = JSON.stringify({
      id: notif.id,
      taskId,
      type,
      title: notif.title,
      body: notif.body,
      url,
      tag: taskId ? `task-${taskId}-${type}` : `notif-${notif.id}`,
    });
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload
          );
          pushSent++;
        } catch (err) {
          if (err && (err.statusCode === 404 || err.statusCode === 410)) {
            await dbRun('DELETE FROM push_subscriptions WHERE id = ?', [s.id]).catch(() => {});
          }
        }
      })
    );
  }

  // 3) إرسال عبر الواتساب تلقائياً إذا فعّله المستخدم وأضاف رقمه
  let whatsappSent = false;
  if (sendWhatsApp) {
    try {
      const user = await dbGet(
        'SELECT whatsapp_phone, whatsapp_enabled FROM users WHERE id = ?',
        [uid]
      );
      if (user && user.whatsapp_enabled && user.whatsapp_phone) {
        const msg = whatsappText || `${notif.title}\n${notif.body}\n\n🔗 https://mydo.aaam.sa`;
        const waRes = await sendWhatsAppMessage(user.whatsapp_phone, msg);
        whatsappSent = !!waRes.ok;
      }
    } catch {}
  }

  return { notif, pushSent, pushTotal, whatsappSent };
}

async function getListRecipientIds(listId, excludeUserId = null) {
  const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [listId]);
  if (!list) return [];
  const members = await dbAll('SELECT user_id FROM list_members WHERE list_id = ?', [listId]);
  const ids = members.map((m) => m.user_id);
  if (!ids.includes(list.created_by)) ids.push(list.created_by);
  const unique = [...new Set(ids)];
  return excludeUserId ? unique.filter((id) => id !== Number(excludeUserId)) : unique;
}

async function getUpcomingRemindersForUser(userId, role) {
  let sql;
  let params;
  if (role === 'admin') {
    sql = `SELECT t.id, t.title, t.remind_at, t.list_id, l.name AS list_name
           FROM tasks t LEFT JOIN task_lists l ON l.id = t.list_id
           WHERE t.remind_at IS NOT NULL AND t.reminded = 0 AND t.status != 'done'
             AND (t.list_id IS NOT NULL OR t.owner_id = ?)
           ORDER BY t.remind_at ASC LIMIT 100`;
    params = [userId];
  } else {
    sql = `SELECT t.id, t.title, t.remind_at, t.list_id, l.name AS list_name
           FROM tasks t LEFT JOIN task_lists l ON l.id = t.list_id
           WHERE t.remind_at IS NOT NULL AND t.reminded = 0 AND t.status != 'done'
             AND (
               (t.list_id IS NULL AND t.owner_id = ?)
               OR l.created_by = ?
               OR EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = t.list_id AND m.user_id = ?)
             )
           ORDER BY t.remind_at ASC LIMIT 100`;
    params = [userId, userId, userId];
  }
  const rows = await dbAll(sql, params);
  const u = await dbGet('SELECT reminder_lead_minutes FROM users WHERE id = ?', [userId]);
  const leadMs = Number((u && u.reminder_lead_minutes) || 0) * 60 * 1000;
  const now = Date.now();
  return rows
    .map((r) => {
      const ms = Date.parse(r.remind_at);
      if (Number.isNaN(ms)) return null;
      const effectiveMs = ms - leadMs;
      if (effectiveMs <= now) return null;
      return { ...r, remind_at: new Date(effectiveMs).toISOString() };
    })
    .filter(Boolean);
}

function normalizeRemindAt(val) {
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  const ms = Date.parse(String(val));
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString();
}

const isInitialized = async () => (await dbGet('SELECT COUNT(*) AS c FROM users')).c > 0;

const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: COOKIE_SECURE,
  maxAge: 7 * 24 * 3600 * 1000,
};

app.use(express.json());
app.use(cookieParser());

// منع تخزين ملفات الواجهة وService Worker مؤقتاً على Cloudflare/المتصفح لتجنب تعارض النسخ عند التحديث
app.use((req, res, next) => {
  if (
    req.path === '/' ||
    req.path.endsWith('.html') ||
    req.path.endsWith('.js') ||
    req.path.endsWith('.css') ||
    req.path.endsWith('.webmanifest')
  ) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    etag: true,
    lastModified: true,
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css|webmanifest)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      }
    },
  })
);

// ---------- تحميل تطبيق الأندرويد مباشرة (APK) ----------
app.get('/download/app', (_req, res) => {
  const apkPath = path.join(__dirname, 'public', 'downloads', 'Maktab-Todo.apk');
  if (!fs.existsSync(apkPath)) {
    return res.status(404).json({ error: 'ملف التطبيق غير متوفر حالياً' });
  }
  res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  res.setHeader('Content-Disposition', 'attachment; filename="Maktab-Todo.apk"');
  res.sendFile(apkPath);
});

// ---------- فحص صحة الخادم (Docker Healthcheck) ----------
app.get('/api/health', async (_req, res) => {
  try {
    await dbGet('SELECT 1 AS ok');
    res.json({ status: 'ok' });
  } catch {
    res.status(503).json({ status: 'error' });
  }
});

// ---------- حالة النظام ----------
app.get('/api/status', async (_req, res) => {
  res.json({ initialized: await isInitialized() });
});

// ---------- إنشاء حساب مدير المنصة (مرة واحدة فقط) ----------
app.post('/api/setup', async (req, res) => {
  try {
    if (await isInitialized())
      return res.status(403).json({ error: 'تم إنشاء حساب المدير مسبقاً' });

    const { username, password, fullName } = req.body || {};
    if (!username || !password)
      return res.status(400).json({ error: 'اسم المستخدم وكلمة المرور مطلوبان' });
    if (String(username).trim().length < 3)
      return res.status(400).json({ error: 'اسم المستخدم 3 أحرف على الأقل' });
    if (String(password).length < 6)
      return res.status(400).json({ error: 'كلمة المرور 6 أحرف على الأقل' });

    const hash = await bcrypt.hash(String(password), 10);
    try {
      await dbRun(
        'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
        [String(username).trim(), hash, String(fullName || '').trim(), 'admin']
      );
    } catch {
      return res.status(409).json({ error: 'اسم المستخدم مستخدم مسبقاً' });
    }

    const user = await dbGet('SELECT * FROM users WHERE username = ?', [String(username).trim()]);
    const token = jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, {
      expiresIn: '7d',
    });
    res.cookie('token', token, cookieOptions);
    res.json({ user: { id: user.id, username: user.username, fullName: user.full_name, role: user.role } });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- المصادقة ----------
function authRequired(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: 'unauthorized' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    // التحقق أن المستخدم ما زال موجوداً (الحسابات المحذوفة تفقد الجلسة فوراً)
    dbGet('SELECT id, username, full_name, role FROM users WHERE id = ?', [payload.id])
      .then((u) => {
        if (!u) return res.status(401).json({ error: 'unauthorized' });
        req.user = { id: u.id, username: u.username, fullName: u.full_name, role: u.role };
        next();
      })
      .catch(() => res.status(401).json({ error: 'unauthorized' }));
  } catch {
    res.status(401).json({ error: 'unauthorized' });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'صلاحية المدير مطلوبة' });
  next();
}

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, {
    expiresIn: '7d',
  });
}

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const user = await dbGet('SELECT * FROM users WHERE username = ?', [String(username || '').trim()]);
    if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash))
      return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });

    res.cookie('token', signToken(user), cookieOptions);
    res.json({ user: { id: user.id, username: user.username, fullName: user.full_name, role: user.role } });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- تسجيل حساب مستخدم جديد (متاح للجميع) ----------
app.post('/api/register', async (req, res) => {
  try {
    if (!(await isInitialized()))
      return res.status(400).json({ error: 'النظام بانتظار إعداد حساب المدير أولاً' });

    const { username, password, fullName } = req.body || {};
    const cleanUsername = String(username || '').trim();
    const cleanFullName = String(fullName || '').trim();
    const rawPassword = String(password || '');

    if (!cleanFullName)
      return res.status(400).json({ error: 'الاسم الكامل مطلوب' });
    if (!cleanUsername || cleanUsername.length < 3)
      return res.status(400).json({ error: 'اسم المستخدم 3 أحرف على الأقل' });
    if (cleanUsername.length > 30)
      return res.status(400).json({ error: 'اسم المستخدم طويل جداً (الحد 30 حرفاً)' });
    if (rawPassword.length < 6)
      return res.status(400).json({ error: 'كلمة المرور 6 أحرف على الأقل' });

    const exists = await dbGet('SELECT id FROM users WHERE LOWER(username) = LOWER(?)', [cleanUsername]);
    if (exists)
      return res.status(409).json({ error: 'اسم المستخدم مستخدم مسبقاً' });

    const hash = await bcrypt.hash(rawPassword, 10);
    const r = await dbRun(
      'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
      [cleanUsername, hash, cleanFullName, 'user']
    );
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [r.id]);
    res.cookie('token', signToken(user), cookieOptions);
    res.json({ user: { id: user.id, username: user.username, fullName: user.full_name, role: user.role } });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/logout', (_req, res) => {
  res.clearCookie('token');
  res.json({ ok: true });
});

app.get('/api/me', authRequired, (req, res) => res.json({ user: req.user }));

// ---------- إدارة المستخدمين (للمدير) ----------
app.post('/api/users', authRequired, adminOnly, async (req, res) => {
  try {
    const { username, password, fullName } = req.body || {};
    if (!username || !password)
      return res.status(400).json({ error: 'اسم المستخدم وكلمة المرور مطلوبان' });
    if (String(username).trim().length < 3)
      return res.status(400).json({ error: 'اسم المستخدم 3 أحرف على الأقل' });
    if (String(password).length < 6)
      return res.status(400).json({ error: 'كلمة المرور 6 أحرف على الأقل' });

    const hash = await bcrypt.hash(String(password), 10);
    try {
      await dbRun(
        'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
        [String(username).trim(), hash, String(fullName || '').trim(), 'user']
      );
    } catch {
      return res.status(409).json({ error: 'اسم المستخدم مستخدم مسبقاً' });
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.delete('/api/users/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (id === req.user.id) return res.status(400).json({ error: 'لا يمكنك حذف حسابك' });
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [id]);
    if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });

    await dbRun('DELETE FROM tasks WHERE owner_id = ? AND list_id IS NULL', [id]);
    await dbRun('DELETE FROM list_members WHERE user_id = ?', [id]);
    await dbRun('DELETE FROM push_subscriptions WHERE user_id = ?', [id]);
    await dbRun('DELETE FROM notifications WHERE user_id = ?', [id]);
    await dbRun('DELETE FROM task_reminder_deliveries WHERE user_id = ?', [id]);
    // قوائم خاصة أنشأها المستخدم تُحذف
    const own = await dbAll('SELECT id FROM task_lists WHERE created_by = ? AND visibility = ?', [id, 'private']);
    for (const l of own) {
      await dbRun('DELETE FROM tasks WHERE list_id = ?', [l.id]);
      await dbRun('DELETE FROM list_members WHERE list_id = ?', [l.id]);
      await dbRun('DELETE FROM task_lists WHERE id = ?', [l.id]);
    }
    await dbRun('DELETE FROM users WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// بحث في المستخدمين — تطابق جزئي (فلترة أثناء الكتابة)
app.get('/api/users', authRequired, async (req, res) => {
  try {
    const q = String(req.query.search || '').trim();
    let sql = `SELECT id, username, full_name, role, created_at FROM users WHERE id != ?`;
    const p = [req.user.id];
    if (q) {
      sql += ' AND (username LIKE ? OR full_name LIKE ?)';
      p.push(`%${q}%`, `%${q}%`);
    }
    sql += ' ORDER BY full_name, username';
    res.json({ users: await dbAll(sql, p) });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- القوائم المشتركة (خاصة فقط) ----------
async function canAccessList(userId, role, list) {
  if (role === 'admin') return true;
  if (list.created_by === userId) return true;
  const m = await dbGet('SELECT 1 FROM list_members WHERE list_id = ? AND user_id = ?', [
    list.id,
    userId,
  ]);
  return !!m;
}

async function getVisibleLists(userId, role) {
  const base = `SELECT l.*,
      (SELECT COUNT(*) FROM tasks t WHERE t.list_id = l.id) AS task_count,
      (SELECT COUNT(*) FROM list_members m WHERE m.list_id = l.id) AS member_count
      FROM task_lists l`;
  if (role === 'admin') {
    return dbAll(base + ' ORDER BY l.id DESC');
  }
  return dbAll(
    base +
      ' WHERE l.created_by = ? OR EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = l.id AND m.user_id = ?) ORDER BY l.id DESC',
    [userId, userId]
  );
}

app.get('/api/lists', authRequired, async (req, res) => {
  try {
    const lists = await getVisibleLists(req.user.id, req.user.role);
    // عدد مهام المستخدم الشخصية (لعرضه في القائمة الجانبية)
    const personal = await dbGet('SELECT COUNT(*) AS c FROM tasks WHERE list_id IS NULL AND owner_id = ?', [
      req.user.id,
    ]);
    res.json({ lists, personalCount: personal.c });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/lists', authRequired, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'اسم القائمة مطلوب' });

    const r = await dbRun(
      'INSERT INTO task_lists (name, visibility, created_by) VALUES (?, ?, ?)',
      [name, 'private', req.user.id]
    );
    await dbRun('INSERT OR IGNORE INTO list_members (list_id, user_id) VALUES (?, ?)', [
      r.id,
      req.user.id,
    ]);
    const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [r.id]);
    res.json({ list });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.delete('/api/lists/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [id]);
    if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
    if (list.created_by !== req.user.id && req.user.role !== 'admin')
      return res.status(403).json({ error: 'صلاحية المدير مطلوبة' });

    await dbRun('DELETE FROM tasks WHERE list_id = ?', [id]);
    await dbRun('DELETE FROM list_members WHERE list_id = ?', [id]);
    await dbRun('DELETE FROM task_lists WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// أعضاء قائمة
app.get('/api/lists/:id/members', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [id]);
    if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
    if (!(await canAccessList(req.user.id, req.user.role, list)))
      return res.status(403).json({ error: 'غير مسموح' });

    const members = await dbAll(
      `SELECT u.id, u.username, u.full_name, u.role FROM list_members m
       JOIN users u ON u.id = m.user_id WHERE m.list_id = ? ORDER BY u.full_name, u.username`,
      [id]
    );
    res.json({ members });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/lists/:id/members', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = Number(req.body.userId);
    const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [id]);
    if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
    if (list.created_by !== req.user.id && req.user.role !== 'admin')
      return res.status(403).json({ error: 'المُنشئ أو المدير فقط يمكنه الإضافة' });
    const user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
    if (!user) return res.status(404).json({ error: 'المستخدم غير موجود' });

    await dbRun('INSERT OR IGNORE INTO list_members (list_id, user_id) VALUES (?, ?)', [id, userId]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.delete('/api/lists/:id/members/:userId', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const userId = Number(req.params.userId);
    const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [id]);
    if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
    const isManager = list.created_by === req.user.id || req.user.role === 'admin';
    if (!isManager && userId !== req.user.id)
      return res.status(403).json({ error: 'غير مسموح' });
    if (list.created_by === userId)
      return res.status(400).json({ error: 'لا يمكن إزالة المُنشئ' });

    await dbRun('DELETE FROM list_members WHERE list_id = ? AND user_id = ?', [id, userId]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- المهام ----------
const STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITIES = ['low', 'medium', 'high'];

app.get('/api/tasks', authRequired, async (req, res) => {
  try {
    let where, p;
    const listId = req.query.list_id ? Number(req.query.list_id) : null;

    if (listId) {
      const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [listId]);
      if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
      if (!(await canAccessList(req.user.id, req.user.role, list)))
        return res.status(403).json({ error: 'غير مسموح' });
      where = 't.list_id = ?';
      p = [listId];
    } else {
      where = 't.list_id IS NULL AND t.owner_id = ?';
      p = [req.user.id];
    }

    const filters = [];
    if (req.query.status && STATUSES.includes(req.query.status)) {
      filters.push('t.status = ?');
      p.push(req.query.status);
    }
    if (req.query.search) {
      filters.push('(t.title LIKE ? OR t.description LIKE ?)');
      p.push(`%${req.query.search}%`, `%${req.query.search}%`);
    }
    const full = where + (filters.length ? ' AND ' + filters.join(' AND ') : '');

    const tasks = await dbAll(
      `SELECT t.*, u.full_name AS owner_name, u.username AS owner_username
       FROM tasks t LEFT JOIN users u ON u.id = t.owner_id
       WHERE ${full}
       ORDER BY CASE WHEN t.status = 'done' THEN 1 ELSE 0 END, t.id DESC`,
      p
    );
    res.json({ tasks });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/tasks', authRequired, async (req, res) => {
  try {
    const {
      title,
      description = '',
      status = 'todo',
      priority = 'medium',
      due_date = null,
      remind_at = null,
      list_id = null,
    } = req.body || {};
    if (!title || !String(title).trim())
      return res.status(400).json({ error: 'عنوان المهمة مطلوب' });
    if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'حالة غير صحيحة' });
    if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: 'أولوية غير صحيحة' });

    const listId = list_id ? Number(list_id) : null;
    let sharedList = null;
    if (listId) {
      sharedList = await dbGet('SELECT * FROM task_lists WHERE id = ?', [listId]);
      if (!sharedList) return res.status(404).json({ error: 'القائمة غير موجودة' });
      if (!(await canAccessList(req.user.id, req.user.role, sharedList)))
        return res.status(403).json({ error: 'غير مسموح' });
    }

    const normalizedRemind = normalizeRemindAt(remind_at);
    const r = await dbRun(
      'INSERT INTO tasks (list_id, owner_id, title, description, status, priority, due_date, remind_at, reminded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
      [
        listId,
        req.user.id,
        String(title).trim(),
        String(description).trim(),
        status,
        priority,
        due_date || null,
        normalizedRemind,
      ]
    );
    const task = await dbGet(
      'SELECT t.*, u.full_name AS owner_name, u.username AS owner_username FROM tasks t LEFT JOIN users u ON u.id = t.owner_id WHERE t.id = ?',
      [r.id]
    );

    // إشعار أعضاء القائمة المشتركة بإضافة مهمة جديدة (مع احترام تفضيل كل عضو وساعات الهدوء)
    if (sharedList) {
      const actor = task.owner_name || task.owner_username || req.user.username;
      const recipients = await getListRecipientIds(sharedList.id, req.user.id);
      Promise.all(
        recipients.map(async (uid) => {
          const u = await dbGet(
            'SELECT notify_shared_tasks, quiet_hours_enabled, quiet_start, quiet_end, reminder_timezone FROM users WHERE id = ?',
            [uid]
          );
          if (!u || !u.notify_shared_tasks) return;
          const quiet = isInQuietHours(u);
          await notifyUser(uid, {
            taskId: task.id,
            type: 'task_added',
            title: `مهمة جديدة في "${sharedList.name}"`,
            body: `${actor}: ${task.title}`,
            sendWhatsApp: !quiet,
          });
        })
      ).catch(() => {});
    }

    res.json({ task });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.put('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await dbGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'المهمة غير موجودة' });

    // التحقق من الصلاحية
    if (existing.list_id) {
      const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [existing.list_id]);
      if (!list || !(await canAccessList(req.user.id, req.user.role, list)))
        return res.status(403).json({ error: 'غير مسموح' });
    } else if (existing.owner_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'غير مسموح' });
    }

    const title = req.body.title !== undefined ? String(req.body.title).trim() : existing.title;
    if (!title) return res.status(400).json({ error: 'عنوان المهمة مطلوب' });
    const description =
      req.body.description !== undefined ? String(req.body.description).trim() : existing.description;
    const status = STATUSES.includes(req.body.status) ? req.body.status : existing.status;
    const priority = PRIORITIES.includes(req.body.priority) ? req.body.priority : existing.priority;
    const due_date = req.body.due_date !== undefined ? req.body.due_date || null : existing.due_date;
    const remind_at =
      req.body.remind_at !== undefined ? normalizeRemindAt(req.body.remind_at) : existing.remind_at;
    const reminded = remind_at !== existing.remind_at ? 0 : existing.reminded;

    await dbRun(
      "UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, remind_at = ?, reminded = ?, updated_at = datetime('now') WHERE id = ?",
      [title, description, status, priority, due_date, remind_at, reminded, id]
    );
    const task = await dbGet(
      'SELECT t.*, u.full_name AS owner_name, u.username AS owner_username FROM tasks t LEFT JOIN users u ON u.id = t.owner_id WHERE t.id = ?',
      [id]
    );
    res.json({ task });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.delete('/api/tasks/:id', authRequired, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existing = await dbGet('SELECT * FROM tasks WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ error: 'المهمة غير موجودة' });

    if (existing.list_id) {
      const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [existing.list_id]);
      if (!list || !(await canAccessList(req.user.id, req.user.role, list)))
        return res.status(403).json({ error: 'غير مسموح' });
    } else if (existing.owner_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'غير مسموح' });
    }

    await dbRun('DELETE FROM tasks WHERE id = ?', [id]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- الإحصائيات ----------
app.get('/api/stats', authRequired, async (req, res) => {
  try {
    let where, p;
    const listId = req.query.list_id ? Number(req.query.list_id) : null;
    if (listId) {
      const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [listId]);
      if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
      if (!(await canAccessList(req.user.id, req.user.role, list)))
        return res.status(403).json({ error: 'غير مسموح' });
      where = 'list_id = ?';
      p = [listId];
    } else {
      where = 'list_id IS NULL AND owner_id = ?';
      p = [req.user.id];
    }

    const rows = await dbAll(`SELECT status, COUNT(*) AS c FROM tasks WHERE ${where} GROUP BY status`, p);
    const stats = { total: 0, todo: 0, in_progress: 0, done: 0 };
    for (const r of rows) {
      stats.total += r.c;
      if (stats[r.status] !== undefined) stats[r.status] = r.c;
    }
    const overdue = await dbGet(
      `SELECT COUNT(*) AS c FROM tasks WHERE ${where} AND due_date IS NOT NULL AND due_date < date('now') AND status != 'done'`,
      p
    );
    stats.overdue = overdue.c;
    res.json({ stats });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- الإشعارات والتذكيرات ----------
app.get('/api/push/vapid-public-key', authRequired, (_req, res) => {
  res.json({ publicKey: vapidKeys ? vapidKeys.publicKey : null });
});

app.post('/api/push/subscribe', authRequired, async (req, res) => {
  try {
    const sub = req.body || {};
    if (!sub.endpoint || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) {
      return res.status(400).json({ error: 'بيانات الاشتراك غير مكتملة' });
    }
    const ua = String(req.headers['user-agent'] || '').slice(0, 250);
    await dbRun(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`,
      [req.user.id, sub.endpoint, sub.keys.p256dh, sub.keys.auth, ua]
    );
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/push/unsubscribe', authRequired, async (req, res) => {
  try {
    const endpoint = req.body && req.body.endpoint;
    if (endpoint) {
      await dbRun('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [
        endpoint,
        req.user.id,
      ]);
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/push/test', authRequired, async (req, res) => {
  try {
    const result = await notifyUser(req.user.id, {
      type: 'test',
      title: '🔔 إشعار تجريبي — مكتب',
      body: 'نظام الإشعارات والتذكيرات يعمل بنجاح على جهازك!',
    });
    res.json({ ok: true, notification: result.notif, pushSent: result.pushSent, pushTotal: result.pushTotal });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.get('/api/notifications/stream', authRequired, (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: {"ok":true}\n\n`);

  const uid = Number(req.user.id);
  if (!sseClients.has(uid)) sseClients.set(uid, new Set());
  sseClients.get(uid).add(res);

  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(ping);
    }
  }, 25000);

  req.on('close', () => {
    clearInterval(ping);
    const set = sseClients.get(uid);
    if (set) {
      set.delete(res);
      if (!set.size) sseClients.delete(uid);
    }
  });
});

app.get('/api/notifications', authRequired, async (req, res) => {
  try {
    const notifications = await dbAll(
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50',
      [req.user.id]
    );
    const unread = await dbGet(
      'SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0',
      [req.user.id]
    );
    const upcomingReminders = await getUpcomingRemindersForUser(req.user.id, req.user.role);
    res.json({ notifications, unreadCount: unread.c, upcomingReminders });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.get('/api/notifications/unread', authRequired, async (req, res) => {
  try {
    const notifications = await dbAll(
      'SELECT * FROM notifications WHERE user_id = ? AND is_read = 0 ORDER BY id DESC LIMIT 30',
      [req.user.id]
    );
    const upcomingReminders = await getUpcomingRemindersForUser(req.user.id, req.user.role);
    res.json({ notifications, unreadCount: notifications.length, upcomingReminders });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/notifications/read-all', authRequired, async (req, res) => {
  try {
    await dbRun('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [req.user.id]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/notifications/:id/read', authRequired, async (req, res) => {
  try {
    await dbRun('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [
      Number(req.params.id),
      req.user.id,
    ]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.delete('/api/notifications/:id', authRequired, async (req, res) => {
  try {
    await dbRun('DELETE FROM notifications WHERE id = ? AND user_id = ?', [
      Number(req.params.id),
      req.user.id,
    ]);
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- إعدادات الواتساب وأوقات التذكير لكل مستخدم ----------
app.get('/api/settings/reminders', authRequired, async (req, res) => {
  try {
    const u = await dbGet(
      `SELECT whatsapp_phone, whatsapp_enabled, reminder_lead_minutes, reminder_timezone,
              daily_digest_enabled, daily_digest_time, quiet_hours_enabled, quiet_start, quiet_end,
              notify_shared_tasks
       FROM users WHERE id = ?`,
      [req.user.id]
    );
    const waCfg = await getWhatsAppConfig();
    res.json({
      settings: {
        whatsappPhone: u.whatsapp_phone || '',
        whatsappEnabled: !!u.whatsapp_enabled,
        reminderLeadMinutes: Number(u.reminder_lead_minutes || 0),
        reminderTimezone: u.reminder_timezone || 'Asia/Riyadh',
        dailyDigestEnabled: !!u.daily_digest_enabled,
        dailyDigestTime: u.daily_digest_time || '09:00',
        quietHoursEnabled: !!u.quiet_hours_enabled,
        quietStart: u.quiet_start || '22:00',
        quietEnd: u.quiet_end || '07:00',
        notifySharedTasks: u.notify_shared_tasks !== 0,
      },
      whatsappGatewayReady: !!(waCfg.provider && waCfg.provider !== 'none'),
      whatsappProvider: waCfg.provider || 'none',
    });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.put('/api/settings/reminders', authRequired, async (req, res) => {
  try {
    const b = req.body || {};
    const phone = normalizeWhatsAppPhone(b.whatsappPhone);
    const whatsappEnabled = b.whatsappEnabled ? 1 : 0;
    if (whatsappEnabled && (!phone || phone.length < 9)) {
      return res.status(400).json({ error: 'أدخل رقم واتساب صحيح مع رمز الدولة (مثال: 9665xxxxxxxx)' });
    }
    const lead = Number(b.reminderLeadMinutes || 0);
    if (!VALID_LEAD_MINUTES.includes(lead)) {
      return res.status(400).json({ error: 'قيمة التذكير المسبق غير صالحة' });
    }
    const tz = isValidTimeZone(b.reminderTimezone) ? String(b.reminderTimezone) : 'Asia/Riyadh';
    const dailyEnabled = b.dailyDigestEnabled ? 1 : 0;
    const dailyTime = isValidTimeHHMM(b.dailyDigestTime) ? String(b.dailyDigestTime) : '09:00';
    const quietEnabled = b.quietHoursEnabled ? 1 : 0;
    const quietStart = isValidTimeHHMM(b.quietStart) ? String(b.quietStart) : '22:00';
    const quietEnd = isValidTimeHHMM(b.quietEnd) ? String(b.quietEnd) : '07:00';
    const notifyShared = b.notifySharedTasks === false ? 0 : 1;

    await dbRun(
      `UPDATE users
       SET whatsapp_phone = ?, whatsapp_enabled = ?, reminder_lead_minutes = ?, reminder_timezone = ?,
           daily_digest_enabled = ?, daily_digest_time = ?, quiet_hours_enabled = ?,
           quiet_start = ?, quiet_end = ?, notify_shared_tasks = ?
       WHERE id = ?`,
      [
        phone,
        whatsappEnabled,
        lead,
        tz,
        dailyEnabled,
        dailyTime,
        quietEnabled,
        quietStart,
        quietEnd,
        notifyShared,
        req.user.id,
      ]
    );

    res.json({
      ok: true,
      settings: {
        whatsappPhone: phone,
        whatsappEnabled: !!whatsappEnabled,
        reminderLeadMinutes: lead,
        reminderTimezone: tz,
        dailyDigestEnabled: !!dailyEnabled,
        dailyDigestTime: dailyTime,
        quietHoursEnabled: !!quietEnabled,
        quietStart,
        quietEnd,
        notifySharedTasks: !!notifyShared,
      },
    });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.post('/api/whatsapp/test', authRequired, async (req, res) => {
  try {
    const u = await dbGet('SELECT full_name, username, whatsapp_phone FROM users WHERE id = ?', [
      req.user.id,
    ]);
    const targetPhone = normalizeWhatsAppPhone((req.body && req.body.whatsappPhone) || u.whatsapp_phone);
    if (!targetPhone || targetPhone.length < 9) {
      return res.status(400).json({ error: 'أدخل رقم واتساب صحيح أولاً' });
    }
    const name = u.full_name || u.username;
    const text = `⏰ رسالة تجريبية — مكتب\nأهلاً ${name}، تم ربط إشعارات وتذكيرات الواتساب لحسابك بنجاح ✅\n\n🔗 https://mydo.aaam.sa`;
    const result = await sendWhatsAppMessage(targetPhone, text);
    if (!result.ok) {
      return res.status(400).json({ error: result.error || 'فشل إرسال الرسالة التجريبية' });
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- إعداد بوابة الواتساب (للمدير فقط) ----------
app.get('/api/admin/whatsapp', authRequired, adminOnly, async (_req, res) => {
  try {
    const cfg = await getWhatsAppConfig();
    res.json({
      config: {
        provider: cfg.provider,
        apiUrl: cfg.apiUrl,
        apiKeySet: !!cfg.apiKey,
        session: cfg.session,
        phoneNumberId: cfg.phoneNumberId,
        templateName: cfg.templateName,
        templateLang: cfg.templateLang,
      },
    });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

app.put('/api/admin/whatsapp', authRequired, adminOnly, async (req, res) => {
  try {
    const b = req.body || {};
    const allowed = ['none', 'waha', 'evolution', 'meta', 'webhook'];
    const provider = allowed.includes(b.provider) ? b.provider : 'none';
    await setAppSetting('whatsapp_provider', provider);
    await setAppSetting('whatsapp_api_url', String(b.apiUrl || '').trim());
    if (b.apiKey !== undefined && String(b.apiKey).trim() !== '') {
      await setAppSetting('whatsapp_api_key', String(b.apiKey).trim());
    } else if (b.clearApiKey) {
      await setAppSetting('whatsapp_api_key', '');
    }
    await setAppSetting('whatsapp_session', String(b.session || 'default').trim() || 'default');
    await setAppSetting('whatsapp_phone_number_id', String(b.phoneNumberId || '').trim());
    await setAppSetting('whatsapp_template_name', String(b.templateName || '').trim());
    await setAppSetting('whatsapp_template_lang', String(b.templateLang || 'ar').trim() || 'ar');
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'خطأ في الخادم' });
  }
});

// ---------- حالة ربط WAHA وعرض رمز QR مباشرة للمدير ----------
async function wahaFetch(cfg, endpoint, opts = {}) {
  const base = String(cfg.apiUrl || '').replace(/\/+$/, '');
  const headers = Object.assign({}, opts.headers || {});
  if (cfg.apiKey) headers['X-Api-Key'] = cfg.apiKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs || 10000);
  try {
    return await fetch(`${base}${endpoint}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

app.get('/api/admin/whatsapp/status', authRequired, adminOnly, async (_req, res) => {
  try {
    const cfg = await getWhatsAppConfig();
    if (!cfg.provider || cfg.provider === 'none') {
      return res.json({ provider: 'none', status: 'DISABLED', connected: false });
    }
    if (cfg.provider !== 'waha') {
      return res.json({ provider: cfg.provider, status: 'CONFIGURED', connected: true });
    }
    if (!cfg.apiUrl) {
      return res.json({ provider: 'waha', status: 'NOT_CONFIGURED', connected: false });
    }

    const session = encodeURIComponent(cfg.session || 'default');
    const r = await wahaFetch(cfg, `/api/sessions/${session}`);
    if (r.status === 404) {
      return res.json({ provider: 'waha', status: 'STOPPED', connected: false });
    }
    if (!r.ok) {
      return res.json({ provider: 'waha', status: 'ERROR', connected: false, error: `HTTP ${r.status}` });
    }
    const data = await r.json().catch(() => ({}));
    const st = String(data.status || 'UNKNOWN').toUpperCase();
    res.json({
      provider: 'waha',
      status: st,
      connected: st === 'WORKING',
      me: data.me || null,
    });
  } catch (e) {
    res.json({ provider: 'waha', status: 'OFFLINE', connected: false, error: e.message });
  }
});

app.post('/api/admin/whatsapp/start', authRequired, adminOnly, async (_req, res) => {
  try {
    const cfg = await getWhatsAppConfig();
    if (cfg.provider !== 'waha' || !cfg.apiUrl) {
      return res.status(400).json({ error: 'بوابة WAHA غير مفعّلة' });
    }
    const sessionName = cfg.session || 'default';
    const encoded = encodeURIComponent(sessionName);

    let r = await wahaFetch(cfg, `/api/sessions/${encoded}/start`, { method: 'POST' });
    if (r.status === 404) {
      r = await wahaFetch(cfg, '/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: sessionName, start: true }),
      });
    }
    if (!r.ok && r.status !== 409 && r.status !== 422) {
      const txt = await r.text().catch(() => '');
      return res.status(400).json({ error: `تعذر تشغيل جلسة واتساب (${r.status}) ${txt.slice(0, 100)}` });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: `تعذر الاتصال بحاوية WAHA: ${e.message}` });
  }
});

app.get('/api/admin/whatsapp/qr', authRequired, adminOnly, async (_req, res) => {
  try {
    const cfg = await getWhatsAppConfig();
    if (cfg.provider !== 'waha' || !cfg.apiUrl) {
      return res.status(400).json({ error: 'بوابة WAHA غير مفعّلة' });
    }
    const session = encodeURIComponent(cfg.session || 'default');
    let r = await wahaFetch(cfg, `/api/${session}/auth/qr`, {
      headers: { Accept: 'image/png' },
      timeoutMs: 12000,
    });
    if (r.status === 404) {
      r = await wahaFetch(cfg, `/api/sessions/${session}/auth/qr`, {
        headers: { Accept: 'image/png' },
        timeoutMs: 12000,
      });
    }
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || !ct.includes('image/')) {
      return res.status(409).json({ error: 'رمز QR غير جاهز بعد — انتظر ثوانٍ ثم أعد المحاولة' });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.send(buf);
  } catch (e) {
    res.status(503).json({ error: `تعذر جلب رمز QR: ${e.message}` });
  }
});

app.post('/api/admin/whatsapp/logout', authRequired, adminOnly, async (_req, res) => {
  try {
    const cfg = await getWhatsAppConfig();
    if (cfg.provider !== 'waha' || !cfg.apiUrl) {
      return res.status(400).json({ error: 'بوابة WAHA غير مفعّلة' });
    }
    const session = encodeURIComponent(cfg.session || 'default');
    await wahaFetch(cfg, `/api/sessions/${session}/logout`, { method: 'POST' }).catch(() => {});
    await wahaFetch(cfg, `/api/sessions/${session}/stop`, { method: 'POST' }).catch(() => {});
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---------- مجدول التذكيرات التلقائي (توقيت مستقل لكل مستخدم + ملخص يومي + ساعات الهدوء) ----------
let checkingReminders = false;

async function checkDailyDigests(now) {
  const users = await dbAll(
    `SELECT id, full_name, username, whatsapp_phone, whatsapp_enabled, reminder_timezone,
            daily_digest_time, last_digest_date, quiet_hours_enabled, quiet_start, quiet_end
     FROM users WHERE daily_digest_enabled = 1`
  );

  for (const u of users) {
    if (isInQuietHours(u, now)) continue;
    const local = getLocalDateTimeParts(now, u.reminder_timezone);
    if (u.last_digest_date === local.dateStr) continue;
    if (local.minutesOfDay < toMinutesOfDay(u.daily_digest_time || '09:00')) continue;

    // جلب المهام المستحقة اليوم أو المتأخرة لهذا المستخدم
    const tasks = await dbAll(
      `SELECT t.title, t.due_date, l.name AS list_name
       FROM tasks t LEFT JOIN task_lists l ON l.id = t.list_id
       WHERE t.status != 'done'
         AND t.due_date IS NOT NULL AND t.due_date <= ?
         AND (
           (t.list_id IS NULL AND t.owner_id = ?)
           OR l.created_by = ?
           OR EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = t.list_id AND m.user_id = ?)
         )
       ORDER BY t.due_date ASC LIMIT 10`,
      [local.dateStr, u.id, u.id, u.id]
    );

    // سجّل يوم الإرسال حتى لا يتكرر اليوم
    await dbRun('UPDATE users SET last_digest_date = ? WHERE id = ?', [local.dateStr, u.id]);
    if (!tasks.length) continue;

    const lines = tasks.slice(0, 5).map((t) => {
      const tag = t.due_date < local.dateStr ? '⚠️ متأخرة' : '📅 اليوم';
      return `• ${t.title}${t.list_name ? ` (${t.list_name})` : ''} — ${tag}`;
    });
    const extra = tasks.length > 5 ? `\n+ ${tasks.length - 5} مهام أخرى` : '';
    const title = `📋 ملخص مهامك اليوم (${tasks.length})`;
    const body = lines.join('\n') + extra;

    await notifyUser(u.id, {
      type: 'digest',
      title,
      body,
      whatsappText: `${title}\n${body}\n\n🔗 https://mydo.aaam.sa`,
    }).catch(() => {});
  }
}

async function checkDueReminders() {
  if (checkingReminders) return;
  checkingReminders = true;
  try {
    const nowDate = new Date();
    const now = nowDate.getTime();

    // 1) تذكيرات المهام المجدولة — بتوقيت مستقل لكل مستخدم (حسب التذكير المسبق وساعات عدم الإزعاج)
    const pending = await dbAll(
      `SELECT t.*, l.name AS list_name
       FROM tasks t LEFT JOIN task_lists l ON l.id = t.list_id
       WHERE t.remind_at IS NOT NULL AND t.reminded = 0 AND t.status != 'done'`
    );

    for (const t of pending) {
      const dueMs = Date.parse(t.remind_at);
      if (Number.isNaN(dueMs)) continue;

      let recipients = [t.owner_id];
      if (t.list_id) {
        const listRecipients = await getListRecipientIds(t.list_id);
        recipients = [...new Set([t.owner_id, ...listRecipients])];
      }

      let allDelivered = true;
      for (const uid of recipients) {
        const already = await dbGet(
          'SELECT 1 FROM task_reminder_deliveries WHERE task_id = ? AND user_id = ? AND remind_at = ?',
          [t.id, uid, t.remind_at]
        );
        if (already) continue;

        const u = await dbGet(
          `SELECT id, reminder_lead_minutes, reminder_timezone, quiet_hours_enabled, quiet_start, quiet_end
           FROM users WHERE id = ?`,
          [uid]
        );
        if (!u) continue;

        const leadMin = Number(u.reminder_lead_minutes || 0);
        const userTriggerMs = dueMs - leadMin * 60 * 1000;
        if (userTriggerMs > now) {
          allDelivered = false;
          continue;
        }
        if (isInQuietHours(u, nowDate)) {
          allDelivered = false;
          continue;
        }

        const ins = await dbRun(
          'INSERT OR IGNORE INTO task_reminder_deliveries (task_id, user_id, remind_at) VALUES (?, ?, ?)',
          [t.id, uid, t.remind_at]
        );
        if (!ins.changes) continue;

        const leadNote =
          leadMin > 0 && now < dueMs
            ? leadMin >= 60
              ? ` (قبل الموعد بـ ${Math.round(leadMin / 60)} ساعة)`
              : ` (قبل الموعد بـ ${leadMin} دقيقة)`
            : '';
        const title = `⏰ تذكير بمهمة${leadNote}`;
        const body = t.list_name ? `${t.title} — (${t.list_name})` : t.title;
        await notifyUser(uid, {
          taskId: t.id,
          type: 'reminder',
          title,
          body,
          whatsappText: `${title}\nالمهمة: ${t.title}${t.list_name ? `\nالقائمة: ${t.list_name}` : ''}\n\n🔗 https://mydo.aaam.sa`,
        }).catch(() => {});
      }

      if (allDelivered && dueMs <= now) {
        await dbRun('UPDATE tasks SET reminded = 1 WHERE id = ? AND remind_at = ?', [t.id, t.remind_at]);
      }
    }

    // 2) التذكير اليومي المخصص لكل مستخدم حسب ساعته ومنطقته الزمنية
    await checkDailyDigests(nowDate);
  } catch (e) {
    console.error('Reminder scheduler error:', e.message);
  } finally {
    checkingReminders = false;
  }
}

async function start() {
  await initDb();
  await migrate();
  setupWebPush();

  if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    console.warn('⚠ تحذير: يُفضّل تعيين المتغير البيئي JWT_SECRET بقيمة سرية عشوائية في بيئة الإنتاج.');
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`✓ مكتب — إدارة المهام يعمل على: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  });

  const reminderTimer = setInterval(checkDueReminders, 20000);
  setTimeout(checkDueReminders, 3000);

  const shutdown = (signal) => {
    console.log(`\nإيقاف الخادم (${signal})...`);
    clearInterval(reminderTimer);
    for (const set of sseClients.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {}
      }
    }
    sseClients.clear();
    server.close(() => {
      db.close((err) => {
        if (err) console.error('Database close error:', err);
        process.exit(err ? 1 : 0);
      });
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((e) => {
  console.error('Startup error:', e);
  process.exit(1);
});

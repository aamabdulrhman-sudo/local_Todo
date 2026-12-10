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
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    full_name     TEXT NOT NULL DEFAULT '',
    role          TEXT NOT NULL DEFAULT 'user',
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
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

async function notifyUser(userId, { taskId = null, type = 'reminder', title, body = '', url = '/' }) {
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
  return { notif, pushSent, pushTotal };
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
  const now = Date.now();
  return rows.filter((r) => {
    const ms = Date.parse(r.remind_at);
    return !Number.isNaN(ms) && ms > now;
  });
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

    // إشعار أعضاء القائمة المشتركة بإضافة مهمة جديدة
    if (sharedList) {
      const actor = task.owner_name || task.owner_username || req.user.username;
      const recipients = await getListRecipientIds(sharedList.id, req.user.id);
      Promise.all(
        recipients.map((uid) =>
          notifyUser(uid, {
            taskId: task.id,
            type: 'task_added',
            title: `مهمة جديدة في "${sharedList.name}"`,
            body: `${actor}: ${task.title}`,
          })
        )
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

// ---------- مجدول التذكيرات التلقائي ----------
let checkingReminders = false;

async function checkDueReminders() {
  if (checkingReminders) return;
  checkingReminders = true;
  try {
    const pending = await dbAll(
      `SELECT t.*, l.name AS list_name
       FROM tasks t LEFT JOIN task_lists l ON l.id = t.list_id
       WHERE t.remind_at IS NOT NULL AND t.reminded = 0 AND t.status != 'done'`
    );
    const now = Date.now();
    for (const t of pending) {
      const dueMs = Date.parse(t.remind_at);
      if (Number.isNaN(dueMs) || dueMs > now) continue;

      const updated = await dbRun('UPDATE tasks SET reminded = 1 WHERE id = ? AND reminded = 0', [t.id]);
      if (!updated.changes) continue;

      let recipients = [t.owner_id];
      if (t.list_id) {
        const listRecipients = await getListRecipientIds(t.list_id);
        recipients = [...new Set([t.owner_id, ...listRecipients])];
      }

      const body = t.list_name ? `${t.title} — (${t.list_name})` : t.title;
      for (const uid of recipients) {
        await notifyUser(uid, {
          taskId: t.id,
          type: 'reminder',
          title: '⏰ تذكير بمهمة',
          body,
        }).catch(() => {});
      }
    }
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

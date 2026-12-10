const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT) || 3999;
const HOST = process.env.HOST || '0.0.0.0';
const JWT_SECRET = process.env.JWT_SECRET || 'todo-office-secret-2026';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';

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
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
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
app.use(express.static(path.join(__dirname, 'public')));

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
    res.json({ user: { username: user.username, fullName: user.full_name, role: user.role } });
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
    dbGet('SELECT id FROM users WHERE id = ?', [payload.id])
      .then((u) => {
        if (!u) return res.status(401).json({ error: 'unauthorized' });
        req.user = payload;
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
    res.json({ user: { username: user.username, fullName: user.full_name, role: user.role } });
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

// ---------- القوائم المشتركة ----------
async function canAccessList(userId, role, list) {
  if (role === 'admin') return true;
  if (list.visibility === 'public') return true;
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
      ' WHERE l.visibility = ? OR EXISTS (SELECT 1 FROM list_members m WHERE m.list_id = l.id AND m.user_id = ?) ORDER BY l.id DESC',
    ['public', userId]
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
    const visibility = req.body.visibility === 'public' ? 'public' : 'private';
    if (!name) return res.status(400).json({ error: 'اسم القائمة مطلوب' });

    const r = await dbRun(
      'INSERT INTO task_lists (name, visibility, created_by) VALUES (?, ?, ?)',
      [name, visibility, req.user.id]
    );
    if (visibility === 'private')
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
    if (list.visibility !== 'private')
      return res.status(400).json({ error: 'القائمة العامة متاحة للجميع أصلاً' });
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
      list_id = null,
    } = req.body || {};
    if (!title || !String(title).trim())
      return res.status(400).json({ error: 'عنوان المهمة مطلوب' });
    if (status && !STATUSES.includes(status)) return res.status(400).json({ error: 'حالة غير صحيحة' });
    if (priority && !PRIORITIES.includes(priority)) return res.status(400).json({ error: 'أولوية غير صحيحة' });

    const listId = list_id ? Number(list_id) : null;
    if (listId) {
      const list = await dbGet('SELECT * FROM task_lists WHERE id = ?', [listId]);
      if (!list) return res.status(404).json({ error: 'القائمة غير موجودة' });
      if (!(await canAccessList(req.user.id, req.user.role, list)))
        return res.status(403).json({ error: 'غير مسموح' });
    }

    const r = await dbRun(
      'INSERT INTO tasks (list_id, owner_id, title, description, status, priority, due_date) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [listId, req.user.id, String(title).trim(), String(description).trim(), status, priority, due_date || null]
    );
    const task = await dbGet(
      'SELECT t.*, u.full_name AS owner_name, u.username AS owner_username FROM tasks t LEFT JOIN users u ON u.id = t.owner_id WHERE t.id = ?',
      [r.id]
    );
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

    await dbRun(
      "UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, due_date = ?, updated_at = datetime('now') WHERE id = ?",
      [title, description, status, priority, due_date, id]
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

async function start() {
  await initDb();
  await migrate();

  if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
    console.warn('⚠ تحذير: يُفضّل تعيين المتغير البيئي JWT_SECRET بقيمة سرية عشوائية في بيئة الإنتاج.');
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`✓ مكتب — إدارة المهام يعمل على: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`\nإيقاف الخادم (${signal})...`);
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

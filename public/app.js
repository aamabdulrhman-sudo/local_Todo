/* ============ أدوات عامة ============ */
const $ = (s) => document.querySelector(s);
const on = (sel, ev, fn) => {
  const el = typeof sel === 'string' ? $(sel) : sel;
  if (el) el.addEventListener(ev, fn);
};

/* ============ الثيمات ============ */
const THEME_KEY = 'office-theme';

const THEME_COLORS = {
  blue: '#4f46e5',
  dark: '#111827',
  amber: '#d97706',
  teal: '#0d9488',
  purple: '#7c3aed',
};

function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {}
  document.querySelectorAll('.theme-option').forEach((o) =>
    o.classList.toggle('active', o.dataset.setTheme === t)
  );
  const color = THEME_COLORS[t] || '#2563eb';
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', color);
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.setThemeColor === 'function') {
      window.AndroidBridge.setThemeColor(color);
    }
  } catch {}
}

applyTheme((function () {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null;
  }
})() || 'blue');

const STATUS_LABELS = { todo: 'قيد الانتظار', in_progress: 'قيد التنفيذ', done: 'منجزة' };
const PRIORITY_LABELS = { low: 'منخفضة', medium: 'متوسطة', high: 'عالية' };

const ICONS = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
  calendar:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
};

let me = null;
let currentListId = null; // null = مهامي الشخصية
let currentFilter = 'all';
let currentSearch = '';
let editingId = null;
let lists = [];
let shareListId = null;
let toastTimer = null;
let searchTimer = null;

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ غير متوقع');
  return data;
}

function show(viewId) {
  const loader = $('#bootLoader');
  if (loader) loader.classList.add('hidden');
  document
    .querySelectorAll('.view, .auth-view, .app-view')
    .forEach((v) => v.classList.add('hidden'));
  const target = $(viewId);
  if (target) target.classList.remove('hidden');
}

function openDrawer() {
  const sb = $('#sidebar');
  const bd = $('#drawerBackdrop');
  if (sb) sb.classList.add('open');
  if (bd) bd.classList.remove('hidden');
}

function closeDrawer() {
  const sb = $('#sidebar');
  const bd = $('#drawerBackdrop');
  if (sb) sb.classList.remove('open');
  if (bd) bd.classList.add('hidden');
}

function showFormError(el, msg) {
  el.textContent = msg;
  el.classList.remove('hidden');
}

function hideFormError(el) {
  el.classList.add('hidden');
  el.textContent = '';
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/);
  if (!parts.length || !parts[0]) return '؟';
  return parts[0].slice(0, 1);
}

function isOverdue(task) {
  if (!task.due_date || task.status === 'done') return false;
  const today = new Date().toISOString().slice(0, 10);
  return task.due_date < today;
}

function formatDate(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  if (isNaN(d)) return dateStr;
  return d.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', year: 'numeric' });
}

function toLocalInputValue(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d)) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDateTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d)) return isoStr;
  return d.toLocaleString('ar-EG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatNotifTime(str) {
  if (!str) return '';
  const iso = str.includes('T') ? str : str.replace(' ', 'T') + 'Z';
  const d = new Date(iso);
  if (isNaN(d)) return str;
  return d.toLocaleString('ar-EG', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function isAndroidNative() {
  return !!(window.AndroidBridge && typeof window.AndroidBridge.isAndroidApp === 'function');
}

function currentList() {
  return lists.find((l) => l.id === currentListId) || null;
}

// ============ الإقلاع ============
async function boot() {
  try {
    const { initialized } = await api('/api/status');
    if (!initialized) {
      show('#view-setup');
      return;
    }
    try {
      const { user } = await api('/api/me');
      enterApp(user);
    } catch {
      show('#view-login');
    }
  } catch {
    const loader = $('#bootLoader');
    if (loader) {
      loader.innerHTML =
        '<div class="boot-card"><p>تعذر الاتصال بالخادم</p><button class="btn-primary" onclick="location.reload()">إعادة المحاولة</button></div>';
    }
    toast('تعذر الاتصال بالخادم');
  }
}

function enterApp(user) {
  me = user;
  currentListId = null;
  editingId = null;
  const displayName = user.fullName || user.username;
  if ($('#userName')) $('#userName').textContent = displayName;
  if ($('#drawerUserName')) $('#drawerUserName').textContent = displayName;
  if ($('#drawerAvatar')) $('#drawerAvatar').textContent = initials(displayName);
  if ($('#roleBadge')) $('#roleBadge').classList.toggle('hidden', user.role !== 'admin');
  if ($('#drawerRoleBadge')) $('#drawerRoleBadge').classList.toggle('hidden', user.role !== 'admin');
  if ($('#adminSection')) $('#adminSection').classList.toggle('hidden', user.role !== 'admin');
  if ($('#adminWaTabBtn')) $('#adminWaTabBtn').classList.toggle('hidden', user.role !== 'admin');
  show('#view-app');
  closeDrawer();
  loadLists();
  initNotificationsForUser();
}

// ============ القوائم الجانبية ============
async function loadLists() {
  try {
    const data = await api('/api/lists');
    lists = data.lists;
    $('#personalCount').textContent = data.personalCount;
    renderSideLists();
    loadCurrentView();
  } catch (e) {
    toast(e.message);
  }
}

function renderSideLists() {
  const wrap = $('#listItems');
  wrap.innerHTML = '';
  if (!lists.length) {
    const div = document.createElement('div');
    div.className = 'no-lists';
    div.textContent = 'لا توجد قوائم بعد — أنشئ قائمة وشاركها مع زملائك';
    wrap.appendChild(div);
    return;
  }
  for (const l of lists) {
    const btn = document.createElement('button');
    btn.className = 'list-item' + (currentListId === l.id ? ' active' : '');
    btn.dataset.list = l.id;

    const count = document.createElement('span');
    count.className = 'list-count';
    count.textContent = l.task_count;

    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>';
    const name = document.createElement('span');
    name.className = 'list-item-name';
    name.textContent = l.name;
    btn.appendChild(name);
    btn.appendChild(count);

    btn.addEventListener('click', () => selectList(l.id));
    wrap.appendChild(btn);
  }
  // تفعيل عنصر "مهامي"
  $('#personalItem').classList.toggle('active', currentListId === null);
}

async function selectList(id) {
  currentListId = id;
  currentFilter = 'all';
  currentSearch = '';
  editingId = null;
  closeDrawer();
  document.querySelectorAll('#chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.status === 'all'));
  if ($('#searchInput')) $('#searchInput').value = '';
  renderSideLists();
  loadCurrentView();
}

function loadCurrentView() {
  const list = currentList();
  $('#viewTitle').textContent = list ? list.name : 'مهامي';
  const isManager =
    list && (list.created_by === me.id || me.role === 'admin');
  $('#viewSub').textContent = list
    ? `قائمة خاصة — ${list.member_count} ${list.member_count === 1 ? 'عضو' : 'أعضاء'}`
    : 'مهامك الشخصية الخاصة بك';
  $('#shareBtn').classList.toggle('hidden', !(list && isManager));
  $('#deleteListBtn').classList.toggle('hidden', !(list && isManager));
  loadStats();
  loadTasks();
}

// ============ الإحصائيات والمهام ============
const STAT_ICONS = {
  total: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></svg>',
  progress:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  done: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  overdue:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
};

async function loadStats() {
  try {
    const qs = currentListId ? `?list_id=${currentListId}` : '';
    const { stats } = await api(`/api/stats${qs}`);
    $('#stats').innerHTML = `
      <div class="stat-card s-total">
        <span class="stat-icon">${STAT_ICONS.total}</span>
        <div><div class="stat-num">${stats.total}</div><div class="stat-label">إجمالي المهام</div></div>
      </div>
      <div class="stat-card s-progress">
        <span class="stat-icon">${STAT_ICONS.progress}</span>
        <div><div class="stat-num">${stats.todo + stats.in_progress}</div><div class="stat-label">قيد العمل</div></div>
      </div>
      <div class="stat-card s-done">
        <span class="stat-icon">${STAT_ICONS.done}</span>
        <div><div class="stat-num">${stats.done}</div><div class="stat-label">منجزة</div></div>
      </div>
      <div class="stat-card s-overdue">
        <span class="stat-icon">${STAT_ICONS.overdue}</span>
        <div><div class="stat-num">${stats.overdue}</div><div class="stat-label">متأخرة</div></div>
      </div>
    `;
  } catch {}
}

async function loadTasks() {
  try {
    const params = new URLSearchParams();
    if (currentListId) params.set('list_id', currentListId);
    if (currentFilter !== 'all') params.set('status', currentFilter);
    if (currentSearch) params.set('search', currentSearch);
    const { tasks } = await api(`/api/tasks?${params}`);
    renderTasks(tasks);
    loadListsCountsOnly();
  } catch {}
}

// تحديث عدادات المهام في الشريط الجانبي فقط
async function loadListsCountsOnly() {
  try {
    const data = await api('/api/lists');
    lists = data.lists;
    $('#personalCount').textContent = data.personalCount;
    // تحديث العدادات بدون إعادة بناء كاملة
    document.querySelectorAll('#listItems .list-item').forEach((el) => {
      const l = lists.find((x) => x.id === Number(el.dataset.list));
      if (l) el.querySelector('.list-count').textContent = l.task_count;
    });
  } catch {}
}

function renderTasks(tasks) {
  const list = currentList();
  const wrap = $('#taskList');
  wrap.innerHTML = '';
  $('#emptyText').textContent = currentListId
    ? 'لا توجد مهام في هذه القائمة بعد'
    : 'لا توجد مهام — ابدأ بإضافة أول مهمة لك';
  $('#emptyState').classList.toggle('hidden', tasks.length > 0);

  for (const t of tasks) wrap.appendChild(editingId === t.id ? buildEditCard(t) : buildTaskCard(t, !!list));
}

function buildTaskCard(t, inSharedList) {
  const li = document.createElement('li');
  li.className = `task p-${t.priority || 'medium'}` + (t.status === 'done' ? ' done' : '');

  const check = document.createElement('button');
  check.className = 'check';
  check.title = t.status === 'done' ? 'إلغاء الإنجاز' : 'إنجاز المهمة';
  check.innerHTML = ICONS.check;
  check.addEventListener('click', () => toggleDone(t));
  li.appendChild(check);

  const body = document.createElement('div');
  body.className = 'task-body';

  const title = document.createElement('p');
  title.className = 'task-title';
  title.textContent = t.title;
  body.appendChild(title);

  if (t.description) {
    const desc = document.createElement('p');
    desc.className = 'task-desc';
    desc.textContent = t.description;
    body.appendChild(desc);
  }

  const meta = document.createElement('div');
  meta.className = 'task-meta';

  const badge = document.createElement('span');
  badge.className = `badge ${t.priority}`;
  badge.innerHTML = '<span class="dot"></span>';
  badge.appendChild(document.createTextNode(PRIORITY_LABELS[t.priority]));
  meta.appendChild(badge);

  if (t.due_date) {
    const due = document.createElement('span');
    due.className = 'due' + (isOverdue(t) ? ' overdue' : '');
    due.innerHTML = ICONS.calendar;
    due.appendChild(
      document.createTextNode(isOverdue(t) ? `متأخرة — ${formatDate(t.due_date)}` : formatDate(t.due_date))
    );
    meta.appendChild(due);
  }

  if (t.remind_at) {
    const rem = document.createElement('span');
    rem.className = 'remind-tag' + (t.reminded ? ' sent' : '');
    rem.innerHTML = ICONS.bell;
    rem.appendChild(
      document.createTextNode(t.reminded ? `تم التذكير — ${formatDateTime(t.remind_at)}` : formatDateTime(t.remind_at))
    );
    meta.appendChild(rem);
  }

  // من أضاف المهمة (في القوائم المشتركة)
  if (inSharedList && t.owner_name) {
    const owner = document.createElement('span');
    owner.className = 'owner-tag';
    owner.innerHTML = ICONS.user;
    owner.appendChild(document.createTextNode(t.owner_name));
    meta.appendChild(owner);
  }

  body.appendChild(meta);
  li.appendChild(body);

  const actions = document.createElement('div');
  actions.className = 'task-actions';

  const sel = document.createElement('select');
  sel.className = 'status-select';
  for (const [val, label] of Object.entries(STATUS_LABELS)) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    if (val === t.status) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener('change', () => updateTask(t.id, { status: sel.value }));
  actions.appendChild(sel);

  const editBtn = document.createElement('button');
  editBtn.className = 'icon-btn';
  editBtn.title = 'تعديل';
  editBtn.innerHTML = ICONS.edit;
  editBtn.addEventListener('click', () => {
    editingId = t.id;
    loadTasks();
  });
  actions.appendChild(editBtn);

  const delBtn = document.createElement('button');
  delBtn.className = 'icon-btn danger';
  delBtn.title = 'حذف';
  delBtn.innerHTML = ICONS.trash;
  delBtn.addEventListener('click', () => deleteTask(t));
  actions.appendChild(delBtn);

  li.appendChild(actions);
  return li;
}

function buildEditCard(t) {
  const li = document.createElement('li');
  li.className = 'task';

  const wrap = document.createElement('div');
  wrap.className = 'task-edit';

  wrap.innerHTML = `
    <input type="text" class="edit-title" placeholder="عنوان المهمة" maxlength="200" />
    <textarea class="edit-desc" placeholder="تفاصيل (اختياري)"></textarea>
    <div class="edit-grid">
      <select class="edit-status">
        ${Object.entries(STATUS_LABELS)
          .map(([v, l]) => `<option value="${v}" ${v === t.status ? 'selected' : ''}>${l}</option>`)
          .join('')}
      </select>
      <select class="edit-priority">
        ${Object.entries(PRIORITY_LABELS)
          .map(([v, l]) => `<option value="${v}" ${v === t.priority ? 'selected' : ''}>${l}</option>`)
          .join('')}
      </select>
      <input type="date" class="edit-due" />
    </div>
    <div class="edit-remind-wrap">
      <label>⏰ وقت التذكير:</label>
      <input type="datetime-local" class="edit-remind" />
    </div>
    <div class="edit-actions">
      <button class="btn-primary" type="button">حفظ</button>
      <button class="btn-ghost" type="button">إلغاء</button>
    </div>
  `;

  wrap.querySelector('.edit-title').value = t.title;
  wrap.querySelector('.edit-desc').value = t.description;
  wrap.querySelector('.edit-due').value = t.due_date || '';
  wrap.querySelector('.edit-remind').value = toLocalInputValue(t.remind_at);

  wrap.querySelector('.btn-primary').addEventListener('click', async () => {
    const title = wrap.querySelector('.edit-title').value.trim();
    if (!title) return toast('عنوان المهمة مطلوب');
    const remindVal = wrap.querySelector('.edit-remind').value;
    const data = {
      title,
      description: wrap.querySelector('.edit-desc').value.trim(),
      status: wrap.querySelector('.edit-status').value,
      priority: wrap.querySelector('.edit-priority').value,
      due_date: wrap.querySelector('.edit-due').value || null,
      remind_at: remindVal ? new Date(remindVal).toISOString() : null,
    };
    try {
      await updateTask(t.id, data);
      editingId = null;
      toast('تم حفظ التعديلات');
    } catch (e) {
      toast(e.message);
    }
  });

  wrap.querySelector('.btn-ghost').addEventListener('click', () => {
    editingId = null;
    loadTasks();
  });

  li.appendChild(wrap);
  return li;
}

// ============ عمليات المهام ============
function toggleDone(t) {
  updateTask(t.id, { status: t.status === 'done' ? 'todo' : 'done' });
}

async function updateTask(id, data) {
  try {
    await api(`/api/tasks/${id}`, { method: 'PUT', body: data });
    loadCurrentView();
    loadNotifications();
  } catch (e) {
    toast(e.message);
  }
}

async function deleteTask(t) {
  if (!confirm(`حذف المهمة "${t.title}"؟`)) return;
  try {
    await api(`/api/tasks/${t.id}`, { method: 'DELETE' });
    if (editingId === t.id) editingId = null;
    loadCurrentView();
    loadNotifications();
    toast('تم حذف المهمة');
  } catch (e) {
    toast(e.message);
  }
}

// ============ إنشاء مهمة + تذكير سريع ============
function updateRemindToggleState() {
  const hasVal = !!$('#newTaskRemindAt').value;
  $('#newTaskRemindToggle').classList.toggle('has-remind', hasVal);
}

$('#newTaskRemindToggle').addEventListener('click', () => {
  const row = $('#newTaskRemindRow');
  row.classList.toggle('hidden');
  if (!row.classList.contains('hidden') && !$('#newTaskRemindAt').value) {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    $('#newTaskRemindAt').value = toLocalInputValue(d.toISOString());
    updateRemindToggleState();
  }
});

$('#newTaskRemindAt').addEventListener('change', updateRemindToggleState);

document.querySelectorAll('.preset-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = btn.dataset.preset;
    const input = $('#newTaskRemindAt');
    if (p === 'clear') {
      input.value = '';
      $('#newTaskRemindRow').classList.add('hidden');
    } else if (p === '15m') {
      input.value = toLocalInputValue(new Date(Date.now() + 15 * 60 * 1000).toISOString());
    } else if (p === '1h') {
      input.value = toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000).toISOString());
    } else if (p === 'tomorrow') {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      d.setHours(9, 0, 0, 0);
      input.value = toLocalInputValue(d.toISOString());
    }
    updateRemindToggleState();
  });
});

function addTask() {
  const input = $('#newTaskTitle');
  const title = input.value.trim();
  if (!title) return;
  const body = { title };
  if (currentListId) body.list_id = currentListId;
  const remindVal = $('#newTaskRemindAt').value;
  if (remindVal) body.remind_at = new Date(remindVal).toISOString();

  api('/api/tasks', { method: 'POST', body })
    .then(() => {
      input.value = '';
      $('#newTaskRemindAt').value = '';
      $('#newTaskRemindRow').classList.add('hidden');
      updateRemindToggleState();
      loadCurrentView();
      loadNotifications();
      toast(
        body.remind_at
          ? 'تمت إضافة المهمة مع التذكير ⏰'
          : currentListId
            ? 'تمت إضافة المهمة للقائمة المشتركة'
            : 'تمت إضافة المهمة'
      );
    })
    .catch((e) => toast(e.message));
}

$('#addBtn').addEventListener('click', addTask);
$('#newTaskTitle').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addTask();
});

// ============ الفلاتر والبحث ============
$('#chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  currentFilter = chip.dataset.status;
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
  loadTasks();
});

$('#searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    currentSearch = e.target.value.trim();
    loadTasks();
  }, 250);
});

// اختيار القائمة من الشريط الجانبي
$('#personalItem').addEventListener('click', () => selectList(null));

// ============ نافذة إنشاء قائمة ============
$('#createListBtn').addEventListener('click', () => {
  closeDrawer();
  hideFormError($('#listError'));
  $('#listForm').reset();
  openModal('listModal');
  setTimeout(() => $('#listName').focus(), 60);
});

$('#listForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#listError');
  hideFormError(errEl);
  const name = $('#listName').value.trim();
  if (!name) return showFormError(errEl, 'اسم القائمة مطلوب');

  try {
    const { list } = await api('/api/lists', { method: 'POST', body: { name } });
    closeModal('listModal');
    toast('تم إنشاء القائمة الخاصة');
    await loadLists();
    await selectList(list.id);
  } catch (err) {
    showFormError(errEl, err.message);
  }
});

$('#deleteListBtn').addEventListener('click', async () => {
  const list = currentList();
  if (!list) return;
  if (!confirm(`حذف قائمة "${list.name}" وجميع مهامها؟`)) return;
  try {
    await api(`/api/lists/${list.id}`, { method: 'DELETE' });
    currentListId = null;
    toast('تم حذف القائمة');
    await loadLists();
    selectList(null);
  } catch (e) {
    toast(e.message);
  }
});

// ============ نافذة المشاركة (بحث حي بالاسم) ============
let shareMembers = [];

$('#shareBtn').addEventListener('click', async () => {
  const list = currentList();
  if (!list) return;
  shareListId = list.id;
  shareMembers = [];
  $('#shareTitle').textContent = `مشاركة قائمة "${list.name}"`;
  $('#shareSearch').value = '';
  renderMembers();
  openModal('shareModal');
  setTimeout(async () => {
    $('#shareSearch').focus();
    await loadShareResults('');
    const data = await api(`/api/lists/${shareListId}/members`);
    shareMembers = data.members;
    renderMembers();
    renderShareResultsLast();
  }, 60);
});

// البحث الحي: يعرض الأسماء المطابقة أثناء الكتابة (فلترة جزئية)
let lastShareQuery = '';
let lastShareUsers = [];

$('#shareSearch').addEventListener('input', (e) => {
  const q = e.target.value.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadShareResults(q), 150);
});

async function loadShareResults(q) {
  lastShareQuery = q;
  try {
    const { users } = await api(`/api/users?search=${encodeURIComponent(q)}`);
    lastShareUsers = users;
    renderShareResultsLast();
  } catch {}
}

function renderShareResultsLast() {
  renderShareResults(lastShareQuery, lastShareUsers);
}

function renderShareResults(q, users) {
  const wrap = $('#shareResults');
  wrap.innerHTML = '';
  if (!users.length) {
    wrap.innerHTML = `<div class="search-empty">لا توجد نتائج${q ? ' لاسم " ' + escapeHtml(q) + ' "' : ''}</div>`;
    return;
  }
  const memberIds = new Set(shareMembers.map((m) => m.id));
  for (const u of users) {
    const row = document.createElement('div');
    row.className = 'share-result';

    const avatar = document.createElement('div');
    avatar.className = 'user-avatar';
    avatar.textContent = initials(u.full_name || u.username);

    const info = document.createElement('div');
    info.className = 'user-info';
    const nm = document.createElement('div');
    nm.className = 'u-name';
    nm.textContent = u.full_name || u.username;
    const un = document.createElement('div');
    un.className = 'u-username';
    un.textContent = '@' + u.username;
    info.appendChild(nm);
    info.appendChild(un);

    const btn = document.createElement('button');
    btn.className = 'btn-add-member';
    if (memberIds.has(u.id)) {
      btn.textContent = 'أُضيف ✓';
      btn.classList.add('added');
    } else {
      btn.textContent = 'إضافة';
      btn.addEventListener('click', () => addMember(u));
    }

    row.appendChild(avatar);
    row.appendChild(info);
    row.appendChild(btn);
    wrap.appendChild(row);
  }
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

async function addMember(user) {
  try {
    await api(`/api/lists/${shareListId}/members`, { method: 'POST', body: { userId: user.id } });
    toast(`تمت إضافة ${user.full_name || user.username} للقائمة`);
    const data = await api(`/api/lists/${shareListId}/members`);
    shareMembers = data.members;
    renderMembers();
    renderShareResultsLast();
    loadLists();
  } catch (e) {
    toast(e.message);
  }
}

async function loadMembers() {
  try {
    const data = await api(`/api/lists/${shareListId}/members`);
    shareMembers = data.members;
    renderMembers();
  } catch {}
}

function renderMembers() {
  const wrap = $('#memberList');
  wrap.innerHTML = '';
  $('#memberCount').textContent = shareMembers.length;
  if (!shareMembers.length) {
    wrap.innerHTML = '<div class="search-empty">لا يوجد أعضاء بعد</div>';
    return;
  }
  const list = currentList();
  for (const m of shareMembers) {
    const row = document.createElement('div');
    row.className = 'member-row';

    const avatar = document.createElement('div');
    avatar.className = 'user-avatar';
    avatar.textContent = initials(m.full_name || m.username);

    const info = document.createElement('div');
    info.className = 'user-info';
    const nm = document.createElement('div');
    nm.className = 'u-name';
    nm.textContent = m.full_name || m.username;
    const un = document.createElement('div');
    un.className = 'u-username';
    un.textContent = '@' + m.username;
    info.appendChild(nm);
    info.appendChild(un);

    row.appendChild(avatar);
    row.appendChild(info);

    if (m.role === 'admin') {
      const role = document.createElement('span');
      role.className = 'u-role';
      role.textContent = 'مدير';
      row.appendChild(role);
    }
    if (list && list.created_by === m.id) {
      const cr = document.createElement('span');
      cr.className = 'u-creator';
      cr.textContent = 'المُنشئ';
      row.appendChild(cr);
    }

    const canRemove =
      (list && list.created_by === me.id) || me.role === 'admin' || m.id === me.id;
    if (canRemove && list && list.created_by !== m.id) {
      const btn = document.createElement('button');
      btn.className = 'btn-remove';
      btn.textContent = m.id === me.id ? 'مغادرة' : 'إزالة';
      btn.addEventListener('click', () => removeMember(m));
      row.appendChild(btn);
    }

    wrap.appendChild(row);
  }
}

async function removeMember(m) {
  try {
    await api(`/api/lists/${shareListId}/members/${m.id}`, { method: 'DELETE' });
    toast(m.id === me.id ? 'غادرت القائمة' : 'تمت إزالة العضو');
    const data = await api(`/api/lists/${shareListId}/members`);
    shareMembers = data.members;
    renderMembers();
    renderShareResultsLast();
    loadLists();
    if (m.id === me.id) {
      closeModal('shareModal');
      selectList(null);
    }
  } catch (e) {
    toast(e.message);
  }
}

// ============ إدارة المستخدمين (مدير) ============
$('#manageUsersBtn').addEventListener('click', async () => {
  closeDrawer();
  hideFormError($('#userError'));
  $('#userForm').reset();
  openModal('usersModal');
  await loadUsers();
  setTimeout(() => $('#newUserName').focus(), 60);
});

async function loadUsers() {
  try {
    const { users } = await api(`/api/users?search=`);
    const wrap = $('#usersList');
    wrap.innerHTML = '';
    $('#usersCount').textContent = users.length;
    for (const u of users) {
      const row = document.createElement('div');
      row.className = 'member-row';

      const avatar = document.createElement('div');
      avatar.className = 'user-avatar';
      avatar.textContent = initials(u.full_name || u.username);

      const info = document.createElement('div');
      info.className = 'user-info';
      const nm = document.createElement('div');
      nm.className = 'u-name';
      nm.textContent = (u.full_name || u.username) + (u.id === me.id ? ' (أنت)' : '');
      const un = document.createElement('div');
      un.className = 'u-username';
      un.textContent = '@' + u.username;
      info.appendChild(nm);
      info.appendChild(un);

      row.appendChild(avatar);
      row.appendChild(info);

      if (u.role === 'admin') {
        const role = document.createElement('span');
        role.className = 'u-role';
        role.textContent = 'مدير';
        row.appendChild(role);
      }

      if (u.id !== me.id) {
        const btn = document.createElement('button');
        btn.className = 'btn-remove';
        btn.textContent = 'حذف';
        btn.addEventListener('click', () => deleteUser(u));
        row.appendChild(btn);
      }
      wrap.appendChild(row);
    }
  } catch (e) {
    toast(e.message);
  }
}

$('#userForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#userError');
  hideFormError(errEl);
  const fullName = $('#newUserName').value.trim();
  const username = $('#newUserUsername').value.trim();
  const password = $('#newUserPassword').value;

  if (!fullName) return showFormError(errEl, 'الاسم الكامل مطلوب');
  if (username.length < 3) return showFormError(errEl, 'اسم المستخدم 3 أحرف على الأقل');
  if (password.length < 6) return showFormError(errEl, 'كلمة المرور 6 أحرف على الأقل');

  try {
    await api('/api/users', { method: 'POST', body: { fullName, username, password } });
    $('#userForm').reset();
    toast('تم إنشاء الحساب — يمكنك الآن مشاركته مع الموظف');
    await loadUsers();
  } catch (err) {
    showFormError(errEl, err.message);
  }
});

async function deleteUser(u) {
  if (!confirm(`حذف حساب "${u.full_name || u.username}" وجميع مهامه الشخصية؟`)) return;
  try {
    await api(`/api/users/${u.id}`, { method: 'DELETE' });
    toast('تم حذف الحساب');
    await loadUsers();
    loadLists();
  } catch (e) {
    toast(e.message);
  }
}

// ============ النوافذ المنبثقة ============
function openModal(id) {
  $('#' + id).classList.remove('hidden');
}

function closeModal(id) {
  $('#' + id).classList.add('hidden');
}

document.querySelectorAll('.modal-close, [data-close]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});

document.querySelectorAll('.modal-overlay').forEach((ov) => {
  ov.addEventListener('mousedown', (e) => {
    if (e.target === ov) ov.classList.add('hidden');
  });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay, #themeMenu').forEach((el) => el.classList.add('hidden'));
  }
});

// ============ تبديل الثيم ============
$('#themeBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#themeMenu').classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
  const menu = $('#themeMenu');
  if (!menu.classList.contains('hidden') && !e.target.closest('#themeMenu') && !e.target.closest('#themeBtn')) {
    menu.classList.add('hidden');
  }
});

document.querySelectorAll('.theme-option').forEach((o) => {
  o.addEventListener('click', () => {
    applyTheme(o.dataset.setTheme);
    $('#themeMenu').classList.add('hidden');
  });
});

// ============ تثبيت الصفحة والتطبيق (ثابت داخل الموقع) ============
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
let deferredInstallPrompt = null;

function refreshInstallBoxes() {
  // داخل تطبيق أندرويد المثبّت لا حاجة لإظهار قسم التحميل
  const hideBoxes = isAndroidNative();
  document.querySelectorAll('.js-install-box').forEach((box) => {
    box.classList.toggle('hidden', hideBoxes);
  });
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

function showPwaGuide() {
  const body = $('#pwaGuideBody');
  if (isIOS) {
    body.innerHTML = `
      <p><strong>لتثبيت "مكتب" على آيفون:</strong></p>
      <ol>
        <li>افتح الموقع في متصفح <strong>Safari</strong>.</li>
        <li>اضغط زر <strong>المشاركة</strong> (المربع مع السهم للأعلى) أسفل الشاشة.</li>
        <li>اختر <strong>"إضافة إلى الشاشة الرئيسية"</strong> ثم اضغط <strong>إضافة</strong>.</li>
      </ol>
    `;
  } else {
    body.innerHTML = `
      <p><strong>لتثبيت "مكتب" على جهازك:</strong></p>
      <ol>
        <li>في <strong>Chrome / Edge</strong> على الجوال: افتح قائمة المتصفح (⋮) واختر <strong>"تثبيت التطبيق"</strong> أو <strong>"إضافة إلى الشاشة الرئيسية"</strong>.</li>
        <li>أو حمّل <strong>تطبيق أندرويد (APK)</strong> مباشرة من الزر بالأسفل وثبّته على جوالك مع إشعارات وتذكيرات كاملة.</li>
      </ol>
    `;
  }
  openModal('pwaGuideModal');
}

document.querySelectorAll('.js-install-pwa').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.then((choice) => {
        if (choice && choice.outcome === 'accepted') {
          toast('جاري تثبيت التطبيق على جهازك ✓');
          deferredInstallPrompt = null;
        }
      });
    } else if (isStandalone) {
      toast('التطبيق مثبّت ويعمل على جهازك بالفعل ✓');
    } else {
      showPwaGuide();
    }
  });
});

refreshInstallBoxes();

// تسجيل الـ Service Worker (عمل دون إنترنت + Web Push)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// ============ إنشاء حساب المدير والدخول والخروج ============
$('#setupForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#setupError');
  hideFormError(errEl);

  const fullName = $('#setupName').value.trim();
  const username = $('#setupUsername').value.trim();
  const password = $('#setupPassword').value;
  const confirm = $('#setupConfirm').value;

  if (!fullName) return showFormError(errEl, 'الاسم الكامل مطلوب');
  if (username.length < 3) return showFormError(errEl, 'اسم المستخدم 3 أحرف على الأقل');
  if (password.length < 6) return showFormError(errEl, 'كلمة المرور 6 أحرف على الأقل');
  if (password !== confirm) return showFormError(errEl, 'كلمتا المرور غير متطابقتين');

  const btn = $('#setupBtn');
  btn.disabled = true;
  try {
    const { user } = await api('/api/setup', { method: 'POST', body: { fullName, username, password } });
    enterApp(user);
  } catch (err) {
    showFormError(errEl, err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#loginError');
  hideFormError(errEl);

  const username = $('#loginUsername').value.trim();
  const password = $('#loginPassword').value;
  if (!username || !password) return showFormError(errEl, 'اسم المستخدم وكلمة المرور مطلوبان');

  const btn = $('#loginBtn');
  btn.disabled = true;
  try {
    const { user } = await api('/api/login', { method: 'POST', body: { username, password } });
    $('#loginForm').reset();
    enterApp(user);
  } catch (err) {
    showFormError(errEl, err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#goRegisterBtn').addEventListener('click', () => {
  hideFormError($('#regError'));
  $('#registerForm').reset();
  show('#view-register');
  setTimeout(() => $('#regName').focus(), 60);
});

$('#goLoginBtn').addEventListener('click', () => {
  hideFormError($('#loginError'));
  show('#view-login');
  setTimeout(() => $('#loginUsername').focus(), 60);
});

$('#registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#regError');
  hideFormError(errEl);

  const fullName = $('#regName').value.trim();
  const username = $('#regUsername').value.trim();
  const password = $('#regPassword').value;
  const confirm = $('#regConfirm').value;

  if (!fullName) return showFormError(errEl, 'الاسم الكامل مطلوب');
  if (username.length < 3) return showFormError(errEl, 'اسم المستخدم 3 أحرف على الأقل');
  if (password.length < 6) return showFormError(errEl, 'كلمة المرور 6 أحرف على الأقل');
  if (password !== confirm) return showFormError(errEl, 'كلمتا المرور غير متطابقتين');

  const btn = $('#regBtn');
  btn.disabled = true;
  try {
    const { user } = await api('/api/register', { method: 'POST', body: { fullName, username, password } });
    $('#registerForm').reset();
    toast('أهلاً بك! تم إنشاء حسابك بنجاح');
    enterApp(user);
  } catch (err) {
    showFormError(errEl, err.message);
  } finally {
    btn.disabled = false;
  }
});

async function doLogout() {
  closeDrawer();
  closeNotificationStream();
  try {
    if (isAndroidNative() && typeof window.AndroidBridge.onAuthStateChanged === 'function') {
      window.AndroidBridge.onAuthStateChanged(false);
    }
  } catch {}
  try {
    await api('/api/logout', { method: 'POST' });
  } catch {}
  location.reload();
}

on('#logoutBtn', 'click', doLogout);
on('#drawerLogoutBtn', 'click', doLogout);
on('#mobileMenuBtn', 'click', openDrawer);
on('#drawerCloseBtn', 'click', closeDrawer);
on('#drawerBackdrop', 'click', closeDrawer);

// ============ الإشعارات والتذكيرات (Web Push + SSE + Android) ============
let notifStream = null;
let cachedNotifications = [];
let hasActiveWebPush = false;

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function playNotificationBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch {}
}

function closeNotificationStream() {
  if (notifStream) {
    try {
      notifStream.close();
    } catch {}
    notifStream = null;
  }
}

function connectNotificationStream() {
  closeNotificationStream();
  if (!me || typeof EventSource === 'undefined') return;
  try {
    notifStream = new EventSource('/api/notifications/stream');
    notifStream.addEventListener('notification', (ev) => {
      try {
        const n = JSON.parse(ev.data);
        toast(`${n.title}${n.body ? ' — ' + n.body : ''}`);
        playNotificationBeep();
        if (isAndroidNative() && typeof window.AndroidBridge.showNotification === 'function') {
          window.AndroidBridge.showNotification(n.title || 'مكتب', n.body || '', Number(n.id) || Date.now());
        } else if (
          !hasActiveWebPush &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          new Notification(n.title || 'مكتب', { body: n.body || '', icon: '/icons/icon-192.png' });
        }
        loadNotifications();
      } catch {}
    });
  } catch {}
}

async function initNotificationsForUser() {
  try {
    if (isAndroidNative() && typeof window.AndroidBridge.onAuthStateChanged === 'function') {
      window.AndroidBridge.onAuthStateChanged(true);
    }
  } catch {}
  connectNotificationStream();
  await loadNotifications();
  await refreshPushStatus(true);
}

async function loadNotifications() {
  if (!me) return;
  try {
    const data = await api('/api/notifications');
    cachedNotifications = data.notifications || [];
    const count = Number(data.unreadCount || 0);
    const badge = $('#notifBadge');
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.classList.toggle('hidden', count <= 0);
    renderNotifications();

    // مزامنة التذكيرات القادمة مع تطبيق أندرويد (AlarmManager)
    if (isAndroidNative() && typeof window.AndroidBridge.syncReminders === 'function') {
      window.AndroidBridge.syncReminders(JSON.stringify(data.upcomingReminders || []));
    }
  } catch {}
}

function renderNotifications() {
  const wrap = $('#notifList');
  if (!wrap) return;
  wrap.innerHTML = '';
  if (!cachedNotifications.length) {
    wrap.innerHTML = '<div class="search-empty">لا توجد إشعارات بعد</div>';
    return;
  }
  for (const n of cachedNotifications) {
    const item = document.createElement('div');
    item.className = 'notif-item' + (n.is_read ? '' : ' unread');

    if (!n.is_read) {
      const dot = document.createElement('span');
      dot.className = 'notif-dot';
      item.appendChild(dot);
    }

    const body = document.createElement('div');
    body.className = 'notif-item-body';
    const title = document.createElement('div');
    title.className = 'notif-item-title';
    title.textContent = n.title;
    const desc = document.createElement('div');
    desc.className = 'notif-item-desc';
    desc.textContent = n.body;
    const time = document.createElement('div');
    time.className = 'notif-item-time';
    time.textContent = formatNotifTime(n.created_at);

    body.appendChild(title);
    if (n.body) body.appendChild(desc);
    body.appendChild(time);
    item.appendChild(body);

    item.addEventListener('click', async () => {
      if (!n.is_read) {
        await api(`/api/notifications/${n.id}/read`, { method: 'POST' }).catch(() => {});
        loadNotifications();
      }
    });
    wrap.appendChild(item);
  }
}

async function subscribeWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    throw new Error('المتصفح لا يدعم إشعارات الخلفية');
  }
  const { publicKey } = await api('/api/push/vapid-public-key');
  if (!publicKey) throw new Error('مفتاح الإشعارات غير متوفر على الخادم');

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  await api('/api/push/subscribe', { method: 'POST', body: sub.toJSON() });
  hasActiveWebPush = true;
}

async function refreshPushStatus(silentResync = false) {
  const titleEl = $('#pushStatusTitle');
  const descEl = $('#pushStatusDesc');
  const btn = $('#enablePushBtn');
  if (!titleEl || !descEl || !btn) return;

  if (isAndroidNative()) {
    const granted =
      typeof window.AndroidBridge.hasNotificationPermission === 'function' &&
      window.AndroidBridge.hasNotificationPermission();
    if (granted) {
      titleEl.textContent = 'إشعارات تطبيق أندرويد مفعّلة ✓';
      descEl.textContent = 'ستصلك التذكيرات وإشعارات القوائم المشتركة حتى عند إغلاق التطبيق.';
      btn.textContent = 'مفعّلة ✓';
      btn.disabled = true;
    } else {
      titleEl.textContent = 'إشعارات تطبيق أندرويد غير مفعّلة';
      descEl.textContent = 'اضغط تفعيل لمنح صلاحية الإشعارات والتذكيرات.';
      btn.textContent = 'تفعيل';
      btn.disabled = false;
    }
    return;
  }

  if (!('Notification' in window)) {
    titleEl.textContent = 'الإشعارات غير مدعومة في هذا المتصفح';
    descEl.textContent = isIOS
      ? 'على آيفون: أضف التطبيق إلى الشاشة الرئيسية أولاً لتفعيل الإشعارات.'
      : 'يمكنك متابعة الإشعارات من داخل التطبيق مباشرة.';
    btn.classList.add('hidden');
    return;
  }

  btn.classList.remove('hidden');
  if (Notification.permission === 'denied') {
    titleEl.textContent = 'الإشعارات محظورة من إعدادات المتصفح';
    descEl.textContent = 'يرجى السماح بالإشعارات لهذا الموقع من إعدادات المتصفح ثم إعادة المحاولة.';
    btn.textContent = 'محظورة';
    btn.disabled = true;
    return;
  }

  if (Notification.permission === 'granted') {
    if (silentResync && 'serviceWorker' in navigator && 'PushManager' in window) {
      subscribeWebPush().catch(() => {});
    }
    titleEl.textContent = 'إشعارات الجهاز مفعّلة ✓';
    descEl.textContent = 'ستصلك تذكيرات المهام وإشعارات الفريق تلقائياً على هذا الجهاز.';
    btn.textContent = 'مفعّلة ✓';
    btn.disabled = true;
    return;
  }

  titleEl.textContent = 'إشعارات الجهاز غير مفعّلة';
  descEl.textContent = 'فعّل الإشعارات لتصلك التذكيرات حتى عند إغلاق المتصفح.';
  btn.textContent = 'تفعيل';
  btn.disabled = false;
}

// استقبال تحديث الصلاحية من تطبيق أندرويد
window.onAndroidNotificationPermission = () => {
  refreshPushStatus(false);
  loadNotifications();
};

function switchNotifTab(tab) {
  stopWaQrPoll();
  document.querySelectorAll('#notifTabs .modal-tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  if ($('#notifTabInbox')) $('#notifTabInbox').classList.toggle('hidden', tab !== 'inbox');
  if ($('#notifTabPrefs')) $('#notifTabPrefs').classList.toggle('hidden', tab !== 'prefs');
  if ($('#notifTabGateway')) $('#notifTabGateway').classList.toggle('hidden', tab !== 'gateway');
  if (tab === 'prefs') loadReminderPrefs();
  if (tab === 'gateway' && me && me.role === 'admin') {
    loadAdminWaConfig();
    refreshWaLiveStatus();
  }
}

document.querySelectorAll('#notifTabs .modal-tab').forEach((btn) => {
  btn.addEventListener('click', () => switchNotifTab(btn.dataset.tab));
});

function toggleQuietInputs() {
  const enabled = $('#prefQuietEnabled') && $('#prefQuietEnabled').checked;
  if ($('#quietHoursRow')) $('#quietHoursRow').style.opacity = enabled ? '1' : '0.45';
}

function toggleDailyInput() {
  const enabled = $('#prefDailyEnabled') && $('#prefDailyEnabled').checked;
  if ($('#prefDailyTime')) $('#prefDailyTime').disabled = !enabled;
}

on('#prefQuietEnabled', 'change', toggleQuietInputs);
on('#prefDailyEnabled', 'change', toggleDailyInput);

async function loadReminderPrefs() {
  try {
    const data = await api('/api/settings/reminders');
    const s = data.settings || {};
    if ($('#prefWaEnabled')) $('#prefWaEnabled').checked = !!s.whatsappEnabled;
    if ($('#prefWaPhone')) $('#prefWaPhone').value = s.whatsappPhone || '';
    if ($('#prefLeadMinutes')) $('#prefLeadMinutes').value = String(s.reminderLeadMinutes || 0);
    if ($('#prefTimezone')) $('#prefTimezone').value = s.reminderTimezone || 'Asia/Riyadh';
    if ($('#prefDailyEnabled')) $('#prefDailyEnabled').checked = !!s.dailyDigestEnabled;
    if ($('#prefDailyTime')) $('#prefDailyTime').value = s.dailyDigestTime || '09:00';
    if ($('#prefQuietEnabled')) $('#prefQuietEnabled').checked = !!s.quietHoursEnabled;
    if ($('#prefQuietStart')) $('#prefQuietStart').value = s.quietStart || '22:00';
    if ($('#prefQuietEnd')) $('#prefQuietEnd').value = s.quietEnd || '07:00';
    if ($('#prefNotifyShared')) $('#prefNotifyShared').checked = s.notifySharedTasks !== false;
    if ($('#waGatewayNotice')) $('#waGatewayNotice').classList.toggle('hidden', !!data.whatsappGatewayReady);
    toggleQuietInputs();
    toggleDailyInput();
  } catch (e) {
    toast(e.message);
  }
}

on('#reminderPrefsForm', 'submit', async (e) => {
  e.preventDefault();
  const errEl = $('#prefsError');
  hideFormError(errEl);
  const body = {
    whatsappEnabled: $('#prefWaEnabled').checked,
    whatsappPhone: $('#prefWaPhone').value.trim(),
    reminderLeadMinutes: Number($('#prefLeadMinutes').value || 0),
    reminderTimezone: $('#prefTimezone').value,
    dailyDigestEnabled: $('#prefDailyEnabled').checked,
    dailyDigestTime: $('#prefDailyTime').value || '09:00',
    quietHoursEnabled: $('#prefQuietEnabled').checked,
    quietStart: $('#prefQuietStart').value || '22:00',
    quietEnd: $('#prefQuietEnd').value || '07:00',
    notifySharedTasks: $('#prefNotifyShared').checked,
  };
  try {
    const res = await api('/api/settings/reminders', { method: 'PUT', body });
    if (res.settings && $('#prefWaPhone')) $('#prefWaPhone').value = res.settings.whatsappPhone || '';
    toast('تم حفظ إعدادات التذكير والواتساب ✓');
    loadNotifications();
  } catch (err) {
    showFormError(errEl, err.message);
  }
});

on('#testWaBtn', 'click', async () => {
  const errEl = $('#prefsError');
  hideFormError(errEl);
  const phone = ($('#prefWaPhone') && $('#prefWaPhone').value.trim()) || '';
  if (!phone) return showFormError(errEl, 'أدخل رقم الواتساب أولاً قبل التجربة');
  try {
    await api('/api/whatsapp/test', { method: 'POST', body: { whatsappPhone: phone } });
    toast('تم إرسال رسالة الواتساب التجريبية ✅');
  } catch (err) {
    showFormError(errEl, err.message);
  }
});

function updateAdminWaProviderFields() {
  const p = ($('#waProvider') && $('#waProvider').value) || 'native';
  if ($('#waUrlGroup')) $('#waUrlGroup').classList.toggle('hidden', p === 'none' || p === 'meta' || p === 'native');
  if ($('#waSessionGroup')) $('#waSessionGroup').classList.toggle('hidden', p !== 'waha' && p !== 'evolution');
  if ($('#waMetaGroup')) $('#waMetaGroup').classList.toggle('hidden', p !== 'meta');
  if ($('#waKeyGroup')) $('#waKeyGroup').classList.toggle('hidden', p === 'none' || p === 'native');
}

on('#waProvider', 'change', updateAdminWaProviderFields);

async function loadAdminWaConfig() {
  try {
    const { config } = await api('/api/admin/whatsapp');
    if ($('#waProvider')) $('#waProvider').value = config.provider || 'none';
    if ($('#waApiUrl')) $('#waApiUrl').value = config.apiUrl || '';
    if ($('#waSession')) $('#waSession').value = config.session || 'default';
    if ($('#waPhoneNumberId')) $('#waPhoneNumberId').value = config.phoneNumberId || '';
    if ($('#waTemplateName')) $('#waTemplateName').value = config.templateName || '';
    if ($('#waTemplateLang')) $('#waTemplateLang').value = config.templateLang || 'ar';
    if ($('#waApiKey')) $('#waApiKey').value = '';
    if ($('#waKeyStatus')) $('#waKeyStatus').textContent = config.apiKeySet ? '(محفوظ ✓)' : '';
    updateAdminWaProviderFields();
  } catch (e) {
    toast(e.message);
  }
}

on('#adminWaForm', 'submit', async (e) => {
  e.preventDefault();
  const errEl = $('#waAdminError');
  hideFormError(errEl);
  const body = {
    provider: $('#waProvider').value,
    apiUrl: $('#waApiUrl').value.trim(),
    session: $('#waSession').value.trim(),
    phoneNumberId: $('#waPhoneNumberId').value.trim(),
    templateName: $('#waTemplateName').value.trim(),
    templateLang: $('#waTemplateLang').value.trim() || 'ar',
    apiKey: $('#waApiKey').value.trim(),
  };
  try {
    await api('/api/admin/whatsapp', { method: 'PUT', body });
    toast('تم حفظ إعدادات بوابة الواتساب ✓');
    loadAdminWaConfig();
    refreshWaLiveStatus();
  } catch (err) {
    showFormError(errEl, err.message);
  }
});

// ============ ربط الواتساب المدمج (QR + كود 8 أرقام) ============
let waQrPollTimer = null;

function stopWaQrPoll() {
  if (waQrPollTimer) {
    clearInterval(waQrPollTimer);
    waQrPollTimer = null;
  }
}

function startWaPoll() {
  stopWaQrPoll();
  waQrPollTimer = setInterval(async () => {
    const modal = $('#notifModal');
    if (!modal || modal.classList.contains('hidden')) {
      stopWaQrPoll();
      return;
    }
    await refreshWaLiveStatus();
  }, 3000);
}

function renderWaState(st) {
  const pill = $('#waStatusPill');
  const sub = $('#waStatusSub');
  const qrBox = $('#waQrBox');
  const qrImg = $('#waQrImg');
  const codeBox = $('#waPairCodeBox');
  const codeVal = $('#waPairCodeValue');
  const pairSection = $('#waPairSection');
  const logoutBtn = $('#waLogoutBtn');
  const showQrBtn = $('#waShowQrBtn');
  const errEl = $('#waLiveError');
  if (!pill) return;

  hideFormError(errEl);
  pill.className = 'wa-status-pill';

  if (st.connected) {
    stopWaQrPoll();
    pill.classList.add('ok');
    pill.textContent = 'متصل وجاهز ✅';
    const who = st.me && (st.me.name || st.me.id) ? ` (${st.me.name || st.me.id})` : '';
    if (sub) sub.textContent = `واتساب النظام مربوط ويعمل مباشرة لإرسال التذكيرات${who}.`;
    if (qrBox) qrBox.classList.add('hidden');
    if (codeBox) codeBox.classList.add('hidden');
    if (pairSection) pairSection.classList.add('hidden');
    if (showQrBtn) showQrBtn.classList.add('hidden');
    if (logoutBtn) logoutBtn.classList.toggle('hidden', st.provider !== 'native');
    return;
  }

  if (pairSection) pairSection.classList.toggle('hidden', st.provider === 'none');
  if (logoutBtn) logoutBtn.classList.add('hidden');

  if (st.status === 'QR' && st.qrDataUrl) {
    pill.classList.add('warn');
    pill.textContent = 'امسح رمز QR 📱';
    if (sub) sub.textContent = 'افتح واتساب ← الأجهزة المرتبطة ← ربط جهاز وامسح الرمز بالأسفل.';
    if (qrImg) qrImg.src = st.qrDataUrl;
    if (qrBox) qrBox.classList.remove('hidden');
    if (codeBox) codeBox.classList.add('hidden');
    if (showQrBtn) showQrBtn.classList.remove('hidden');
    return;
  }

  if (st.status === 'PAIRING' && st.pairingCode) {
    pill.classList.add('warn');
    pill.textContent = 'أدخل كود الربط 🔑';
    if (sub) sub.textContent = 'أدخل الكود التالي في تطبيق واتساب على جوالك خلال دقيقة لإتمام الربط.';
    if (codeVal) codeVal.textContent = st.pairingCode;
    if (codeBox) codeBox.classList.remove('hidden');
    if (qrBox) qrBox.classList.add('hidden');
    if (showQrBtn) showQrBtn.classList.remove('hidden');
    return;
  }

  if (st.status === 'CONNECTING') {
    pill.classList.add('warn');
    pill.textContent = 'جاري الاتصال...';
    if (sub) sub.textContent = 'جاري تجهيز الاتصال مع واتساب...';
    if (showQrBtn) showQrBtn.classList.remove('hidden');
    return;
  }

  if (st.status === 'DISABLED') {
    pill.classList.add('err');
    pill.textContent = 'متوقف';
    if (sub) sub.textContent = 'الربط المباشر متوقف — يمكنك تفعيله من الإعدادات المتقدمة أو استخراج كود الربط مباشرة.';
    if (qrBox) qrBox.classList.add('hidden');
    if (codeBox) codeBox.classList.add('hidden');
    return;
  }

  pill.classList.add('warn');
  pill.textContent = st.status === 'LOGGED_OUT' ? 'تم الفصل' : 'غير مربوط بعد';
  if (sub) sub.textContent = 'أدخل رقم واتساب النظام واضغط «استخراج الكود» أو اضغط «الربط بمسح رمز QR».';
  if (qrBox) qrBox.classList.add('hidden');
  if (codeBox) codeBox.classList.add('hidden');
  if (showQrBtn) showQrBtn.classList.remove('hidden');
  if (st.error) showFormError(errEl, st.error);
}

async function refreshWaLiveStatus() {
  try {
    const st = await api('/api/admin/whatsapp/status');
    renderWaState(st);
  } catch {
    if ($('#waStatusPill')) {
      $('#waStatusPill').className = 'wa-status-pill err';
      $('#waStatusPill').textContent = 'تعذر الفحص';
    }
  }
}

on('#waPairBtn', 'click', async () => {
  const errEl = $('#waLiveError');
  hideFormError(errEl);
  const phone = ($('#waPairPhone') && $('#waPairPhone').value.trim()) || '';
  if (!phone) return showFormError(errEl, 'أدخل رقم الجوال أولاً (مثال: 05xxxxxxxx)');
  const btn = $('#waPairBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'جاري الاستخراج...';
  }
  try {
    const st = await api('/api/admin/whatsapp/pair', { method: 'POST', body: { phone } });
    renderWaState(st);
    startWaPoll();
    toast('تم استخراج كود الربط — أدخله في واتساب الآن');
  } catch (e) {
    showFormError(errEl, e.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'استخراج الكود';
    }
  }
});

on('#waCopyCodeBtn', 'click', async () => {
  const code = ($('#waPairCodeValue') && $('#waPairCodeValue').textContent.trim()) || '';
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code.replace(/-/g, ''));
    toast('تم نسخ كود الربط ✓');
  } catch {
    toast(`الكود: ${code}`);
  }
});

on('#waShowQrBtn', 'click', async () => {
  const errEl = $('#waLiveError');
  hideFormError(errEl);
  const btn = $('#waShowQrBtn');
  if (btn) btn.disabled = true;
  try {
    const st = await api('/api/admin/whatsapp/start', { method: 'POST' });
    renderWaState(st);
    startWaPoll();
  } catch (e) {
    showFormError(errEl, e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
});

on('#waRefreshStatusBtn', 'click', () => refreshWaLiveStatus());

on('#waLogoutBtn', 'click', async () => {
  if (!confirm('فصل رقم الواتساب المرتبط بالنظام؟')) return;
  try {
    await api('/api/admin/whatsapp/logout', { method: 'POST' });
    toast('تم فصل رقم الواتساب');
    refreshWaLiveStatus();
  } catch (e) {
    toast(e.message);
  }
});

$('#notifBtn').addEventListener('click', () => {
  switchNotifTab('inbox');
  openModal('notifModal');
  loadNotifications();
  refreshPushStatus(false);
});

$('#enablePushBtn').addEventListener('click', async () => {
  if (isAndroidNative()) {
    try {
      window.AndroidBridge.requestNotificationPermission();
    } catch {}
    return;
  }
  if (!('Notification' in window)) return toast('المتصفح لا يدعم الإشعارات');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    toast('لم يتم منح صلاحية الإشعارات');
    refreshPushStatus(false);
    return;
  }
  try {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      await subscribeWebPush();
    }
    toast('تم تفعيل الإشعارات بنجاح 🔔');
  } catch (e) {
    toast(e.message || 'تم تفعيل إشعارات المتصفح');
  }
  refreshPushStatus(false);
});

$('#testPushBtn').addEventListener('click', async () => {
  try {
    await api('/api/push/test', { method: 'POST' });
    toast('تم إرسال الإشعار التجريبي 🔔');
    loadNotifications();
  } catch (e) {
    toast(e.message);
  }
});

$('#markAllReadBtn').addEventListener('click', async () => {
  try {
    await api('/api/notifications/read-all', { method: 'POST' });
    loadNotifications();
    toast('تم تحديد جميع الإشعارات كمقروءة');
  } catch (e) {
    toast(e.message);
  }
});

// ============ بدء التشغيل ============
boot();

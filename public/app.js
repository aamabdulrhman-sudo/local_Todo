/* ============ أدوات عامة ============ */
const $ = (s) => document.querySelector(s);

/* ============ الثيمات ============ */
const THEME_KEY = 'office-theme';

const THEME_COLORS = {
  blue: '#2563eb',
  dark: '#0e1526',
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
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', THEME_COLORS[t] || '#2563eb');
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
  document
    .querySelectorAll('.view, .auth-view, .app-view')
    .forEach((v) => v.classList.add('hidden'));
  $(viewId).classList.remove('hidden');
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
    toast('تعذر الاتصال بالخادم');
  }
}

function enterApp(user) {
  me = user;
  currentListId = null;
  editingId = null;
  $('#userName').textContent = user.fullName || user.username;
  $('#roleBadge').classList.toggle('hidden', user.role !== 'admin');
  $('#adminSection').classList.toggle('hidden', user.role !== 'admin');
  show('#view-app');
  loadLists();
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

    const vis = document.createElement('span');
    vis.className = 'list-vis';
    vis.textContent = l.visibility === 'public' ? 'عامة' : 'خاصة';

    const count = document.createElement('span');
    count.className = 'list-count';
    count.textContent = l.task_count;

    btn.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>';
    const name = document.createElement('span');
    name.className = 'list-item-name';
    name.textContent = l.name;
    btn.appendChild(name);
    btn.appendChild(vis);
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
  document.querySelectorAll('#chips .chip').forEach((c) => c.classList.toggle('active', c.dataset.status === 'all'));
  $('#searchInput').value = '';
  renderSideLists();
  loadCurrentView();
}

function loadCurrentView() {
  const list = currentList();
  $('#viewTitle').textContent = list ? list.name : 'مهامي';
  const isManager =
    list && (list.created_by === me.id || me.role === 'admin');
  $('#viewSub').textContent = list
    ? list.visibility === 'public'
      ? 'قائمة عامة — متاحة لجميع المستخدمين'
      : `قائمة خاصة — ${list.member_count} ${list.member_count === 1 ? 'عضو' : 'أعضاء'}`
    : 'مهامك الشخصية الخاصة بك';
  $('#shareBtn').classList.toggle('hidden', !(list && list.visibility === 'private' && isManager));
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
  li.className = 'task' + (t.status === 'done' ? ' done' : '');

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
    <div class="edit-actions">
      <button class="btn-primary" type="button">حفظ</button>
      <button class="btn-ghost" type="button">إلغاء</button>
    </div>
  `;

  wrap.querySelector('.edit-title').value = t.title;
  wrap.querySelector('.edit-desc').value = t.description;
  wrap.querySelector('.edit-due').value = t.due_date || '';

  wrap.querySelector('.btn-primary').addEventListener('click', async () => {
    const title = wrap.querySelector('.edit-title').value.trim();
    if (!title) return toast('عنوان المهمة مطلوب');
    const data = {
      title,
      description: wrap.querySelector('.edit-desc').value.trim(),
      status: wrap.querySelector('.edit-status').value,
      priority: wrap.querySelector('.edit-priority').value,
      due_date: wrap.querySelector('.edit-due').value || null,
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
    toast('تم حذف المهمة');
  } catch (e) {
    toast(e.message);
  }
}

// ============ إنشاء مهمة ============
function addTask() {
  const input = $('#newTaskTitle');
  const title = input.value.trim();
  if (!title) return;
  const body = { title };
  if (currentListId) body.list_id = currentListId;
  api('/api/tasks', { method: 'POST', body })
    .then(() => {
      input.value = '';
      loadCurrentView();
      toast(currentListId ? 'تمت إضافة المهمة للقائمة المشتركة' : 'تمت إضافة المهمة');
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
  const visibility = document.querySelector('input[name="visibility"]:checked').value;
  if (!name) return showFormError(errEl, 'اسم القائمة مطلوب');

  try {
    const { list } = await api('/api/lists', { method: 'POST', body: { name, visibility } });
    closeModal('listModal');
    toast('تم إنشاء القائمة');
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

// ============ تثبيت التطبيق (PWA) ============
const isStandalone =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
let deferredInstallPrompt = null;

// الإغلاق مؤقت (الجلسة الحالية فقط) — الإشعار يعود في كل زيارة حتى التثبيت
function sessionInstallDismissed() {
  try {
    return sessionStorage.getItem('office-install-dismissed') === '1';
  } catch {
    return false;
  }
}

function installAvailable() {
  return !isStandalone && (isIOS || !!deferredInstallPrompt);
}

function maybeShowInstallBanner() {
  if (!installAvailable()) return;
  if (sessionInstallDismissed()) return;

  if (deferredInstallPrompt) {
    // أجهزة تدعم التثبيت المباشر (أندرويد / سطح المكتب)
    $('#installBannerHint').textContent = 'لتجربة أفضل: يعمل التطبيق دون متصفح ودون إنترنت';
    $('#installInstallBtn').classList.remove('hidden');
  } else {
    $('#installBannerHint').textContent = 'من Safari: اضغط زر المشاركة ثم "إضافة إلى الشاشة الرئيسية"';
  }
  $('#installBanner').classList.remove('hidden');
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  refreshInstallUI();
});

function refreshInstallUI() {
  // زر دائم في الشريط العلوي لإعادة الإشعار في أي وقت
  $('#topbarInstallBtn').classList.toggle('hidden', !installAvailable());
  maybeShowInstallBanner();
}

$('#installCloseBtn').addEventListener('click', () => {
  $('#installBanner').classList.add('hidden');
  try {
    sessionStorage.setItem('office-install-dismissed', '1');
  } catch {}
});

$('#installInstallBtn').addEventListener('click', () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  deferredInstallPrompt.userChoice.then((choice) => {
    if (choice && choice.outcome === 'accepted') {
      $('#installBanner').classList.add('hidden');
    }
  });
});

// زر التثبيت في الشريط العلوي: يعيد الإشعار (أو يفتح التثبيت مباشرة)
$('#topbarInstallBtn').addEventListener('click', () => {
  try {
    sessionStorage.removeItem('office-install-dismissed');
  } catch {}
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
  } else {
    maybeShowInstallBanner();
  }
});

refreshInstallUI();

// تسجيل الـ Service Worker (عمل دون إنترنت)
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

$('#logoutBtn').addEventListener('click', async () => {
  try {
    await api('/api/logout', { method: 'POST' });
  } catch {}
  location.reload();
});

// ============ بدء التشغيل ============
boot();

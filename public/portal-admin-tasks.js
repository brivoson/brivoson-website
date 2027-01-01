'use strict';

(async function () {
  const BASE_PATH = '/portal/admin/tasks';
  const API_BASE = '/api/portal/admin/tasks';

  const TYPE_LABELS = {
    task: 'Task',
    bug: 'Bug',
    feature: 'Feature',
    work_request: 'Work Request',
  };

  const STATUS_LABELS = {
    backlog: 'Backlog',
    todo: 'To Do',
    in_progress: 'In Progress',
    in_review: 'In Review',
    done: 'Done',
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatAgo(isoOrSql) {
    if (!isoOrSql) return '';
    const norm = String(isoOrSql).includes('T') ? isoOrSql : `${isoOrSql.replace(' ', 'T')}Z`;
    const ts = Date.parse(norm);
    if (Number.isNaN(ts)) return String(isoOrSql);
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return 'just now';
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    if (sec < 86400 * 30) return `${Math.floor(sec / 86400)}d ago`;
    return new Date(ts).toLocaleDateString();
  }

  if (window.DOMPurify) {
    window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') || '';
        const wikiFileMatch = href.match(/^(?:https?:\/\/[^/]+)?(\/api\/portal\/admin\/wiki\/files\/\d+)$/);
        if (wikiFileMatch) {
          const label = (node.textContent || 'file').trim();
          node.setAttribute('href', `/view?src=${encodeURIComponent(wikiFileMatch[1])}&name=${encodeURIComponent(label)}`);
        }
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }

  function renderMarkdown(raw) {
    const text = String(raw || '');
    if (!text.trim()) return '';
    if (window.marked && window.DOMPurify) {
      const html = window.marked.parse(text, { breaks: true, gfm: true });
      const clean = window.DOMPurify.sanitize(html, {
        FORBID_ATTR: ['style'],
        FORBID_TAGS: ['style', 'form'],
      });
      return `<div class="md-body">${clean}</div>`;
    }
    return `<div class="md-body"><p>${esc(text).replace(/\n/g, '<br>')}</p></div>`;
  }

  async function api(url, opts = {}) {
    const isForm = opts.body instanceof FormData;
    const headers = isForm ? { ...(opts.headers || {}) } : { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  const msgEl = document.getElementById('tasks-msg');
  function showMsg(text, isError = false) {
    if (!text) {
      msgEl.classList.add('hidden');
      return;
    }
    msgEl.textContent = text;
    msgEl.className = `banner ${isError ? 'banner-err' : 'banner-ok'}`;
    msgEl.classList.remove('hidden');
  }

  const toastEl = document.getElementById('toast-box');
  let toastTimer = null;
  function toast(text, isError = false) {
    toastEl.textContent = text;
    toastEl.className = `toast-box${isError ? ' err' : ''}`;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  let currentUser = null;
  let meta = null;
  let tasks = [];
  let activeTask = null;
  let editingDescription = false;
  let editingNoteId = null;
  let composerDraft = { body: '', kind: 'comment', client_visible: false, files: [] };

  try {
    const session = await api('/api/auth/me');
    currentUser = session.user || session;
    if (window.initAdminShell) window.initAdminShell(currentUser);
    meta = await api(`${API_BASE}/meta`);
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  const listView = document.getElementById('tasks-list-view');
  const detailView = document.getElementById('task-detail-view');
  const boardView = document.getElementById('board-view');
  const tableView = document.getElementById('table-view');
  const tmProject = document.getElementById('tm-project');
  const tmAssignee = document.getElementById('tm-assignee');

  const PINNED_PROJECT_SLUGS = ['brivoson', 'admin'];
  const PAGE_SIZE = 50;
  const BOARD_LANES = ['todo', 'in_progress', 'in_review'];

  const allProjects = meta.projects || [];
  const projectNameBySlug = new Map(allProjects.map((p) => [p.slug, p.name]));

  for (const p of allProjects) {
    tmProject.insertAdjacentHTML('beforeend', `<option value="${esc(p.slug)}">${esc(p.name)}</option>`);
  }
  for (const s of meta.staff || []) {
    tmAssignee.insertAdjacentHTML(
      'beforeend',
      `<option value="${esc(s.username)}">${esc(s.name)} (@${esc(s.username)})</option>`
    );
  }

  // Filter / view state
  const state = {
    view: 'board', // 'board' | 'backlog' | 'completed'
    project: '',
    scope: 'all', // 'all' | 'mine' | 'pool'
    type: '',
    client: false,
    q: '',
    page: 1,
    mobileLane: 'todo',
  };
  let lastListSearch = '';
  let lastTotal = 0;

  function readStateFromUrl() {
    const sp = new URLSearchParams(window.location.search);
    const v = sp.get('view');
    state.view = ['board', 'backlog', 'completed'].includes(v) ? v : 'board';
    state.project = sp.get('project') || '';
    const sc = sp.get('scope');
    state.scope = ['all', 'mine', 'pool'].includes(sc) ? sc : 'all';
    state.type = sp.get('type') || '';
    state.client = sp.get('client') === '1';
    state.q = sp.get('q') || '';
    state.page = Math.max(1, Number(sp.get('page')) || 1);
  }

  function syncUrlFromState() {
    const sp = new URLSearchParams();
    if (state.view !== 'board') sp.set('view', state.view);
    if (state.project) sp.set('project', state.project);
    if (state.scope !== 'all') sp.set('scope', state.scope);
    if (state.type) sp.set('type', state.type);
    if (state.client) sp.set('client', '1');
    if (state.q) sp.set('q', state.q);
    if (state.view !== 'board' && state.page > 1) sp.set('page', String(state.page));
    const qs = sp.toString();
    lastListSearch = qs ? `?${qs}` : '';
    const nextUrl = `${BASE_PATH}${lastListSearch}`;
    if (window.location.pathname === BASE_PATH && `${window.location.pathname}${window.location.search}` !== nextUrl) {
      history.replaceState(null, '', nextUrl);
    }
  }

  function syncControlsFromState() {
    document.querySelectorAll('[data-view-tab]').forEach((btn) => {
      const active = btn.dataset.viewTab === state.view;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('[data-scope]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.scope === state.scope);
    });
    document.getElementById('filter-type').value = state.type;
    document.getElementById('filter-client').checked = state.client;
    document.getElementById('filter-q').value = state.q;
    updateProjectComboLabel();
    syncMobileLaneUI();
  }

  // ───────────────────────── Searchable Project Combobox ─────────────────────────

  const projCombo = document.getElementById('proj-combo');
  const projComboBtn = document.getElementById('proj-combo-btn');
  const projComboLabel = document.getElementById('proj-combo-label');
  const projComboPanel = document.getElementById('proj-combo-panel');
  const projComboSearch = document.getElementById('proj-combo-search');
  const projComboList = document.getElementById('proj-combo-list');

  function updateProjectComboLabel() {
    if (!state.project) {
      projComboLabel.textContent = 'All projects';
    } else {
      projComboLabel.textContent = projectNameBySlug.get(state.project) || state.project;
    }
  }

  function renderProjectComboOptions(filterText = '') {
    const q = filterText.trim().toLowerCase();
    const matches = allProjects.filter(
      (p) => !q || p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q)
    );
    const pinned = matches.filter((p) => PINNED_PROJECT_SLUGS.includes(p.slug));
    const rest = matches.filter((p) => !PINNED_PROJECT_SLUGS.includes(p.slug));

    const optHtml = (slug, name) => {
      const sel = state.project === slug ? ' selected' : '';
      return `<button type="button" class="proj-combo-opt${sel}" data-proj-opt="${esc(slug)}" role="option" aria-selected="${state.project === slug ? 'true' : 'false'}">
        <span>${esc(name)}</span>
        ${slug ? `<span class="proj-combo-slug">${esc(slug)}</span>` : ''}
      </button>`;
    };

    const parts = [];
    if (!q) parts.push(optHtml('', 'All projects'));
    if (pinned.length) {
      parts.push(...pinned.map((p) => optHtml(p.slug, p.name)));
      if (rest.length) parts.push('<hr class="proj-combo-sep" />');
    }
    if (rest.length) {
      parts.push(...rest.map((p) => optHtml(p.slug, p.name)));
    }
    if (!parts.length) {
      parts.push('<div class="muted" style="padding:8px;font-size:0.82rem;">No matching projects</div>');
    }
    projComboList.innerHTML = parts.join('');
  }

  function closeProjectCombo() {
    projComboPanel.classList.add('hidden');
    projComboBtn.setAttribute('aria-expanded', 'false');
  }

  projComboBtn.addEventListener('click', () => {
    const isOpen = !projComboPanel.classList.contains('hidden');
    if (isOpen) {
      closeProjectCombo();
    } else {
      projComboSearch.value = '';
      renderProjectComboOptions('');
      projComboPanel.classList.remove('hidden');
      projComboBtn.setAttribute('aria-expanded', 'true');
      projComboSearch.focus();
    }
  });

  projComboSearch.addEventListener('input', () => {
    renderProjectComboOptions(projComboSearch.value);
  });

  projComboList.addEventListener('click', (e) => {
    const opt = e.target.closest('[data-proj-opt]');
    if (!opt) return;
    state.project = opt.dataset.projOpt;
    state.page = 1;
    updateProjectComboLabel();
    closeProjectCombo();
    syncUrlFromState();
    loadTasks().catch((err) => showMsg(err.message, true));
  });

  document.addEventListener('click', (e) => {
    if (!projCombo.contains(e.target)) closeProjectCombo();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProjectCombo();
  });

  function currentKeyFromPath() {
    const p = window.location.pathname.replace(/\/+$/, '');
    if (p === BASE_PATH) return null;
    if (p.startsWith(`${BASE_PATH}/`)) {
      return decodeURIComponent(p.slice(BASE_PATH.length + 1));
    }
    return null;
  }

  function navigate(path) {
    const target = path === BASE_PATH && lastListSearch ? `${BASE_PATH}${lastListSearch}` : path;
    if (`${window.location.pathname}${window.location.search}` !== target) {
      history.pushState(null, '', target);
    }
    route().catch((e) => showMsg(e.message, true));
  }

  window.addEventListener('popstate', () => {
    route().catch((e) => showMsg(e.message, true));
  });

  // ───────────────────────── Board & Table Views ─────────────────────────

  function syncMobileLaneUI() {
    document.querySelectorAll('[data-mobile-lane]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mobileLane === state.mobileLane);
    });
    document.querySelectorAll('.board-lane[data-lane]').forEach((lane) => {
      lane.classList.toggle('mobile-active', lane.dataset.lane === state.mobileLane);
    });
  }

  function renderContractPill(t) {
    if (t.contract_status === 'completed' || t.approval_state === 'approved') {
      return '<span class="pill pill-ok">✓ Contract Signed</span>';
    }
    if (t.contract_status === 'pending') {
      return '<span class="pill pill-warn">Pending Signature</span>';
    }
    if (t.contract_status === 'draft') {
      return '<span class="pill pill-muted">Draft Contract</span>';
    }
    if (t.contract_status === 'declined' || t.approval_state === 'declined') {
      return '<span class="pill prio-urgent">Contract Declined</span>';
    }
    if (t.type === 'work_request') {
      return '<span class="pill pill-warn">Needs Contract</span>';
    }
    return `<span class="pill pill-muted">${esc(TYPE_LABELS[t.type] || t.type)}</span>`;
  }

  function renderBoardCard(t) {
    const href = `${BASE_PATH}/${encodeURIComponent(t.task_key)}`;
    const isUnassigned = !t.assignee || !t.assignee.trim();
    const extras = [];
    if (t.due_date) extras.push(`due ${esc(t.due_date)}`);
    if (t.note_count > 0) extras.push(`💬 ${t.note_count}`);
    if (t.attachment_count > 0) extras.push(`📎 ${t.attachment_count}`);

    const statusOptions = (meta.statuses || ['backlog', 'todo', 'in_progress', 'in_review', 'done'])
      .map((s) => `<option value="${s}"${t.status === s ? ' selected' : ''}>${esc(STATUS_LABELS[s] || s)}</option>`)
      .join('');

    return `<article class="task-card" draggable="true" data-card-key="${esc(t.task_key)}" data-card-status="${esc(t.status)}">
      <div class="task-card-top">
        <a href="${href}" class="task-key-link" data-open-key="${esc(t.task_key)}">${esc(t.task_key)}</a>
        <div style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;">
          <span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span>
          ${t.client_visible ? '<span class="pill pill-warn" title="Visible to client">Client</span>' : ''}
        </div>
      </div>

      <a href="${href}" class="task-card-title" data-open-key="${esc(t.task_key)}">${esc(t.title)}</a>

      <div class="task-card-meta">
        <span>${esc(t.project_slug)}</span>
        <span>· ${esc(TYPE_LABELS[t.type] || t.type)}</span>
        ${extras.length ? `<span>· ${extras.join(' · ')}</span>` : ''}
      </div>

      <div class="task-card-foot">
        ${
          isUnassigned
            ? `<button type="button" class="btn btn-xs btn-primary" data-claim-key="${esc(t.task_key)}">Claim</button>`
            : `<span class="mono" style="font-size:0.78rem;">@${esc(t.assignee)}</span>`
        }
        <div class="task-card-actions">
          ${
            t.status === 'in_review'
              ? `<button type="button" class="btn btn-xs btn-ok" data-mark-done="${esc(t.task_key)}" title="Approve and mark Done">✓ Done</button>`
              : ''
          }
          <select class="card-move-sel" data-quick-status="${esc(t.task_key)}" aria-label="Move ${esc(t.task_key)}">
            ${statusOptions}
          </select>
        </div>
      </div>
    </article>`;
  }

  function renderBoard(items) {
    const byLane = { todo: [], in_progress: [], in_review: [] };
    for (const t of items) {
      if (byLane[t.status]) byLane[t.status].push(t);
    }
    for (const lane of BOARD_LANES) {
      const list = byLane[lane];
      const container = document.getElementById(`lane-${lane}`);
      document.getElementById(`lane-cnt-${lane}`).textContent = String(list.length);
      document.getElementById(`mob-cnt-${lane}`).textContent = String(list.length);
      container.innerHTML = list.length
        ? list.map(renderBoardCard).join('')
        : '<div class="lane-empty">No tasks in this lane</div>';
    }
  }

  function renderTable(items, total) {
    const thead = document.getElementById('tasks-thead');
    const tbody = document.querySelector('#tasks-table tbody');
    const isCompleted = state.view === 'completed';

    thead.innerHTML = isCompleted
      ? `<tr>
          <th>Key</th>
          <th>Title</th>
          <th>Project</th>
          <th>Priority</th>
          <th>Assignee</th>
          <th style="text-align:right;">Completed</th>
        </tr>`
      : `<tr>
          <th>Key</th>
          <th>Title</th>
          <th>Contract / Type</th>
          <th>Priority</th>
          <th>Assignee</th>
          <th></th>
        </tr>`;

    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No ${isCompleted ? 'completed' : 'backlog'} tasks match these filters.</td></tr>`;
    } else if (isCompleted) {
      tbody.innerHTML = items
        .map((t) => {
          const href = `${BASE_PATH}/${encodeURIComponent(t.task_key)}`;
          return `<tr class="status-done">
            <td class="mono"><a href="${href}" class="task-key-link" data-open-key="${esc(t.task_key)}">${esc(t.task_key)}</a></td>
            <td>
              <a href="${href}" class="task-link" data-open-key="${esc(t.task_key)}">${esc(t.title)}</a>
              ${t.client_visible ? ' <span class="pill pill-warn">Client</span>' : ''}
            </td>
            <td class="muted">${esc(t.project_slug)}</td>
            <td><span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span></td>
            <td>${t.assignee ? `@${esc(t.assignee)}` : '<span class="muted">—</span>'}</td>
            <td style="text-align:right;white-space:nowrap;">
              <span class="muted" style="font-size:0.78rem;margin-right:8px;">${esc(formatAgo(t.closed_at || t.updated_at))}</span>
              <button type="button" class="btn btn-xs" data-reopen-key="${esc(t.task_key)}">Reopen</button>
            </td>
          </tr>`;
        })
        .join('');
    } else {
      tbody.innerHTML = items
        .map((t) => {
          const href = `${BASE_PATH}/${encodeURIComponent(t.task_key)}`;
          const extras = [];
          if (t.due_date) extras.push(`due ${esc(t.due_date)}`);
          if (t.note_count > 0) extras.push(`💬 ${t.note_count}`);
          if (t.attachment_count > 0) extras.push(`📎 ${t.attachment_count}`);
          const isUnassigned = !t.assignee || !t.assignee.trim();
          return `<tr>
            <td class="mono"><a href="${href}" class="task-key-link" data-open-key="${esc(t.task_key)}">${esc(t.task_key)}</a></td>
            <td>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <a href="${href}" class="task-link" data-open-key="${esc(t.task_key)}">${esc(t.title)}</a>
                ${t.client_visible ? '<span class="pill pill-warn">Client visible</span>' : ''}
              </div>
              <div class="muted" style="font-size:0.78rem;">
                ${esc(t.project_slug)}${extras.length ? ` · ${extras.join(' · ')}` : ''}
              </div>
            </td>
            <td>${renderContractPill(t)}</td>
            <td><span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span></td>
            <td>
              ${
                isUnassigned
                  ? `<button type="button" class="btn btn-xs" data-claim-key="${esc(t.task_key)}">Claim</button>`
                  : `@${esc(t.assignee)}`
              }
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button type="button" class="btn btn-xs btn-primary" data-to-board="${esc(t.task_key)}" title="Move to Board (To Do)">→ Board</button>
            </td>
          </tr>`;
        })
        .join('');
    }

    const pagerBar = document.getElementById('pager-bar');
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (total > PAGE_SIZE) {
      const start = (state.page - 1) * PAGE_SIZE + 1;
      const end = Math.min(total, state.page * PAGE_SIZE);
      document.getElementById('pager-info').textContent = `Showing ${start}–${end} of ${total} (Page ${state.page} of ${totalPages})`;
      document.getElementById('pager-prev').disabled = state.page <= 1;
      document.getElementById('pager-next').disabled = state.page >= totalPages;
      pagerBar.classList.remove('hidden');
    } else {
      pagerBar.classList.add('hidden');
    }
  }

  async function loadTasks() {
    const params = new URLSearchParams();
    params.set('paginated', '1');
    params.set('view', state.view);
    if (state.project) params.set('project', state.project);
    if (state.scope !== 'all') params.set('scope', state.scope);
    if (state.type) params.set('type', state.type);
    if (state.client) params.set('client_visible', '1');
    if (state.q.trim()) params.set('q', state.q.trim());

    if (state.view === 'board') {
      params.set('limit', '250');
    } else {
      params.set('limit', String(PAGE_SIZE));
      params.set('offset', String((state.page - 1) * PAGE_SIZE));
    }

    const data = await api(`${API_BASE}?${params.toString()}`);
    tasks = data.tasks || [];
    lastTotal = Number(data.total) || 0;

    if (data.counts) {
      document.getElementById('count-board').textContent = String(data.counts.board ?? 0);
      document.getElementById('count-backlog').textContent = String(data.counts.backlog ?? 0);
      document.getElementById('count-completed').textContent = String(data.counts.completed ?? 0);
      document.getElementById('count-pool').textContent = String(data.counts.pool ?? 0);
    }

    if (state.view === 'board') {
      boardView.classList.remove('hidden');
      tableView.classList.add('hidden');
      renderBoard(tasks);
    } else {
      boardView.classList.add('hidden');
      tableView.classList.remove('hidden');
      renderTable(tasks, lastTotal);
    }
  }

  // View tab switching
  document.querySelectorAll('[data-view-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.viewTab;
      if (state.view === next) return;
      state.view = next;
      state.page = 1;
      syncControlsFromState();
      syncUrlFromState();
      loadTasks().catch((e) => showMsg(e.message, true));
    });
  });

  // Scope pills
  document.querySelectorAll('[data-scope]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.scope;
      if (state.scope === next) return;
      state.scope = next;
      state.page = 1;
      syncControlsFromState();
      syncUrlFromState();
      loadTasks().catch((e) => showMsg(e.message, true));
    });
  });

  // Mobile lane switcher
  document.querySelectorAll('[data-mobile-lane]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mobileLane = btn.dataset.mobileLane;
      syncMobileLaneUI();
    });
  });

  // Filter controls
  document.getElementById('filter-type').addEventListener('change', (e) => {
    state.type = e.target.value;
    state.page = 1;
    syncUrlFromState();
    loadTasks().catch((err) => showMsg(err.message, true));
  });
  document.getElementById('filter-client').addEventListener('change', (e) => {
    state.client = e.target.checked;
    state.page = 1;
    syncUrlFromState();
    loadTasks().catch((err) => showMsg(err.message, true));
  });
  let qTimer = null;
  document.getElementById('filter-q').addEventListener('input', (e) => {
    state.q = e.target.value;
    state.page = 1;
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      syncUrlFromState();
      loadTasks().catch((err) => showMsg(err.message, true));
    }, 200);
  });

  // Pagination controls
  document.getElementById('pager-prev').addEventListener('click', () => {
    if (state.page <= 1) return;
    state.page -= 1;
    syncUrlFromState();
    loadTasks().catch((err) => showMsg(err.message, true));
  });
  document.getElementById('pager-next').addEventListener('click', () => {
    const totalPages = Math.max(1, Math.ceil(lastTotal / PAGE_SIZE));
    if (state.page >= totalPages) return;
    state.page += 1;
    syncUrlFromState();
    loadTasks().catch((err) => showMsg(err.message, true));
  });

  // Shared card/row interactions (Board + Table)
  async function updateTaskStatus(key, nextStatus, okText = 'Status updated') {
    try {
      await api(`${API_BASE}/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      toast(okText);
      await loadTasks();
    } catch (err) {
      showMsg(err.message, true);
    }
  }

  async function claimTask(key) {
    try {
      await api(`${API_BASE}/${encodeURIComponent(key)}/claim`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      toast(`Claimed ${key}`);
      await loadTasks();
    } catch (err) {
      showMsg(err.message, true);
    }
  }

  listView.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-quick-status]');
    if (!sel) return;
    await updateTaskStatus(sel.dataset.quickStatus, sel.value);
  });

  listView.addEventListener('click', async (e) => {
    const openLink = e.target.closest('[data-open-key]');
    if (openLink && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      navigate(`${BASE_PATH}/${encodeURIComponent(openLink.dataset.openKey)}`);
      return;
    }
    const claimBtn = e.target.closest('[data-claim-key]');
    if (claimBtn) {
      await claimTask(claimBtn.dataset.claimKey);
      return;
    }
    const doneBtn = e.target.closest('[data-mark-done]');
    if (doneBtn) {
      await updateTaskStatus(doneBtn.dataset.markDone, 'done', `Completed ${doneBtn.dataset.markDone}`);
      return;
    }
    const toBoardBtn = e.target.closest('[data-to-board]');
    if (toBoardBtn) {
      await updateTaskStatus(toBoardBtn.dataset.toBoard, 'todo', `Moved ${toBoardBtn.dataset.toBoard} to Board`);
      return;
    }
    const reopenBtn = e.target.closest('[data-reopen-key]');
    if (reopenBtn) {
      await updateTaskStatus(reopenBtn.dataset.reopenKey, 'todo', `Reopened ${reopenBtn.dataset.reopenKey}`);
    }
  });

  // Desktop HTML5 Drag-and-Drop across the 3 lanes
  let draggedKey = null;
  let draggedFrom = null;
  const boardGrid = document.getElementById('board-grid');

  boardGrid.addEventListener('dragstart', (e) => {
    const card = e.target.closest('.task-card[data-card-key]');
    if (!card) return;
    draggedKey = card.dataset.cardKey;
    draggedFrom = card.dataset.cardStatus;
    card.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggedKey);
  });

  boardGrid.addEventListener('dragend', (e) => {
    const card = e.target.closest('.task-card');
    if (card) card.classList.remove('dragging');
    document.querySelectorAll('.board-lane.drag-over').forEach((l) => l.classList.remove('drag-over'));
    draggedKey = null;
    draggedFrom = null;
  });

  boardGrid.addEventListener('dragover', (e) => {
    const lane = e.target.closest('.board-lane[data-lane]');
    if (!lane || !draggedKey) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.board-lane.drag-over').forEach((l) => {
      if (l !== lane) l.classList.remove('drag-over');
    });
    lane.classList.add('drag-over');
  });

  boardGrid.addEventListener('dragleave', (e) => {
    const lane = e.target.closest('.board-lane[data-lane]');
    if (lane && !lane.contains(e.relatedTarget)) {
      lane.classList.remove('drag-over');
    }
  });

  boardGrid.addEventListener('drop', async (e) => {
    const lane = e.target.closest('.board-lane[data-lane]');
    if (!lane || !draggedKey) return;
    e.preventDefault();
    lane.classList.remove('drag-over');
    const targetLane = lane.dataset.lane;
    const key = draggedKey;
    const fromLane = draggedFrom;
    draggedKey = null;
    draggedFrom = null;
    if (targetLane && targetLane !== fromLane) {
      await updateTaskStatus(key, targetLane, `Moved ${key} to ${STATUS_LABELS[targetLane] || targetLane}`);
    }
  });

  // ───────────────────────── Create Modal ─────────────────────────

  const modal = document.getElementById('task-modal');
  function closeModal() {
    modal.classList.add('hidden');
  }
  document.getElementById('tm-close').addEventListener('click', closeModal);
  document.getElementById('tm-cancel').addEventListener('click', closeModal);

  document.getElementById('new-task-btn').addEventListener('click', () => {
    document.getElementById('task-form').reset();
    if (state.project) tmProject.value = state.project;
    if (state.view === 'backlog') document.getElementById('tm-status').value = 'backlog';
    modal.classList.remove('hidden');
    document.getElementById('tm-title').focus();
  });

  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      project_slug: tmProject.value,
      type: document.getElementById('tm-type').value,
      title: document.getElementById('tm-title').value.trim(),
      status: document.getElementById('tm-status').value,
      priority: document.getElementById('tm-priority').value,
      assignee: tmAssignee.value,
      due_date: document.getElementById('tm-due').value,
      labels: document.getElementById('tm-labels').value,
      description: document.getElementById('tm-desc').value,
      client_visible: document.getElementById('tm-client-visible').checked,
    };
    try {
      const created = await api(API_BASE, { method: 'POST', body: JSON.stringify(payload) });
      closeModal();
      toast(`Created ${created.task_key}`);
      navigate(`${BASE_PATH}/${encodeURIComponent(created.task_key)}`);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // ───────────────────────── Detail View ─────────────────────────

  async function reloadTask() {
    if (!activeTask) return;
    activeTask = await api(`${API_BASE}/${encodeURIComponent(activeTask.task_key)}`);
    renderDetail();
  }

  async function saveTaskFields(fields, okMsg = 'Saved') {
    if (!activeTask) return;
    try {
      activeTask = await api(`${API_BASE}/${encodeURIComponent(activeTask.task_key)}`, {
        method: 'PATCH',
        body: JSON.stringify(fields),
      });
      if (okMsg) toast(okMsg);
      renderDetail();
    } catch (err) {
      toast(err.message, true);
      await reloadTask();
    }
  }

  const VIEWABLE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'md', 'txt', 'log', 'json', 'csv', 'mp4', 'mov', 'webm']);

  function viewerUrlFor(src, name) {
    const ext = (String(name || '').split('.').pop() || '').toLowerCase();
    if (src.endsWith('/pdf') || VIEWABLE_EXTS.has(ext)) {
      return `/view?src=${encodeURIComponent(src)}&name=${encodeURIComponent(name || 'file')}`;
    }
    return `${src}?download=1`;
  }

  function renderFileRow(a) {
    const isImg = (a.mime_type || '').startsWith('image/');
    const ext = (a.original_name.split('.').pop() || 'file').toLowerCase();
    const openUrl = viewerUrlFor(a.url, a.original_name);
    const thumb = isImg
      ? `<a href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer"><img class="file-thumb" src="${esc(a.url)}" alt="" loading="lazy" /></a>`
      : `<div class="file-ico">${esc(ext.slice(0, 4))}</div>`;

    const nameLink = `<a href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer" class="file-name">${esc(a.original_name)}</a>`;

    return `<div class="file-row" data-att-id="${a.id}">
      ${thumb}
      <div class="file-info">
        ${nameLink}
        <div class="muted" style="font-size:0.78rem;">
          ${esc(formatBytes(a.size_bytes))} · ${esc(formatAgo(a.created_at))}${a.uploaded_by ? ` · @${esc(a.uploaded_by)}` : ''}${a.sha256 ? ` · <span class="mono" title="SHA-256: ${esc(a.sha256)}">sha256:${esc(a.sha256.slice(0, 8))}</span>` : ''}
        </div>
      </div>
      <div class="file-controls">
        <button type="button" class="vis-btn${a.client_visible ? ' on' : ''}" data-att-vis="${a.id}" title="Toggle customer visibility">
          ${a.client_visible ? '👁 Shared' : 'Private'}
        </button>
        <button type="button" class="btn btn-sm btn-danger" data-att-del="${a.id}" title="Delete attachment">🗑</button>
      </div>
    </div>`;
  }

  function renderContractRow(d) {
    const signers = d.signers || [];
    const signedCount = signers.filter((s) => s.status === 'signed').length;
    const docHref = `/portal/admin/documents/${encodeURIComponent(d.doc_key)}`;
    const pdfApi = `/api/portal/admin/documents/${encodeURIComponent(d.doc_key)}/pdf`;
    const pdfView = viewerUrlFor(pdfApi, `${d.title || d.doc_key}.pdf`);
    const isVoided = d.status === 'voided';
    const signerPills = signers
      .map((s) => {
        const pillCls = isVoided ? 'pill-muted' : s.status === 'signed' ? 'pill-ok' : 'pill-muted';
        return `<span class="pill ${pillCls}">${s.status === 'signed' ? '✓' : '○'} ${esc(s.name)}</span>`;
      })
      .join(' ');
    const hashInfo = d.content_sha256
      ? ` · <span class="mono" title="Locked SHA-256: ${esc(d.content_sha256)}">${isVoided ? '' : '🔒 '}${esc(d.content_sha256.slice(0, 10))}</span>`
      : '';

    const uEmail = String(currentUser?.email || '').trim().toLowerCase();
    const uName = String(currentUser?.username || '').trim().toLowerCase();
    const mySigner =
      signers.find((s) => uEmail && String(s.email || '').trim().toLowerCase() === uEmail) ||
      signers.find((s) => uName && String(s.signer_key || '').trim().toLowerCase() === uName) ||
      null;
    const iAlreadySigned = Boolean(d.status === 'pending' && mySigner && mySigner.status === 'signed');
    const rowStyle = isVoided ? ' style="opacity:0.46;filter:grayscale(1);"' : '';
    const linkStyle = isVoided ? ' style="color:inherit;text-decoration:line-through;"' : '';

    const studioHref = `/contracts/${encodeURIComponent(d.doc_key)}`;
    const visBadge = d.client_visible
      ? '<span class="pill pill-ok">Visible to customer</span>'
      : '<span class="pill pill-muted">Hidden from customer</span>';
    const notesPill = d.open_notes_count > 0
      ? `<span class="pill pill-warn">${d.open_notes_count} open note${d.open_notes_count === 1 ? '' : 's'}</span>`
      : '';

    return `<div class="file-row" data-doc-key="${esc(d.doc_key)}"${rowStyle}>
      <div class="file-ico">DOC</div>
      <div class="file-info">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <a href="${esc(studioHref)}" target="_blank" rel="noopener noreferrer" class="file-name"${linkStyle}>${esc(d.title)}</a>
          <span class="pill ${d.status === 'completed' ? 'pill-ok' : d.status === 'pending' ? 'pill-warn' : 'pill-muted'}">${esc(d.status)}</span>
          ${!isVoided ? visBadge : ''}
          ${notesPill}
        </div>
        <div class="muted" style="font-size:0.78rem;margin-top:2px;">
          <span class="mono">${esc(d.doc_key)}</span> · ${signedCount}/${signers.length} signed${hashInfo}
        </div>
        ${signerPills ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">${signerPills}</div>` : ''}
      </div>
      <div class="file-controls">
        ${!isVoided ? `<button type="button" class="btn btn-sm" title="${d.client_visible ? 'Hide from customer' : 'Show to customer'}" data-toggle-task-doc-vis="${esc(d.doc_key)}" data-next-vis="${d.client_visible ? '0' : '1'}">${d.client_visible ? '⇄ Hide' : '⇄ Show'}</button>` : ''}
        <a class="btn btn-sm" href="${esc(studioHref)}" target="_blank" rel="noopener noreferrer">Open Studio ↗</a>
        ${
          iAlreadySigned
            ? '<span class="pill pill-ok">✓ You Signed</span>'
            : d.status === 'draft' || d.status === 'pending'
              ? `<button type="button" class="btn btn-sm btn-primary" data-sign-contract="${esc(d.doc_key)}">✍ Sign Contract</button>`
              : ''
        }
        ${d.status === 'completed' ? `<a class="btn btn-sm btn-primary" href="${esc(pdfView)}" target="_blank" rel="noopener noreferrer">View Signed PDF</a>` : ''}
      </div>
    </div>`;
  }

  function renderNoteCard(n, noteAttachments) {
    const cls = ['note-card'];
    if (n.kind === 'ai_instruction') cls.push('ai-note');
    else if (n.client_visible) cls.push('client-note');
    else cls.push('hidden-note');

    const isEditing = editingNoteId === n.id;
    const bodyHtml = isEditing
      ? `<textarea id="edit-note-ta-${n.id}" rows="5">${esc(n.body)}</textarea>
         <div class="detail-row" style="margin-top:8px;">
           <button type="button" class="btn btn-sm btn-primary" data-note-save="${n.id}">Save</button>
           <button type="button" class="btn btn-sm" data-note-cancel="${n.id}">Cancel</button>
         </div>`
      : renderMarkdown(n.body);

    const filesHtml = noteAttachments.length
      ? `<div class="file-list">${noteAttachments.map(renderFileRow).join('')}</div>`
      : '';

    return `<div class="${cls.join(' ')}" data-note-id="${n.id}">
      <div class="note-head">
        <strong>@${esc(n.author || 'unknown')}</strong>
        ${n.kind === 'ai_instruction' ? '<span class="pill">🤖 AI instruction</span>' : ''}
        <span class="muted">${esc(formatAgo(n.created_at))}</span>
        <div class="note-head-actions">
          ${
            n.kind === 'comment'
              ? `<button type="button" class="vis-btn${n.client_visible ? ' on' : ''}" data-note-vis="${n.id}" title="Toggle customer visibility">
                  ${n.client_visible ? '👁 Visible to customer' : 'Hidden from customer'}
                 </button>`
              : ''
          }
          <button type="button" class="btn btn-sm" data-note-kind="${n.id}" title="Switch Comment / AI instruction">⇄</button>
          <button type="button" class="btn btn-sm" data-note-edit="${n.id}">Edit</button>
          <button type="button" class="btn btn-sm btn-danger" data-note-del="${n.id}" title="Delete note">🗑</button>
        </div>
      </div>
      ${bodyHtml}
      ${filesHtml}
    </div>`;
  }

  function renderDetail() {
    const t = activeTask;
    if (!t) return;
    document.title = `${t.task_key} · ${t.title} — Brivoson Admin`;

    const topFiles = (t.attachments || []).filter((a) => !a.note_id);
    const notes = t.notes || [];
    const events = t.events || [];

    // Unified chronological chat-style stream (notes + standalone file uploads + contract signing milestones)
    const parseTs = (sql) => {
      if (!sql) return 0;
      const norm = String(sql).includes('T') ? sql : `${String(sql).replace(' ', 'T')}Z`;
      return Date.parse(norm) || 0;
    };
    const streamItems = [];
    for (const n of notes) {
      streamItems.push({ kind: 'note', ts: parseTs(n.created_at), id: n.id, data: n });
    }
    for (const f of topFiles) {
      streamItems.push({ kind: 'file', ts: parseTs(f.created_at), id: f.id, data: f });
    }
    for (const ev of events) {
      if (ev.action === 'contract_signed' || ev.action === 'contract_completed') {
        streamItems.push({ kind: 'contract_event', ts: parseTs(ev.created_at), id: ev.id, data: ev });
      }
    }
    streamItems.sort((a, b) => a.ts - b.ts || a.id - b.id);

    const streamHtml = streamItems.length
      ? streamItems
          .map((item) => {
            if (item.kind === 'note') {
              return renderNoteCard(
                item.data,
                (t.attachments || []).filter((a) => a.note_id === item.data.id)
              );
            }
            if (item.kind === 'file') {
              return `<div class="note-card hidden-note" style="padding:10px 12px;">
                <div class="note-head" style="margin-bottom:6px;">
                  <strong>@${esc(item.data.uploaded_by || 'system')}</strong>
                  <span class="pill pill-muted">📎 Attached file</span>
                  <span class="muted">${esc(formatAgo(item.data.created_at))}</span>
                </div>
                ${renderFileRow(item.data)}
              </div>`;
            }
            const ev = item.data;
            const d = ev.detail || {};
            const label =
              ev.action === 'contract_completed'
                ? `Completed & signed <strong>${esc(d.doc_key || 'contract')}</strong> (${d.signed_count || ''}/${d.signer_count || ''} signed)`
                : `Signed <strong>${esc(d.doc_key || 'contract')}</strong> (${d.signed_count || ''}/${d.signer_count || ''} signed)`;
            return `<div class="note-card client-note" style="padding:10px 12px;border-left-color:#10b981;">
              <div class="note-head" style="margin-bottom:0;">
                <strong>✍ ${esc(ev.actor || 'Signer')}</strong>
                <span>${label}</span>
                <span class="muted" style="margin-left:auto;">${esc(formatAgo(ev.created_at))}</span>
              </div>
            </div>`;
          })
          .join('')
      : '<p class="muted" style="margin:0 0 8px;">No messages or attachments yet. Post an update or attach a file below.</p>';

    const labelsHtml = (t.labels || [])
      .map((l) => `<span class="pill pill-muted">${esc(l)}</span>`)
      .join('');

    const queuedHtml = composerDraft.files.length
      ? `<div class="queued-files">${composerDraft.files
          .map(
            (f, idx) =>
              `<span class="queued-chip">📎 ${esc(f.name)} (${esc(formatBytes(f.size))}) <button type="button" data-unqueue-idx="${idx}" aria-label="Remove">✕</button></span>`
          )
          .join('')}</div>`
      : '';

    const timelineHtml = events.length
      ? events
          .map(
            (ev) =>
              `<li><strong>@${esc(ev.actor || 'system')}</strong> ${esc(ev.action.replace(/_/g, ' '))} · ${esc(formatAgo(ev.created_at))}</li>`
          )
          .join('')
      : '<li class="muted">No activity recorded yet.</li>';

    const staffOptions = (meta.staff || [])
      .map(
        (s) =>
          `<option value="${esc(s.username)}"${t.assignee === s.username ? ' selected' : ''}>${esc(s.name)} (@${esc(s.username)})</option>`
      )
      .join('');

    const projectOptions = (meta.projects || [])
      .map((p) => `<option value="${esc(p.slug)}"${t.project_slug === p.slug ? ' selected' : ''}>${esc(p.name)}</option>`)
      .join('');

    detailView.innerHTML = `
      <div class="detail-topbar">
        <a href="${BASE_PATH}" class="back-link" id="td-back-link">← All Tasks</a>
        <div class="detail-row">
          <span class="muted" style="font-size:0.82rem;">Updated ${esc(formatAgo(t.updated_at))}</span>
        </div>
      </div>

      <div class="task-detail-layout">
        <div class="task-detail-main">
          <!-- Header Card -->
          <section class="card">
            <div class="detail-between">
              <div class="detail-row">
                <button type="button" class="key-copy-btn" id="td-copy-key" title="Copy task key">${esc(t.task_key)}</button>
                <span class="pill">${esc(TYPE_LABELS[t.type] || t.type)}</span>
                <span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span>
                <span class="pill pill-muted">${esc(STATUS_LABELS[t.status] || t.status)}</span>
                ${t.client_visible ? '<span class="pill pill-warn">👁 Visible to customer</span>' : ''}
              </div>
            </div>
            <input type="text" id="td-title" class="task-title-input" value="${esc(t.title)}" maxlength="300" aria-label="Task title" />
            <div class="submeta-row">
              <span>${t.assignee ? `Assigned to <strong>@${esc(t.assignee)}</strong>` : 'Unassigned'}</span>
              ${t.due_date ? `<span>· Due <strong>${esc(t.due_date)}</strong></span>` : ''}
              ${t.created_by ? `<span>· Created by @${esc(t.created_by)}</span>` : ''}
              ${labelsHtml}
            </div>
          </section>

          <!-- Description Card -->
          <section class="card">
            <div class="detail-between" style="margin-bottom:10px;">
              <h2 style="margin:0;font-size:1.1rem;">Description</h2>
              ${
                editingDescription
                  ? ''
                  : '<button type="button" class="btn btn-sm" id="td-edit-desc">Edit</button>'
              }
            </div>
            ${
              editingDescription
                ? `<textarea id="td-desc-ta" rows="10" placeholder="Markdown supported…">${esc(t.description || '')}</textarea>
                   <div class="detail-row" style="margin-top:10px;">
                     <button type="button" class="btn btn-sm btn-primary" id="td-save-desc">Save Description</button>
                     <button type="button" class="btn btn-sm" id="td-cancel-desc">Cancel</button>
                   </div>`
                : t.description && t.description.trim()
                  ? renderMarkdown(t.description)
                  : '<p class="muted" style="margin:0;">No description yet. Click Edit to add details.</p>'
            }
          </section>

          <!-- Contracts / Signable Documents Card -->
          <section class="card">
            <div class="detail-between">
              <h2 style="margin:0;font-size:1.1rem;">Contracts &amp; Documents (${(t.documents || []).length})</h2>
              <div class="detail-row">
                <button type="button" class="btn btn-sm" id="td-add-contract-btn">+ Add Contract</button>
              </div>
            </div>
            ${
              (t.documents || []).length
                ? `<div class="file-list">${t.documents.map(renderContractRow).join('')}</div>`
                : '<p class="muted" style="margin:10px 0 0;font-size:0.86rem;">Link an editable contract from the Internal Wiki or create a new signable document for this task.</p>'
            }
          </section>

          <!-- Unified Chat-Style Activity & Messages Card -->
          <section class="card" id="td-notes-card">
            <div class="detail-between" style="margin-bottom:12px;">
              <h2 style="margin:0;font-size:1.1rem;">Activity &amp; Messages (${streamItems.length})</h2>
              <div class="detail-row">
                <button type="button" class="btn btn-sm" id="td-add-file-btn">📎 Upload File</button>
                <input type="file" id="td-file-input" multiple class="hidden" />
              </div>
            </div>
            ${streamHtml}

            <div class="composer-box">
              <textarea id="td-note-body" rows="3" placeholder="Write a message… (Markdown supported; paste screenshots or attach files below)">${esc(composerDraft.body)}</textarea>
              ${queuedHtml}
              <div class="detail-between" style="margin-top:10px;">
                <div class="detail-row">
                  <select id="td-note-kind" style="width:auto;padding:5px 9px;font-size:0.84rem;">
                    <option value="comment"${composerDraft.kind === 'comment' ? ' selected' : ''}>Message</option>
                    <option value="ai_instruction"${composerDraft.kind === 'ai_instruction' ? ' selected' : ''}>🤖 AI instruction</option>
                  </select>
                  <label class="filter-check${composerDraft.kind === 'ai_instruction' ? ' hidden' : ''}" id="td-note-vis-wrap">
                    <input type="checkbox" id="td-note-vis"${composerDraft.client_visible ? ' checked' : ''} />
                    Visible to customer
                  </label>
                  <button type="button" class="btn btn-sm" id="td-note-attach-btn">📎 Attach</button>
                  <input type="file" id="td-note-file-input" multiple class="hidden" />
                </div>
                <button type="button" class="btn btn-sm btn-primary" id="td-note-post">Send</button>
              </div>
              <p class="muted" style="margin:8px 0 0;font-size:0.78rem;">Messages are hidden from the customer unless you switch visibility on.</p>
            </div>
          </section>
        </div>

        <!-- Right Sidebar -->
        <aside class="task-detail-side">
          <section class="card">
            <div class="quick-bar">
              <select id="td-status" aria-label="Status">
                ${(meta.statuses || [])
                  .map((s) => `<option value="${s}"${t.status === s ? ' selected' : ''}>${esc(STATUS_LABELS[s] || s)}</option>`)
                  .join('')}
              </select>
              <button type="button" class="btn btn-sm" id="td-jump-note">💬 Note</button>
              <button type="button" class="btn btn-sm" id="td-quick-attach">📎 Attach</button>
            </div>
          </section>

          <section class="card">
            <h2 style="margin:0 0 12px;font-size:1.05rem;">Details</h2>
            <div class="field">
              <label for="td-project">Project</label>
              <select id="td-project">${projectOptions}</select>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="td-type">Type</label>
                <select id="td-type">
                  ${(meta.types || [])
                    .map((ty) => `<option value="${ty}"${t.type === ty ? ' selected' : ''}>${esc(TYPE_LABELS[ty] || ty)}</option>`)
                    .join('')}
                </select>
              </div>
              <div class="field">
                <label for="td-priority">Priority</label>
                <select id="td-priority">
                  ${(meta.priorities || [])
                    .map((pr) => `<option value="${pr}"${t.priority === pr ? ' selected' : ''}>${esc(pr)}</option>`)
                    .join('')}
                </select>
              </div>
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="td-assignee">Assignee</label>
                <select id="td-assignee">
                  <option value="">Unassigned</option>
                  ${staffOptions}
                </select>
              </div>
              <div class="field">
                <label for="td-due">Due Date</label>
                <input type="date" id="td-due" value="${esc(t.due_date || '')}" />
              </div>
            </div>
            <div class="field">
              <label for="td-labels">Labels (comma separated)</label>
              <input type="text" id="td-labels" value="${esc((t.labels || []).join(', '))}" placeholder="e.g. frontend, billing" />
            </div>
            <div class="field">
              <label for="td-epic">Epic Key (optional)</label>
              <input type="text" id="td-epic" value="${esc(t.epic_key || '')}" placeholder="e.g. brivoson-1" />
            </div>
            <div class="form-grid-2">
              <div class="field">
                <label for="td-estimate">Estimate (hrs)</label>
                <input type="number" id="td-estimate" step="0.5" min="0" value="${t.estimate_hours ?? ''}" />
              </div>
              <div class="field">
                <label for="td-quote">Quote (USD)</label>
                <input type="number" id="td-quote" step="0.01" min="0" value="${t.quote_cents == null ? '' : (t.quote_cents / 100).toFixed(2)}" />
              </div>
            </div>
            <div class="field">
              <label for="td-approval">Quote State</label>
              <select id="td-approval">
                ${(meta.approval_states || ['none', 'quoted', 'approved', 'declined'])
                  .map((st) => `<option value="${st}"${(t.approval_state || 'none') === st ? ' selected' : ''}>${esc(st)}</option>`)
                  .join('')}
              </select>
            </div>
            <label class="check-row">
              <input type="checkbox" id="td-client-visible"${t.client_visible ? ' checked' : ''} />
              Visible to customer in portal
            </label>

            <details style="margin-top:12px;">
              <summary class="muted" style="cursor:pointer;font-weight:600;font-size:0.86rem;">History (${events.length})</summary>
              <ul class="timeline">${timelineHtml}</ul>
            </details>

            <div style="margin-top:16px;padding-top:12px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;">
              <button type="button" class="btn btn-sm btn-danger" id="td-delete-task">Delete Task</button>
            </div>
          </section>
        </aside>
      </div>
    `;

    bindDetailEvents();
  }

  async function uploadFilesToTask(fileList, noteId = null) {
    const files = Array.from(fileList || []);
    if (!files.length || !activeTask) return;
    let uploaded = 0;
    for (const file of files) {
      const fd = new FormData();
      fd.append('file', file);
      if (noteId) fd.append('note_id', String(noteId));
      try {
        await api(`${API_BASE}/${encodeURIComponent(activeTask.task_key)}/attachments`, {
          method: 'POST',
          body: fd,
        });
        uploaded++;
      } catch (err) {
        toast(`${file.name}: ${err.message}`, true);
      }
    }
    if (uploaded > 0) toast(uploaded === 1 ? 'File attached' : `${uploaded} files attached`);
  }

  function bindDetailEvents() {
    const backLink = document.getElementById('td-back-link');
    if (backLink) {
      backLink.addEventListener('click', (e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
          e.preventDefault();
          navigate(BASE_PATH);
        }
      });
    }

    document.getElementById('td-copy-key')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(activeTask.task_key);
      toast(`Copied ${activeTask.task_key}`);
    });

    const titleInput = document.getElementById('td-title');
    titleInput?.addEventListener('change', () => {
      const val = titleInput.value.trim();
      if (val && val !== activeTask.title) saveTaskFields({ title: val });
    });

    // Description edit/save/cancel
    document.getElementById('td-edit-desc')?.addEventListener('click', () => {
      editingDescription = true;
      renderDetail();
      document.getElementById('td-desc-ta')?.focus();
    });
    document.getElementById('td-cancel-desc')?.addEventListener('click', () => {
      editingDescription = false;
      renderDetail();
    });
    document.getElementById('td-save-desc')?.addEventListener('click', async () => {
      const val = document.getElementById('td-desc-ta').value;
      editingDescription = false;
      await saveTaskFields({ description: val }, 'Description saved');
    });

    // Quick actions & Details auto-save
    document.getElementById('td-status')?.addEventListener('change', (e) => saveTaskFields({ status: e.target.value }));
    document.getElementById('td-project')?.addEventListener('change', (e) => saveTaskFields({ project_slug: e.target.value }));
    document.getElementById('td-type')?.addEventListener('change', (e) => saveTaskFields({ type: e.target.value }));
    document.getElementById('td-priority')?.addEventListener('change', (e) => saveTaskFields({ priority: e.target.value }));
    document.getElementById('td-assignee')?.addEventListener('change', (e) => saveTaskFields({ assignee: e.target.value }));
    document.getElementById('td-due')?.addEventListener('change', (e) => saveTaskFields({ due_date: e.target.value }));
    document.getElementById('td-labels')?.addEventListener('change', (e) => saveTaskFields({ labels: e.target.value }));
    document.getElementById('td-epic')?.addEventListener('change', (e) => saveTaskFields({ epic_key: e.target.value.trim() }));
    document.getElementById('td-estimate')?.addEventListener('change', (e) =>
      saveTaskFields({ estimate_hours: e.target.value === '' ? null : Number(e.target.value) })
    );
    document.getElementById('td-quote')?.addEventListener('change', (e) =>
      saveTaskFields({ quote_cents: e.target.value === '' ? null : Math.round(Number(e.target.value) * 100) })
    );
    document.getElementById('td-approval')?.addEventListener('change', (e) => saveTaskFields({ approval_state: e.target.value }));
    document.getElementById('td-client-visible')?.addEventListener('change', (e) =>
      saveTaskFields({ client_visible: e.target.checked }, e.target.checked ? 'Now visible to customer' : 'Hidden from customer')
    );

    document.getElementById('td-jump-note')?.addEventListener('click', () => {
      const ta = document.getElementById('td-note-body');
      ta?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      ta?.focus();
    });

    // Add Contract modal
    document.getElementById('td-add-contract-btn')?.addEventListener('click', () => openAddContractModal());

    // Top-level file upload
    const fileInput = document.getElementById('td-file-input');
    document.getElementById('td-add-file-btn')?.addEventListener('click', () => fileInput?.click());
    document.getElementById('td-quick-attach')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      if (!fileInput.files.length) return;
      await uploadFilesToTask(fileInput.files, null);
      fileInput.value = '';
      await reloadTask();
    });

    // Delete task
    document.getElementById('td-delete-task')?.addEventListener('click', async () => {
      if (!confirm(`Delete task ${activeTask.task_key}?`)) return;
      try {
        await api(`${API_BASE}/${encodeURIComponent(activeTask.task_key)}`, { method: 'DELETE' });
        toast(`Deleted ${activeTask.task_key}`);
        navigate(BASE_PATH);
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Note composer
    const noteBodyEl = document.getElementById('td-note-body');
    const noteKindEl = document.getElementById('td-note-kind');
    const noteVisEl = document.getElementById('td-note-vis');
    const noteVisWrap = document.getElementById('td-note-vis-wrap');
    const noteFileInput = document.getElementById('td-note-file-input');

    noteBodyEl?.addEventListener('input', () => {
      composerDraft.body = noteBodyEl.value;
    });
    noteBodyEl?.addEventListener('paste', (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === 'file')
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (imgFiles.length) {
        composerDraft.files.push(...imgFiles);
        renderDetail();
        document.getElementById('td-note-body')?.focus();
      }
    });
    noteKindEl?.addEventListener('change', () => {
      composerDraft.kind = noteKindEl.value;
      if (composerDraft.kind === 'ai_instruction') {
        composerDraft.client_visible = false;
        if (noteVisEl) noteVisEl.checked = false;
        noteVisWrap?.classList.add('hidden');
      } else {
        noteVisWrap?.classList.remove('hidden');
      }
    });
    noteVisEl?.addEventListener('change', () => {
      composerDraft.client_visible = noteVisEl.checked;
    });
    document.getElementById('td-note-attach-btn')?.addEventListener('click', () => noteFileInput?.click());
    noteFileInput?.addEventListener('change', () => {
      if (noteFileInput.files.length) {
        composerDraft.files.push(...Array.from(noteFileInput.files));
        noteFileInput.value = '';
        renderDetail();
      }
    });

    document.getElementById('td-note-post')?.addEventListener('click', async (e) => {
      const text = (noteBodyEl?.value || '').trim();
      if (!text) {
        toast('Write a note first', true);
        return;
      }
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const createdNote = await api(`${API_BASE}/${encodeURIComponent(activeTask.task_key)}/notes`, {
          method: 'POST',
          body: JSON.stringify({
            body: text,
            kind: composerDraft.kind,
            client_visible: composerDraft.kind === 'comment' ? composerDraft.client_visible : false,
          }),
        });
        if (composerDraft.files.length) {
          await uploadFilesToTask(composerDraft.files, createdNote.id);
        }
        composerDraft = { body: '', kind: 'comment', client_visible: false, files: [] };
        toast('Note added');
        await reloadTask();
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    });

    // Delegated actions for attachments, notes, and queued chips
    detailView.onclick = async (e) => {
      const unqueue = e.target.closest('[data-unqueue-idx]');
      if (unqueue) {
        composerDraft.files.splice(Number(unqueue.dataset.unqueueIdx), 1);
        renderDetail();
        return;
      }

      const docVisBtn = e.target.closest('[data-toggle-task-doc-vis]');
      if (docVisBtn) {
        const docKey = docVisBtn.dataset.toggleTaskDocVis;
        const nextVis = docVisBtn.dataset.nextVis === '1';
        docVisBtn.disabled = true;
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
            method: 'PATCH',
            body: JSON.stringify({ client_visible: nextVis }),
          });
          toast(nextVis ? 'Contract is now visible to customer' : 'Contract hidden from customer');
          await reloadTask();
        } catch (err) {
          docVisBtn.disabled = false;
          toast(err.message, true);
        }
        return;
      }

      const signBtn = e.target.closest('[data-sign-contract]');
      if (signBtn) {
        const docKey = signBtn.dataset.signContract;
        await startContractSigning(docKey);
        return;
      }

      const attVis = e.target.closest('[data-att-vis]');
      if (attVis) {
        const id = Number(attVis.dataset.attVis);
        const att = (activeTask.attachments || []).find((a) => a.id === id);
        if (!att) return;
        try {
          await api(`${API_BASE}/attachments/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ client_visible: !att.client_visible }),
          });
          toast(!att.client_visible ? 'Attachment shared with customer' : 'Attachment set to private');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const attDel = e.target.closest('[data-att-del]');
      if (attDel) {
        const id = Number(attDel.dataset.attDel);
        const att = (activeTask.attachments || []).find((a) => a.id === id);
        if (!confirm(`Delete attachment "${att ? att.original_name : id}"?`)) return;
        try {
          await api(`${API_BASE}/attachments/${id}`, { method: 'DELETE' });
          toast('Attachment deleted');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const noteVis = e.target.closest('[data-note-vis]');
      if (noteVis) {
        const id = Number(noteVis.dataset.noteVis);
        const note = (activeTask.notes || []).find((n) => n.id === id);
        if (!note) return;
        try {
          await api(`${API_BASE}/notes/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ client_visible: !note.client_visible }),
          });
          toast(!note.client_visible ? 'Note visible to customer' : 'Note hidden from customer');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const noteKind = e.target.closest('[data-note-kind]');
      if (noteKind) {
        const id = Number(noteKind.dataset.noteKind);
        const note = (activeTask.notes || []).find((n) => n.id === id);
        if (!note) return;
        const nextKind = note.kind === 'comment' ? 'ai_instruction' : 'comment';
        try {
          await api(`${API_BASE}/notes/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ kind: nextKind }),
          });
          toast(nextKind === 'ai_instruction' ? 'Marked as AI instruction' : 'Marked as comment');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const noteEdit = e.target.closest('[data-note-edit]');
      if (noteEdit) {
        editingNoteId = Number(noteEdit.dataset.noteEdit);
        renderDetail();
        document.getElementById(`edit-note-ta-${editingNoteId}`)?.focus();
        return;
      }

      const noteCancel = e.target.closest('[data-note-cancel]');
      if (noteCancel) {
        editingNoteId = null;
        renderDetail();
        return;
      }

      const noteSave = e.target.closest('[data-note-save]');
      if (noteSave) {
        const id = Number(noteSave.dataset.noteSave);
        const ta = document.getElementById(`edit-note-ta-${id}`);
        const body = (ta?.value || '').trim();
        if (!body) {
          toast('Note body cannot be empty', true);
          return;
        }
        try {
          await api(`${API_BASE}/notes/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ body }),
          });
          editingNoteId = null;
          toast('Note updated');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const noteDel = e.target.closest('[data-note-del]');
      if (noteDel) {
        const id = Number(noteDel.dataset.noteDel);
        if (!confirm('Delete this note and any files attached to it?')) return;
        try {
          await api(`${API_BASE}/notes/${id}`, { method: 'DELETE' });
          toast('Note deleted');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
      }
    };

    detailView.onchange = null;
  }

  // ───────────────────────── Task Contract Modals ─────────────────────────

  const contractModal = document.getElementById('task-contract-modal');
  const contractWikiList = document.getElementById('tcm-wiki-list');
  const signerPickModal = document.getElementById('signer-pick-modal');
  const signerPickList = document.getElementById('spm-list');

  document.getElementById('tcm-close')?.addEventListener('click', () => contractModal?.classList.add('hidden'));
  document.getElementById('spm-close')?.addEventListener('click', () => signerPickModal?.classList.add('hidden'));

  async function openAddContractModal() {
    if (!activeTask || !contractModal || !contractWikiList) return;
    contractWikiList.innerHTML = '<p class="muted" style="margin:0;">Loading templates and Internal Wiki files…</p>';
    contractModal.classList.remove('hidden');
    try {
      const [templates, files] = await Promise.all([
        api('/api/portal/admin/documents?templates=1').catch(() => []),
        api('/api/portal/admin/documents/wiki-sources').catch(() => []),
      ]);
      const parts = [];
      if (templates.length) {
        parts.push('<div class="muted" style="font-size:0.78rem;font-weight:700;text-transform:uppercase;margin-top:4px;">Contract Templates</div>');
        parts.push(
          ...templates.map(
            (tpl) => `<div class="file-row">
              <div class="file-ico">TPL</div>
              <div class="file-info">
                <div class="file-name">${esc(tpl.title)}</div>
                <div class="muted" style="font-size:0.78rem;">${esc(tpl.doc_key)} · ${tpl.signer_count} signer(s)</div>
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-use-tpl-contract="${esc(tpl.doc_key)}">Use Template</button>
            </div>`
          )
        );
      }
      if (files.length) {
        parts.push('<div class="muted" style="font-size:0.78rem;font-weight:700;text-transform:uppercase;margin-top:8px;">Internal Wiki Markdown Files</div>');
        parts.push(
          ...files.map(
            (f) => `<div class="file-row">
              <div class="file-ico">MD</div>
              <div class="file-info">
                <div class="file-name">${esc(f.label)}</div>
                <div class="muted" style="font-size:0.78rem;">${esc(f.space_slug)}/${esc(f.page_slug)} · ${esc(formatBytes(f.size_bytes))}</div>
              </div>
              <button type="button" class="btn btn-sm btn-primary" data-import-wiki-contract="${f.id}">Attach &amp; Edit</button>
            </div>`
          )
        );
      }
      contractWikiList.innerHTML = parts.length
        ? parts.join('')
        : '<p class="muted" style="margin:0;">No contract templates or Markdown files found yet.</p>';
    } catch (err) {
      contractWikiList.innerHTML = `<div class="banner banner-err">${esc(err.message)}</div>`;
    }
  }

  document.getElementById('tcm-blank-btn')?.addEventListener('click', async () => {
    if (!activeTask) return;
    const title = prompt('Contract title:', activeTask.title || 'New Contract');
    if (!title || !title.trim()) return;
    try {
      const created = await api('/api/portal/admin/documents', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          source_task_key: activeTask.task_key,
          content_md: `# ${title.trim()}\n\n`,
        }),
      });
      contractModal?.classList.add('hidden');
      location.href = `/portal/admin/documents/${encodeURIComponent(created.doc_key)}`;
    } catch (err) {
      toast(err.message, true);
    }
  });

  contractWikiList?.addEventListener('click', async (e) => {
    const tplBtn = e.target.closest('[data-use-tpl-contract]');
    if (tplBtn && activeTask) {
      tplBtn.disabled = true;
      try {
        const created = await api(`/api/portal/admin/documents/${encodeURIComponent(tplBtn.dataset.useTplContract)}/use-template`, {
          method: 'POST',
          body: JSON.stringify({ source_task_key: activeTask.task_key }),
        });
        contractModal?.classList.add('hidden');
        location.href = `/portal/admin/documents/${encodeURIComponent(created.doc_key)}`;
      } catch (err) {
        toast(err.message, true);
        tplBtn.disabled = false;
      }
      return;
    }

    const btn = e.target.closest('[data-import-wiki-contract]');
    if (!btn || !activeTask) return;
    btn.disabled = true;
    try {
      const created = await api('/api/portal/admin/documents', {
        method: 'POST',
        body: JSON.stringify({
          source_wiki_file_id: Number(btn.dataset.importWikiContract),
          source_task_key: activeTask.task_key,
        }),
      });
      contractModal?.classList.add('hidden');
      location.href = `/portal/admin/documents/${encodeURIComponent(created.doc_key)}`;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });

  async function startContractSigning(docKey, signerId = null) {
    try {
      const doc = (activeTask?.documents || []).find((d) => d.doc_key === docKey);
      if (doc && doc.status === 'draft' && !signerId) {
        if (!confirm('Lock this contract for signature and open the signing page? Once locked, the contract text cannot be altered.')) {
          return;
        }
      }
      const res = await api(`/api/portal/admin/documents/${encodeURIComponent(docKey)}/start-signing`, {
        method: 'POST',
        body: JSON.stringify(signerId ? { signer_id: signerId } : {}),
      });
      if (res.signing_path) {
        signerPickModal?.classList.add('hidden');
        location.href = res.signing_path;
        return;
      }
      if (res.needs_selection && Array.isArray(res.signers) && signerPickModal && signerPickList) {
        signerPickList.innerHTML = res.signers
          .map(
            (s) => `<button type="button" class="btn" style="justify-content:space-between;display:flex;width:100%;" data-pick-signer-doc="${esc(docKey)}" data-pick-signer-id="${s.id}">
              <span><strong>${esc(s.name)}</strong>${s.role_label ? ` (${esc(s.role_label)})` : ''}</span>
              <span class="muted" style="font-size:0.8rem;">${esc(s.email)}</span>
            </button>`
          )
          .join('');
        signerPickModal.classList.remove('hidden');
      }
    } catch (err) {
      toast(err.message, true);
    }
  }

  signerPickList?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-pick-signer-id]');
    if (!btn) return;
    await startContractSigning(btn.dataset.pickSignerDoc, Number(btn.dataset.pickSignerId));
  });

  // ───────────────────────── Router ─────────────────────────

  async function route() {
    showMsg('');
    const key = currentKeyFromPath();
    if (!key) {
      activeTask = null;
      editingDescription = false;
      editingNoteId = null;
      document.title = 'Tasks — Brivoson Admin';
      detailView.classList.add('hidden');
      listView.classList.remove('hidden');
      readStateFromUrl();
      syncControlsFromState();
      await loadTasks();
      return;
    }

    listView.classList.add('hidden');
    detailView.classList.remove('hidden');
    detailView.innerHTML = '<section class="card"><p class="muted" style="margin:0;">Loading task…</p></section>';
    try {
      activeTask = await api(`${API_BASE}/${encodeURIComponent(key)}`);
      editingDescription = false;
      editingNoteId = null;
      composerDraft = { body: '', kind: 'comment', client_visible: false, files: [] };
      renderDetail();
    } catch (err) {
      detailView.innerHTML = `
        <div class="detail-topbar"><a href="${BASE_PATH}" class="back-link" id="td-err-back">← All Tasks</a></div>
        <div class="banner banner-err">${esc(err.message)}</div>
      `;
      document.getElementById('td-err-back')?.addEventListener('click', (e) => {
        e.preventDefault();
        navigate(BASE_PATH);
      });
    }
  }

  await route();
})();

'use strict';

(async function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  const msgEl = document.getElementById('tasks-msg');
  function showMsg(text, isError = false) {
    msgEl.textContent = text;
    msgEl.className = `banner ${isError ? 'banner-err' : 'banner-ok'}`;
    msgEl.classList.remove('hidden');
  }

  let meta = null;
  let tasks = [];

  try {
    const session = await api('/api/auth/me');
    if (window.initAdminShell) window.initAdminShell(session.user);
    meta = await api('/api/portal/admin/tasks/meta');
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  const projectFilter = document.getElementById('filter-project');
  const tmProject = document.getElementById('tm-project');
  const tmAssignee = document.getElementById('tm-assignee');

  for (const p of meta.projects || []) {
    projectFilter.insertAdjacentHTML('beforeend', `<option value="${esc(p.slug)}">${esc(p.name)}</option>`);
    tmProject.insertAdjacentHTML('beforeend', `<option value="${esc(p.slug)}">${esc(p.name)}</option>`);
  }
  for (const s of meta.staff || []) {
    tmAssignee.insertAdjacentHTML('beforeend', `<option value="${esc(s.username)}">${esc(s.name)} (@${esc(s.username)})</option>`);
  }

  async function loadTasks() {
    const params = new URLSearchParams();
    if (projectFilter.value) params.set('project', projectFilter.value);
    const st = document.getElementById('filter-status').value;
    if (st === '__open__') params.set('open', '1');
    else if (st) params.set('status', st);
    if (document.getElementById('filter-type').value) params.set('type', document.getElementById('filter-type').value);
    if (document.getElementById('filter-q').value.trim()) params.set('q', document.getElementById('filter-q').value.trim());

    tasks = await api(`/api/portal/admin/tasks?${params.toString()}`);
    const tbody = document.querySelector('#tasks-table tbody');
    if (!tasks.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No matching tasks.</td></tr>';
      return;
    }

    tbody.innerHTML = tasks
      .map(
        (t) => `<tr class="${t.status === 'done' ? 'status-done' : ''}">
          <td class="mono"><strong>${esc(t.task_key)}</strong></td>
          <td>
            <div><strong>${esc(t.title)}</strong></div>
            <div class="muted" style="font-size:0.78rem;">${esc(t.project_slug)} · ${esc(t.type)}${t.due_date ? ` · due ${esc(t.due_date)}` : ''}</div>
          </td>
          <td>
            <select data-quick-status="${esc(t.task_key)}" style="width:auto;padding:4px 8px;font-size:0.82rem;">
              ${['backlog', 'todo', 'in_progress', 'in_review', 'done']
                .map((s) => `<option value="${s}"${t.status === s ? ' selected' : ''}>${s.replace('_', ' ')}</option>`)
                .join('')}
            </select>
          </td>
          <td><span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span></td>
          <td>${t.assignee ? `@${esc(t.assignee)}` : '<span class="muted">—</span>'}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn btn-sm" data-edit-key="${esc(t.task_key)}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-key="${esc(t.task_key)}">Delete</button>
          </td>
        </tr>`
      )
      .join('');
  }

  ['filter-project', 'filter-status', 'filter-type'].forEach((id) =>
    document.getElementById(id).addEventListener('change', () => loadTasks().catch((e) => showMsg(e.message, true)))
  );
  let qTimer = null;
  document.getElementById('filter-q').addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => loadTasks().catch((e) => showMsg(e.message, true)), 200);
  });

  const modal = document.getElementById('task-modal');
  function closeModal() {
    modal.classList.add('hidden');
  }
  document.getElementById('tm-close').addEventListener('click', closeModal);
  document.getElementById('tm-cancel').addEventListener('click', closeModal);

  document.getElementById('new-task-btn').addEventListener('click', () => {
    document.getElementById('tm-heading').textContent = 'New Task';
    document.getElementById('tm-key').value = '';
    document.getElementById('task-form').reset();
    if (projectFilter.value) tmProject.value = projectFilter.value;
    modal.classList.remove('hidden');
    document.getElementById('tm-title').focus();
  });

  document.querySelector('#tasks-table tbody').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-quick-status]');
    if (!sel) return;
    try {
      await api(`/api/portal/admin/tasks/${encodeURIComponent(sel.dataset.quickStatus)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: sel.value }),
      });
      await loadTasks();
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.querySelector('#tasks-table tbody').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-key]');
    if (editBtn) {
      const t = tasks.find((x) => x.task_key === editBtn.dataset.editKey);
      if (!t) return;
      document.getElementById('tm-heading').textContent = `Edit ${t.task_key}`;
      document.getElementById('tm-key').value = t.task_key;
      tmProject.value = t.project_slug;
      document.getElementById('tm-type').value = t.type;
      document.getElementById('tm-title').value = t.title;
      document.getElementById('tm-status').value = t.status;
      document.getElementById('tm-priority').value = t.priority;
      tmAssignee.value = t.assignee || '';
      document.getElementById('tm-due').value = t.due_date || '';
      document.getElementById('tm-desc').value = t.description || '';
      modal.classList.remove('hidden');
      return;
    }

    const delBtn = e.target.closest('[data-del-key]');
    if (delBtn) {
      const key = delBtn.dataset.delKey;
      if (!confirm(`Delete task ${key}?`)) return;
      try {
        await api(`/api/portal/admin/tasks/${encodeURIComponent(key)}`, { method: 'DELETE' });
        showMsg(`Deleted ${key}.`);
        await loadTasks();
      } catch (err) {
        showMsg(err.message, true);
      }
    }
  });

  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const key = document.getElementById('tm-key').value.trim();
    const payload = {
      project_slug: tmProject.value,
      type: document.getElementById('tm-type').value,
      title: document.getElementById('tm-title').value.trim(),
      status: document.getElementById('tm-status').value,
      priority: document.getElementById('tm-priority').value,
      assignee: tmAssignee.value,
      due_date: document.getElementById('tm-due').value,
      description: document.getElementById('tm-desc').value,
    };
    try {
      if (key) {
        await api(`/api/portal/admin/tasks/${encodeURIComponent(key)}`, { method: 'PATCH', body: JSON.stringify(payload) });
        showMsg(`Updated ${key}.`);
      } else {
        const created = await api('/api/portal/admin/tasks', { method: 'POST', body: JSON.stringify(payload) });
        showMsg(`Created ${created.task_key}.`);
      }
      closeModal();
      await loadTasks();
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  await loadTasks();
})();

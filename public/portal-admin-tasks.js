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

  function renderInlineMd(raw) {
    let s = esc(raw);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    return s;
  }

  function renderMarkdown(raw) {
    const text = String(raw || '').replace(/\r\n/g, '\n');
    if (!text.trim()) return '';
    const lines = text.split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith('```')) {
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++;
        out.push(`<pre><code>${esc(codeLines.join('\n'))}</code></pre>`);
        continue;
      }
      if (/^#{1,3}\s+/.test(line)) {
        const m = line.match(/^(#{1,3})\s+(.*)$/);
        const lvl = m[1].length;
        out.push(`<h${lvl}>${renderInlineMd(m[2])}</h${lvl}>`);
        i++;
        continue;
      }
      if (/^>\s?/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          qLines.push(renderInlineMd(lines[i].replace(/^>\s?/, '')));
          i++;
        }
        out.push(`<blockquote>${qLines.join('<br>')}</blockquote>`);
        continue;
      }
      if (/^\s*[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const itemText = lines[i].replace(/^\s*[-*]\s+/, '');
          const chk = itemText.match(/^\[( |x|X)\]\s+(.*)$/);
          if (chk) {
            const done = chk[1].toLowerCase() === 'x';
            items.push(`<li>${done ? '☑' : '☐'} ${renderInlineMd(chk[2])}</li>`);
          } else {
            items.push(`<li>${renderInlineMd(itemText)}</li>`);
          }
          i++;
        }
        out.push(`<ul>${items.join('')}</ul>`);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${renderInlineMd(lines[i].replace(/^\s*\d+\.\s+/, ''))}</li>`);
          i++;
        }
        out.push(`<ol>${items.join('')}</ol>`);
        continue;
      }
      if (!line.trim()) {
        i++;
        continue;
      }
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].startsWith('```') &&
        !/^#{1,3}\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i])
      ) {
        pLines.push(renderInlineMd(lines[i]));
        i++;
      }
      out.push(`<p>${pLines.join('<br>')}</p>`);
    }
    return `<div class="md-body">${out.join('')}</div>`;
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

  let meta = null;
  let tasks = [];
  let activeTask = null;
  let editingDescription = false;
  let editingNoteId = null;
  let composerDraft = { body: '', kind: 'comment', client_visible: false, files: [] };

  try {
    const session = await api('/api/auth/me');
    if (window.initAdminShell) window.initAdminShell(session.user);
    meta = await api(`${API_BASE}/meta`);
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  const listView = document.getElementById('tasks-list-view');
  const detailView = document.getElementById('task-detail-view');
  const projectFilter = document.getElementById('filter-project');
  const tmProject = document.getElementById('tm-project');
  const tmAssignee = document.getElementById('tm-assignee');

  for (const p of meta.projects || []) {
    projectFilter.insertAdjacentHTML('beforeend', `<option value="${esc(p.slug)}">${esc(p.name)}</option>`);
    tmProject.insertAdjacentHTML('beforeend', `<option value="${esc(p.slug)}">${esc(p.name)}</option>`);
  }
  for (const s of meta.staff || []) {
    tmAssignee.insertAdjacentHTML(
      'beforeend',
      `<option value="${esc(s.username)}">${esc(s.name)} (@${esc(s.username)})</option>`
    );
  }

  function currentKeyFromPath() {
    const p = window.location.pathname.replace(/\/+$/, '');
    if (p === BASE_PATH) return null;
    if (p.startsWith(`${BASE_PATH}/`)) {
      return decodeURIComponent(p.slice(BASE_PATH.length + 1));
    }
    return null;
  }

  function navigate(path) {
    if (window.location.pathname !== path) {
      history.pushState(null, '', path);
    }
    route().catch((e) => showMsg(e.message, true));
  }

  window.addEventListener('popstate', () => {
    route().catch((e) => showMsg(e.message, true));
  });

  // ───────────────────────── List View ─────────────────────────

  async function loadTasks() {
    const params = new URLSearchParams();
    if (projectFilter.value) params.set('project', projectFilter.value);
    const st = document.getElementById('filter-status').value;
    if (st === '__open__') params.set('open', '1');
    else if (st) params.set('status', st);
    if (document.getElementById('filter-type').value) params.set('type', document.getElementById('filter-type').value);
    if (document.getElementById('filter-client').checked) params.set('client_visible', '1');
    if (document.getElementById('filter-q').value.trim()) params.set('q', document.getElementById('filter-q').value.trim());

    tasks = await api(`${API_BASE}?${params.toString()}`);
    const tbody = document.querySelector('#tasks-table tbody');
    if (!tasks.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No matching tasks.</td></tr>';
      return;
    }

    tbody.innerHTML = tasks
      .map((t) => {
        const href = `${BASE_PATH}/${encodeURIComponent(t.task_key)}`;
        const extras = [];
        if (t.due_date) extras.push(`due ${esc(t.due_date)}`);
        if (t.note_count > 0) extras.push(`💬 ${t.note_count}`);
        if (t.attachment_count > 0) extras.push(`📎 ${t.attachment_count}`);
        return `<tr class="${t.status === 'done' ? 'status-done' : ''}">
          <td class="mono"><a href="${href}" class="task-key-link" data-open-key="${esc(t.task_key)}">${esc(t.task_key)}</a></td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <a href="${href}" class="task-link" data-open-key="${esc(t.task_key)}">${esc(t.title)}</a>
              ${t.client_visible ? '<span class="pill pill-warn">Client visible</span>' : ''}
            </div>
            <div class="muted" style="font-size:0.78rem;">
              ${esc(t.project_slug)} · ${esc(TYPE_LABELS[t.type] || t.type)}${extras.length ? ` · ${extras.join(' · ')}` : ''}
            </div>
          </td>
          <td>
            <select data-quick-status="${esc(t.task_key)}" style="width:auto;padding:4px 8px;font-size:0.82rem;">
              ${(meta.statuses || [])
                .map((s) => `<option value="${s}"${t.status === s ? ' selected' : ''}>${esc(STATUS_LABELS[s] || s)}</option>`)
                .join('')}
            </select>
          </td>
          <td><span class="pill prio-${esc(t.priority)}">${esc(t.priority)}</span></td>
          <td>${t.assignee ? `@${esc(t.assignee)}` : '<span class="muted">—</span>'}</td>
          <td style="text-align:right;white-space:nowrap;">
            <a href="${href}" class="btn btn-sm" data-open-key="${esc(t.task_key)}">Open</a>
            <button type="button" class="btn btn-sm btn-danger" data-del-key="${esc(t.task_key)}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }

  ['filter-project', 'filter-status', 'filter-type', 'filter-client'].forEach((id) =>
    document.getElementById(id).addEventListener('change', () => loadTasks().catch((e) => showMsg(e.message, true)))
  );
  let qTimer = null;
  document.getElementById('filter-q').addEventListener('input', () => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => loadTasks().catch((e) => showMsg(e.message, true)), 200);
  });

  document.querySelector('#tasks-table tbody').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-quick-status]');
    if (!sel) return;
    try {
      await api(`${API_BASE}/${encodeURIComponent(sel.dataset.quickStatus)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: sel.value }),
      });
      toast('Status updated');
      await loadTasks();
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.querySelector('#tasks-table tbody').addEventListener('click', async (e) => {
    const openLink = e.target.closest('[data-open-key]');
    if (openLink && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
      e.preventDefault();
      navigate(`${BASE_PATH}/${encodeURIComponent(openLink.dataset.openKey)}`);
      return;
    }
    const delBtn = e.target.closest('[data-del-key]');
    if (delBtn) {
      const key = delBtn.dataset.delKey;
      if (!confirm(`Delete task ${key}?`)) return;
      try {
        await api(`${API_BASE}/${encodeURIComponent(key)}`, { method: 'DELETE' });
        toast(`Deleted ${key}`);
        await loadTasks();
      } catch (err) {
        showMsg(err.message, true);
      }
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
    if (projectFilter.value) tmProject.value = projectFilter.value;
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

  function renderFileRow(a) {
    const isImg = (a.mime_type || '').startsWith('image/');
    const ext = (a.original_name.split('.').pop() || 'file').slice(0, 4);
    const thumb = isImg
      ? `<a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer"><img class="file-thumb" src="${esc(a.url)}" alt="" loading="lazy" /></a>`
      : `<div class="file-ico">${esc(ext)}</div>`;

    return `<div class="file-row" data-att-id="${a.id}">
      ${thumb}
      <div class="file-info">
        <a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer" class="file-name">${esc(a.original_name)}</a>
        <div class="muted" style="font-size:0.78rem;">
          ${esc(formatBytes(a.size_bytes))} · ${esc(formatAgo(a.created_at))}${a.uploaded_by ? ` · @${esc(a.uploaded_by)}` : ''}${a.kind && a.kind !== 'file' ? ` · ${esc(a.kind)}` : ''}
        </div>
      </div>
      <div class="file-controls">
        <button type="button" class="vis-btn${a.client_visible ? ' on' : ''}" data-att-vis="${a.id}" title="Toggle customer visibility">
          ${a.client_visible ? '👁 Shared' : 'Private'}
        </button>
        <select data-att-kind="${a.id}" aria-label="Attachment kind">
          ${(meta.attachment_kinds || ['file', 'report', 'deliverable', 'contract'])
            .map((k) => `<option value="${k}"${a.kind === k ? ' selected' : ''}>${k}</option>`)
            .join('')}
        </select>
        <a class="btn btn-sm" href="${esc(a.url)}?download=1" title="Download">⬇</a>
        <button type="button" class="btn btn-sm btn-danger" data-att-del="${a.id}" title="Delete attachment">🗑</button>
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

          <!-- Files / Attachments Card -->
          <section class="card">
            <div class="detail-between">
              <h2 style="margin:0;font-size:1.1rem;">Files (${topFiles.length})</h2>
              <div class="detail-row">
                <button type="button" class="btn btn-sm" id="td-add-file-btn">📎 Add File</button>
                <input type="file" id="td-file-input" multiple class="hidden" />
              </div>
            </div>
            ${
              topFiles.length
                ? `<div class="file-list">${topFiles.map(renderFileRow).join('')}</div>`
                : '<p class="muted" style="margin:10px 0 0;font-size:0.86rem;">Attach screenshots, reports, specs, or deliverables.</p>'
            }
          </section>

          <!-- Notes Card -->
          <section class="card" id="td-notes-card">
            <h2 style="margin:0 0 12px;font-size:1.1rem;">Notes (${notes.length})</h2>
            ${
              notes.length
                ? notes
                    .map((n) => renderNoteCard(n, (t.attachments || []).filter((a) => a.note_id === n.id)))
                    .join('')
                : '<p class="muted" style="margin:0 0 8px;">No notes yet.</p>'
            }

            <div class="composer-box">
              <textarea id="td-note-body" rows="4" placeholder="Add a note… (Markdown supported; paste screenshots directly)">${esc(composerDraft.body)}</textarea>
              ${queuedHtml}
              <div class="detail-between" style="margin-top:10px;">
                <div class="detail-row">
                  <select id="td-note-kind" style="width:auto;padding:5px 9px;font-size:0.84rem;">
                    <option value="comment"${composerDraft.kind === 'comment' ? ' selected' : ''}>Comment</option>
                    <option value="ai_instruction"${composerDraft.kind === 'ai_instruction' ? ' selected' : ''}>🤖 AI instruction</option>
                  </select>
                  <label class="filter-check${composerDraft.kind === 'ai_instruction' ? ' hidden' : ''}" id="td-note-vis-wrap">
                    <input type="checkbox" id="td-note-vis"${composerDraft.client_visible ? ' checked' : ''} />
                    Visible to customer
                  </label>
                  <button type="button" class="btn btn-sm" id="td-note-attach-btn">📎 Attach</button>
                  <input type="file" id="td-note-file-input" multiple class="hidden" />
                </div>
                <button type="button" class="btn btn-sm btn-primary" id="td-note-post">Post Note</button>
              </div>
              <p class="muted" style="margin:8px 0 0;font-size:0.78rem;">Notes are hidden from the customer unless you switch visibility on.</p>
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

    detailView.onchange = async (e) => {
      const attKind = e.target.closest('[data-att-kind]');
      if (attKind) {
        const id = Number(attKind.dataset.attKind);
        try {
          await api(`${API_BASE}/attachments/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ kind: attKind.value }),
          });
          toast('Attachment kind updated');
          await reloadTask();
        } catch (err) {
          toast(err.message, true);
        }
      }
    };
  }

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

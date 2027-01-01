'use strict';

(async function () {
  const BASE_PATH = '/portal/admin/documents';
  const API_BASE = '/api/portal/admin/documents';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatAgo(sql) {
    if (!sql) return '—';
    const norm = String(sql).includes('T') ? sql : `${sql.replace(' ', 'T')}Z`;
    const ts = Date.parse(norm);
    if (Number.isNaN(ts)) return String(sql);
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 60) return 'just now';
    if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
    if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
    return new Date(ts).toLocaleDateString();
  }

  async function api(url, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  const toastEl = document.getElementById('toast-box');
  let toastTimer = null;
  function toast(msg, isError = false) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.className = `toast-box ${isError ? 'toast-err' : ''}`;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 3600);
  }

  // Auth init
  try {
    const me = await api('/api/auth/me');
    const currentUser = me.user || me;
    if (window.initAdminShell) window.initAdminShell(currentUser);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    return;
  }

  const listView = document.getElementById('docs-list-view');
  const detailView = document.getElementById('doc-detail-view');
  const tableBody = document.querySelector('#docs-table tbody');
  const filterStatus = document.getElementById('filter-status');
  const filterQ = document.getElementById('filter-q');

  function currentKeyFromPath() {
    const prefix = `${BASE_PATH}/`;
    if (location.pathname.startsWith(prefix)) {
      return decodeURIComponent(location.pathname.slice(prefix.length)).replace(/\/+$/, '');
    }
    return '';
  }

  function navigate(path) {
    if (location.pathname !== path) {
      history.pushState({}, '', path);
    }
    route();
  }
  window.addEventListener('popstate', route);

  async function loadList() {
    const params = new URLSearchParams();
    if (filterStatus.value === '__templates__') {
      params.set('templates', '1');
    } else if (filterStatus.value) {
      params.set('status', filterStatus.value);
    }
    if (filterQ.value.trim()) params.set('q', filterQ.value.trim());
    const qs = params.toString() ? `?${params.toString()}` : '';
    try {
      const rows = await api(`${API_BASE}${qs}`);
      if (!rows.length) {
        tableBody.innerHTML =
          '<tr><td colspan="5" class="muted">No documents yet. Click <strong>Import from Wiki</strong> or <strong>+ New Document</strong> to get started.</td></tr>';
        return;
      }
      tableBody.innerHTML = rows
        .map((d) => {
          const href = `${BASE_PATH}/${encodeURIComponent(d.doc_key)}`;
          const studioHref = `/contracts/${encodeURIComponent(d.doc_key)}`;
          const tplBadge = d.is_template ? ' <span class="doc-status doc-status-viewed">Template</span>' : '';
          const expBadge = d.expired ? ' <span class="doc-status doc-status-voided">Expired</span>' : '';
          return `<tr>
            <td class="mono"><a href="${href}" data-open-doc="${esc(d.doc_key)}">${esc(d.doc_key)}</a></td>
            <td>
              <a href="${href}" data-open-doc="${esc(d.doc_key)}" style="font-weight:600;">${esc(d.title)}</a>${tplBadge}${expBadge}${d.source_task_key ? ` <span class="muted mono" style="font-size:0.78rem;">(${esc(d.source_task_key)})</span>` : ''}
              <a href="${studioHref}" target="_blank" rel="noopener noreferrer" class="muted" style="font-size:0.76rem;margin-left:6px;" title="Open Full-Screen Studio in new window">↗</a>
            </td>
            <td><span class="doc-status doc-status-${esc(d.status)}">${esc(d.status)}</span></td>
            <td>${d.signed_count} / ${d.signer_count} signed${d.revision_count ? ` · v${d.revision_count}` : ''}</td>
            <td class="muted">${esc(formatAgo(d.updated_at))}</td>
          </tr>`;
        })
        .join('');
    } catch (err) {
      tableBody.innerHTML = `<tr><td colspan="5" class="muted">Error: ${esc(err.message)}</td></tr>`;
    }
  }

  tableBody.addEventListener('click', (e) => {
    const link = e.target.closest('[data-open-doc]');
    if (link) {
      e.preventDefault();
      navigate(`${BASE_PATH}/${encodeURIComponent(link.dataset.openDoc)}`);
    }
  });
  filterStatus.addEventListener('change', loadList);
  filterQ.addEventListener('input', () => {
    clearTimeout(filterQ._t);
    filterQ._t = setTimeout(loadList, 200);
  });

  // ── New Document Modal ──
  const newModal = document.getElementById('new-doc-modal');
  const closeNewModal = () => newModal.classList.add('hidden');
  document.getElementById('new-doc-btn').addEventListener('click', () => {
    document.getElementById('new-doc-form').reset();
    newModal.classList.remove('hidden');
    document.getElementById('nd-title').focus();
  });
  document.getElementById('nd-close').addEventListener('click', closeNewModal);
  document.getElementById('nd-cancel').addEventListener('click', closeNewModal);
  document.getElementById('new-doc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const created = await api(API_BASE, {
        method: 'POST',
        body: JSON.stringify({
          title: document.getElementById('nd-title').value.trim(),
          source_task_key: document.getElementById('nd-task').value.trim(),
          content_md: document.getElementById('nd-content').value,
        }),
      });
      closeNewModal();
      toast(`Created ${created.doc_key}`);
      navigate(`${BASE_PATH}/${encodeURIComponent(created.doc_key)}`);
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ── Import from Wiki Modal ──
  const wiModal = document.getElementById('wiki-import-modal');
  const wiList = document.getElementById('wi-list');
  document.getElementById('wi-close').addEventListener('click', () => wiModal.classList.add('hidden'));
  document.getElementById('import-wiki-btn').addEventListener('click', async () => {
    wiList.innerHTML = '<p class="muted">Loading Markdown files from Internal Wiki…</p>';
    wiModal.classList.remove('hidden');
    try {
      const files = await api(`${API_BASE}/wiki-sources`);
      if (!files.length) {
        wiList.innerHTML = '<p class="muted">No Markdown or text files found in the Internal Wiki yet.</p>';
        return;
      }
      wiList.innerHTML = files
        .map(
          (f) => `<div class="signer-item" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
            <div style="min-width:0;">
              <div style="font-weight:600;word-break:break-word;">${esc(f.label)}</div>
              <div class="muted" style="font-size:0.78rem;">${esc(f.space_slug)}/${esc(f.page_slug)} · ${(f.size_bytes / 1024).toFixed(1)} KB</div>
            </div>
            <button type="button" class="btn btn-sm btn-primary" data-import-file="${f.id}">Import</button>
          </div>`
        )
        .join('');
    } catch (err) {
      wiList.innerHTML = `<div class="banner banner-err">${esc(err.message)}</div>`;
    }
  });
  wiList.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-import-file]');
    if (!btn) return;
    btn.disabled = true;
    try {
      const created = await api(API_BASE, {
        method: 'POST',
        body: JSON.stringify({ source_wiki_file_id: Number(btn.dataset.importFile) }),
      });
      wiModal.classList.add('hidden');
      toast(`Imported into ${created.doc_key}`);
      navigate(`${BASE_PATH}/${encodeURIComponent(created.doc_key)}`);
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });

  // ── Route between List View and Reusable Contract Studio Widget ──
  async function route() {
    const key = currentKeyFromPath();
    if (!key) {
      document.title = 'Documents & Signatures — Brivoson Admin';
      detailView.classList.add('hidden');
      detailView.innerHTML = '';
      listView.classList.remove('hidden');
      await loadList();
      return;
    }

    listView.classList.add('hidden');
    detailView.classList.remove('hidden');
    document.title = `${key} — Contract Studio | Brivoson Admin`;

    if (window.BrivosonContractStudio) {
      window.BrivosonContractStudio.mount(detailView, {
        docKey: key,
        embedded: true,
        onBack: () => navigate(BASE_PATH),
        onDeleted: () => {
          toast(`Deleted ${key}`);
          navigate(BASE_PATH);
        },
      });
    } else {
      detailView.innerHTML = `<div class="banner banner-err">Contract Studio widget failed to load.</div><a href="${BASE_PATH}" class="btn btn-sm">← All Documents</a>`;
    }
  }

  await route();
})();

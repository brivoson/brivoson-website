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
  let currentUser = null;
  try {
    const me = await api('/api/auth/me');
    currentUser = me.user || me;
    if (window.initAdminShell) window.initAdminShell(currentUser);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    return;
  }

  function findCurrentUserSigner(signers = []) {
    if (!currentUser) return null;
    const uEmail = String(currentUser.email || '').trim().toLowerCase();
    const uName = String(currentUser.username || '').trim().toLowerCase();
    return (
      signers.find((s) => uEmail && String(s.email || '').trim().toLowerCase() === uEmail) ||
      signers.find((s) => uName && String(s.signer_key || '').trim().toLowerCase() === uName) ||
      null
    );
  }

  const listView = document.getElementById('docs-list-view');
  const detailView = document.getElementById('doc-detail-view');
  const tableBody = document.querySelector('#docs-table tbody');
  const filterStatus = document.getElementById('filter-status');
  const filterQ = document.getElementById('filter-q');

  let activeDoc = null;
  let draftSigners = [];
  let showPreview = false;
  let recentSigningLinks = [];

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

  function renderMarkdownWithSigPills(md, signers = []) {
    const byKey = new Map(signers.map((s) => [String(s.signer_key || '').toLowerCase(), s]));
    const stripped = String(md || '').replace(/<!--\s*contract-signers\s*:[\s\S]*?-->\s*/gi, '');
    const withFields = stripped.replace(
      /\{\{\s*field\s*:\s*([a-z0-9_-]+)\s*:\s*([^}]+?)\s*\}\}/gi,
      (_full, rawKey, rawLabel) => {
        const key = rawKey.toLowerCase();
        const label = rawLabel.trim();
        const s = byKey.get(key);
        const val = s?.field_values?.[label];
        if (val) return `**${esc(val)}**`;
        return `<span class="sig-pill">[${esc(label)} — ${esc(s ? s.name : rawKey)}]</span>`;
      }
    );
    const replaced = withFields.replace(
      /\{\{\s*(signature|sig|date)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi,
      (_full, kind, rawKey) => {
        const key = rawKey.toLowerCase();
        const s = byKey.get(key);
        const label = s ? s.name : rawKey;
        if (kind.toLowerCase() === 'date') {
          if (s && s.status === 'signed' && s.signed_at) {
            return `\`${String(s.signed_at).slice(0, 10)}\``;
          }
          return `\`[Date: ${label}]\``;
        }
        if (s && s.status === 'signed') {
          return `<span class="sig-pill signed">✓ Signed: ${esc(s.signed_name || s.name)}</span>`;
        }
        return `<span class="sig-pill">✍ Signature: ${esc(label)}</span>`;
      }
    );
    if (window.marked && window.DOMPurify) {
      const html = window.marked.parse(replaced, { breaks: true, gfm: true });
      const clean = window.DOMPurify.sanitize(html, {
        ADD_ATTR: ['class'],
        FORBID_ATTR: ['style'],
        FORBID_TAGS: ['style', 'form'],
      });
      return `<div class="md-body">${clean}</div>`;
    }
    return `<pre>${esc(replaced)}</pre>`;
  }

  function detectBracketStubs(md) {
    const matches = String(md || '').match(/\[[A-Z][A-Z0-9 _/.,-]{2,60}\]/g) || [];
    const seen = new Set();
    const out = [];
    for (const m of matches) {
      if (m === '[!NOTE]' || m === '[!TIP]' || m === '[!WARNING]' || m === '[!IMPORTANT]') continue;
      if (!seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
    }
    return out;
  }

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
          const tplBadge = d.is_template ? ' <span class="doc-status doc-status-viewed">Template</span>' : '';
          const expBadge = d.expired ? ' <span class="doc-status doc-status-voided">Expired</span>' : '';
          return `<tr>
            <td class="mono"><a href="${href}" data-open-doc="${esc(d.doc_key)}">${esc(d.doc_key)}</a></td>
            <td><a href="${href}" data-open-doc="${esc(d.doc_key)}" style="font-weight:600;">${esc(d.title)}</a>${tplBadge}${expBadge}${d.source_task_key ? ` <span class="muted mono" style="font-size:0.78rem;">(${esc(d.source_task_key)})</span>` : ''}</td>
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

  // ── Save PDF to Wiki Modal ──
  const swModal = document.getElementById('save-wiki-modal');
  const closeSwModal = () => swModal.classList.add('hidden');
  document.getElementById('sw-close').addEventListener('click', closeSwModal);
  document.getElementById('sw-cancel').addEventListener('click', closeSwModal);
  document.getElementById('save-wiki-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeDoc) return;
    try {
      const saved = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/save-to-wiki`, {
        method: 'POST',
        body: JSON.stringify({
          space_slug: document.getElementById('sw-space').value.trim(),
          page_slug: document.getElementById('sw-page').value.trim(),
          label: document.getElementById('sw-label').value.trim(),
        }),
      });
      closeSwModal();
      toast(`Saved "${saved.label}" to ${saved.space_slug}/${saved.page_slug}`);
      await reloadDoc();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // ── Revision Diff Modal ──
  const rdModal = document.getElementById('rev-diff-modal');
  const rdFrom = document.getElementById('rdm-from');
  const rdTo = document.getElementById('rdm-to');
  const rdDiff = document.getElementById('rdm-diff');
  const rdStats = document.getElementById('rdm-stats');
  let loadedRevs = [];

  document.getElementById('rdm-close')?.addEventListener('click', () => rdModal?.classList.add('hidden'));

  function computeLineDiff(oldText, newText) {
    const a = String(oldText || '').split('\n');
    const b = String(newText || '').split('\n');
    const m = a.length;
    const n = b.length;
    // LCS DP for clean line-by-line diff (fast for contracts up to ~2000 lines)
    if (m * n > 2_000_000) {
      return [
        ...a.map((l) => ({ type: 'del', text: l })),
        ...b.map((l) => ({ type: 'add', text: l })),
      ];
    }
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) {
        out.push({ type: 'same', text: a[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ type: 'del', text: a[i++] });
      } else {
        out.push({ type: 'add', text: b[j++] });
      }
    }
    while (i < m) out.push({ type: 'del', text: a[i++] });
    while (j < n) out.push({ type: 'add', text: b[j++] });
    return out;
  }

  function renderSelectedDiff() {
    const revA = loadedRevs.find((r) => String(r.version_number) === rdFrom.value);
    const revB = loadedRevs.find((r) => String(r.version_number) === rdTo.value);
    if (!revA || !revB) return;
    const lines = computeLineDiff(revA.content_md, revB.content_md);
    const adds = lines.filter((l) => l.type === 'add').length;
    const dels = lines.filter((l) => l.type === 'del').length;
    rdStats.textContent = `+${adds} added, -${dels} removed`;
    if (adds === 0 && dels === 0) {
      rdDiff.innerHTML = '<div class="diff-line muted">No text differences between these two revisions.</div>';
      return;
    }
    rdDiff.innerHTML = lines
      .map((l) => {
        const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
        const cls = l.type === 'add' ? 'diff-line diff-add' : l.type === 'del' ? 'diff-line diff-del' : 'diff-line';
        return `<div class="${cls}">${esc(prefix + l.text)}</div>`;
      })
      .join('');
  }

  rdFrom?.addEventListener('change', renderSelectedDiff);
  rdTo?.addEventListener('change', renderSelectedDiff);

  async function openRevisionDiffModal() {
    if (!activeDoc || !rdModal) return;
    rdDiff.innerHTML = '<div class="diff-line muted">Loading revisions…</div>';
    rdModal.classList.remove('hidden');
    try {
      loadedRevs = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/revisions`);
      if (loadedRevs.length < 2) {
        rdDiff.innerHTML = '<div class="diff-line muted">At least two revisions are needed to compare changes.</div>';
        return;
      }
      const opts = loadedRevs
        .map((r) => `<option value="${r.version_number}">v${r.version_number} (${esc(r.edited_by)} · ${esc(r.summary || 'Edit')})</option>`)
        .join('');
      rdFrom.innerHTML = opts;
      rdTo.innerHTML = opts;
      rdFrom.value = String(loadedRevs[1].version_number);
      rdTo.value = String(loadedRevs[0].version_number);
      renderSelectedDiff();
    } catch (err) {
      rdDiff.innerHTML = `<div class="banner banner-err">${esc(err.message)}</div>`;
    }
  }

  // ── Detail / Editor View ──
  async function reloadDoc() {
    if (!activeDoc) return;
    activeDoc = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}`);
    draftSigners = (activeDoc.signers || []).map((s) => ({
      signer_key: s.signer_key,
      name: s.name,
      email: s.email,
      role_label: s.role_label || '',
    }));
    renderDetail();
  }

  function renderDetail() {
    if (!activeDoc) return;
    const isDraft = activeDoc.status === 'draft';
    const isPending = activeDoc.status === 'pending';
    const isCompleted = activeDoc.status === 'completed';
    const mySigner = findCurrentUserSigner(activeDoc.signers || []);
    const iAlreadySigned = Boolean(isPending && mySigner && mySigner.status === 'signed');
    const pdfApiUrl = `${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/pdf`;
    const pdfViewUrl = `/view?src=${encodeURIComponent(pdfApiUrl)}&name=${encodeURIComponent(`${activeDoc.title || activeDoc.doc_key}.pdf`)}`;
    const taskHref = activeDoc.source_task_key
      ? `/portal/admin/tasks/${encodeURIComponent(activeDoc.source_task_key)}`
      : '';
    document.title = `${activeDoc.doc_key} — ${activeDoc.title}`;

    const stubs = isDraft ? detectBracketStubs(activeDoc.content_md) : [];

    const linksBannerHtml = recentSigningLinks.length
      ? `<div class="banner banner-ok" style="margin-bottom:14px;">
          <strong>Signing links generated!</strong> Share these unique links with each signer (also emailed if SMTP is configured):
          ${recentSigningLinks
            .map(
              (l) => `<div class="link-copy-row">
                <strong style="min-width:130px;">${esc(l.name)}</strong>
                <input type="text" readonly value="${esc(l.url)}" />
                <button type="button" class="btn btn-sm" data-copy-link="${esc(l.url)}">Copy</button>
                <a class="btn btn-sm btn-primary" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">Open</a>
              </div>`
            )
            .join('')}
        </div>`
      : '';

    const signersHtml = isDraft
      ? `${draftSigners
          .map(
            (s, idx) => `<div class="signer-item" data-signer-idx="${idx}">
              <div class="signer-item-grid">
                <input type="text" placeholder="Full Name" value="${esc(s.name)}" data-sf="name" />
                <input type="email" placeholder="Email" value="${esc(s.email)}" data-sf="email" />
                <input type="text" placeholder="Key (e.g. phil)" value="${esc(s.signer_key)}" data-sf="signer_key" class="mono" />
                <input type="text" placeholder="Role (e.g. Managing Member)" value="${esc(s.role_label)}" data-sf="role_label" />
              </div>
              <div class="btn-group" style="margin-top:8px;justify-content:space-between;">
                <div class="btn-group">
                  <button type="button" class="btn btn-sm" data-insert-sig="${esc(s.signer_key || `signer-${idx + 1}`)}">+ Signature</button>
                  <button type="button" class="btn btn-sm" data-insert-date="${esc(s.signer_key || `signer-${idx + 1}`)}">+ Date</button>
                  <button type="button" class="btn btn-sm" data-insert-field="${esc(s.signer_key || `signer-${idx + 1}`)}">+ Field</button>
                </div>
                <button type="button" class="btn btn-sm btn-danger" data-remove-signer="${idx}">Remove</button>
              </div>
            </div>`
          )
          .join('')}
          <button type="button" class="btn btn-sm" id="add-signer-btn" style="width:100%;">+ Add Signer</button>`
      : (activeDoc.signers || [])
          .map(
            (s) => `<div class="signer-item">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                <strong>${esc(s.name)}</strong>
                <span class="doc-status doc-status-${esc(s.status)}">${esc(s.status)}</span>
              </div>
              <div class="muted" style="font-size:0.8rem;margin-top:2px;">${esc(s.email)}${s.role_label ? ` · ${esc(s.role_label)}` : ''}</div>
              ${s.signed_at ? `<div class="muted" style="font-size:0.76rem;margin-top:4px;">Signed ${esc(s.signed_at)} UTC${s.signed_ip ? ` · IP ${esc(s.signed_ip)}` : ''}</div>` : ''}
              ${s.decline_reason ? `<div class="muted" style="font-size:0.78rem;color:#b91c1c;margin-top:4px;">Reason: ${esc(s.decline_reason)}</div>` : ''}
              ${isPending && s.status !== 'signed' ? `<div class="btn-group" style="margin-top:8px;"><button type="button" class="btn btn-sm" data-magic-link="${s.id}">Copy Magic Link</button><button type="button" class="btn btn-sm" data-resend-signer="${s.id}">Resend Email</button></div>` : ''}
            </div>`
          )
          .join('');

    const stubsCardHtml =
      isDraft && stubs.length
        ? `<section class="card" style="margin-bottom:16px;">
            <h3 style="margin:0 0 6px;">Bracketed Stubs (${stubs.length})</h3>
            <p class="muted" style="margin:0 0 10px;font-size:0.8rem;">Fill in placeholder stubs across the entire document.</p>
            ${stubs
              .map(
                (st, i) => `<div class="stub-row">
                  <input type="text" id="stub-val-${i}" placeholder="${esc(st)}" title="${esc(st)}" />
                  <button type="button" class="btn btn-sm" data-replace-stub="${esc(st)}" data-stub-idx="${i}">Fill</button>
                </div>`
              )
              .join('')}
          </section>`
        : '';

    const revisions = activeDoc.revisions || [];
    const revisionsHtml = revisions.length
      ? revisions
          .slice(0, 15)
          .map(
            (r) => `<div class="event-row" style="align-items:center;">
              <div>
                <strong>v${r.version_number}</strong> · ${esc(r.edited_by)}
                ${r.summary ? `<div class="muted" style="font-size:0.75rem;">${esc(r.summary)}</div>` : ''}
              </div>
              <div class="btn-group">
                <span class="muted" style="font-size:0.74rem;">${esc(formatAgo(r.created_at))}</span>
                ${isDraft && r.version_number < revisions[0].version_number ? `<button type="button" class="btn btn-sm" data-restore-rev="${r.id}" style="padding:2px 7px;font-size:0.74rem;">Restore</button>` : ''}
              </div>
            </div>`
          )
          .join('')
      : '<p class="muted" style="margin:0;font-size:0.84rem;">No revisions yet.</p>';

    const eventsHtml = (activeDoc.events || []).length
      ? activeDoc.events
          .slice(0, 20)
          .map(
            (ev) => `<div class="event-row">
              <span><strong>${esc(ev.event_type)}</strong> · ${esc(ev.actor || 'system')}</span>
              <span class="muted">${esc(formatAgo(ev.created_at))}</span>
            </div>`
          )
          .join('')
      : '<p class="muted" style="margin:0;font-size:0.84rem;">No events yet.</p>';

    detailView.innerHTML = `
      <div class="toolbar-row">
        <div class="btn-group">
          <a href="${BASE_PATH}" id="doc-back-btn" class="btn btn-sm">← All Documents</a>
          ${taskHref ? `<a href="${esc(taskHref)}" class="btn btn-sm">← Task ${esc(activeDoc.source_task_key)}</a>` : ''}
          <span class="mono" style="font-weight:700;">${esc(activeDoc.doc_key)}</span>
          <span class="doc-status doc-status-${esc(activeDoc.status)}">${esc(activeDoc.status)}</span>
        </div>
        <div class="btn-group">
          <a class="btn btn-sm" href="/contracts/${encodeURIComponent(activeDoc.doc_key)}" target="_blank" rel="noopener noreferrer">Full-Screen Studio ↗</a>
          ${isDraft ? '<button type="button" class="btn btn-sm" id="doc-save-btn">Save Draft</button>' : ''}
          ${
            isDraft
              ? '<button type="button" class="btn btn-sm" id="doc-preview-pdf-btn">Preview PDF</button>'
              : `<a class="btn btn-sm${isCompleted ? ' btn-primary' : ''}" href="${esc(pdfViewUrl)}" target="_blank" rel="noopener noreferrer">${isCompleted ? 'View Signed PDF' : 'Preview PDF'}</a>`
          }
          ${isCompleted ? '<button type="button" class="btn btn-sm" id="doc-email-pdf-btn">Email PDF</button>' : ''}
          ${isCompleted ? '<button type="button" class="btn btn-sm" id="doc-save-wiki-btn">Save to Wiki</button>' : ''}
          ${
            iAlreadySigned
              ? '<span class="doc-status doc-status-signed">✓ You Signed · Waiting on others</span>'
              : isDraft || isPending
                ? '<button type="button" class="btn btn-sm btn-primary" id="doc-sign-now-btn">✍ Sign Contract</button>'
                : ''
          }
          ${isDraft ? '<button type="button" class="btn btn-sm" id="doc-send-btn">Send Links</button>' : ''}
          ${isPending ? '<button type="button" class="btn btn-sm" id="doc-remind-btn">Send Reminder</button>' : ''}
          ${activeDoc.is_template ? '<button type="button" class="btn btn-sm btn-primary" id="doc-use-tpl-btn">Use Template</button>' : ''}
          ${!isDraft ? '<button type="button" class="btn btn-sm" id="doc-dup-btn">Duplicate to Draft</button>' : ''}
          ${isPending ? '<button type="button" class="btn btn-sm btn-danger" id="doc-void-btn">Void</button>' : ''}
          ${isDraft || activeDoc.status === 'voided' ? '<button type="button" class="btn btn-sm btn-danger" id="doc-del-btn">Delete</button>' : ''}
        </div>
      </div>

      ${linksBannerHtml}

      <div class="doc-grid">
        <div>
          <section class="card">
            ${
              isDraft
                ? `<div class="form-grid-2" style="margin-bottom:12px;">
                    <div class="field" style="margin:0;">
                      <label for="doc-title-in">Title</label>
                      <input id="doc-title-in" type="text" value="${esc(activeDoc.title)}" />
                    </div>
                    <div class="field" style="margin:0;">
                      <label for="doc-task-in">Linked Task Key</label>
                      <input id="doc-task-in" type="text" value="${esc(activeDoc.source_task_key || '')}" placeholder="e.g. admin-6" />
                    </div>
                  </div>
                  <div class="toolbar-row" style="margin-bottom:8px;">
                    <span class="muted" style="font-size:0.82rem;">Use <code>{{signature:key}}</code> and <code>{{date:key}}</code> tags anywhere in the document.</span>
                    <button type="button" class="btn btn-sm" id="toggle-preview-btn">${showPreview ? 'Edit Markdown' : 'Preview Document'}</button>
                  </div>
                  ${
                    showPreview
                      ? `<div class="doc-preview-pane">${renderMarkdownWithSigPills(activeDoc.content_md, draftSigners)}</div>`
                      : `<textarea id="doc-md-ta" class="doc-editor-ta">${esc(activeDoc.content_md)}</textarea>`
                  }`
                : `<div style="margin-bottom:12px;">
                    <h2 style="margin:0 0 4px;">${esc(activeDoc.title)}</h2>
                    <div class="muted mono" style="font-size:0.78rem;">SHA-256: ${esc(activeDoc.content_sha256 || '—')}</div>
                  </div>
                  <div class="doc-preview-pane">${renderMarkdownWithSigPills(activeDoc.content_md, activeDoc.signers || [])}</div>`
            }
          </section>
        </div>

        <div>
          ${stubsCardHtml}

          <section class="card" style="margin-bottom:16px;">
            <h3 style="margin:0 0 10px;">Signers</h3>
            ${signersHtml}
          </section>

          <section class="card" style="margin-bottom:16px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <h3 style="margin:0;">Revisions (${revisions.length})</h3>
              ${revisions.length >= 2 ? '<button type="button" class="btn btn-sm" id="doc-diff-btn">Compare Changes</button>' : ''}
            </div>
            ${revisionsHtml}
          </section>

          <section class="card" style="margin-bottom:16px;">
            <h3 style="margin:0 0 10px;">Settings</h3>
            <div class="field" style="margin-bottom:8px;">
              <label for="doc-expires-in" style="font-size:0.8rem;">Expiration Date (optional)</label>
              <input id="doc-expires-in" type="date" value="${esc((activeDoc.expires_at || '').slice(0, 10))}" />
            </div>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;margin-bottom:6px;cursor:pointer;">
              <input id="doc-allow-edits-in" type="checkbox" style="width:auto;" ${activeDoc.allow_signer_edits ? 'checked' : ''} />
              Allow signer change requests / edits
            </label>
            <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;cursor:pointer;">
              <input id="doc-is-tpl-in" type="checkbox" style="width:auto;" ${activeDoc.is_template ? 'checked' : ''} />
              Mark as reusable Template
            </label>
          </section>

          <section class="card">
            <h3 style="margin:0 0 8px;">Audit Trail</h3>
            ${eventsHtml}
          </section>
        </div>
      </div>
    `;

    bindDetailHandlers();
  }

  function syncDraftInputsFromDom() {
    if (!activeDoc || activeDoc.status !== 'draft') return;
    const titleEl = document.getElementById('doc-title-in');
    const taskEl = document.getElementById('doc-task-in');
    const mdEl = document.getElementById('doc-md-ta');
    const expEl = document.getElementById('doc-expires-in');
    const allowEl = document.getElementById('doc-allow-edits-in');
    const tplEl = document.getElementById('doc-is-tpl-in');
    if (titleEl) activeDoc.title = titleEl.value;
    if (taskEl) activeDoc.source_task_key = taskEl.value;
    if (mdEl) activeDoc.content_md = mdEl.value;
    if (expEl) activeDoc.expires_at = expEl.value;
    if (allowEl) activeDoc.allow_signer_edits = allowEl.checked;
    if (tplEl) activeDoc.is_template = tplEl.checked;
    document.querySelectorAll('[data-signer-idx]').forEach((el) => {
      const idx = Number(el.dataset.signerIdx);
      if (!draftSigners[idx]) return;
      el.querySelectorAll('[data-sf]').forEach((inp) => {
        draftSigners[idx][inp.dataset.sf] = inp.value;
      });
    });
  }

  async function saveDraft(quiet = false) {
    syncDraftInputsFromDom();
    const updated = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        title: activeDoc.title,
        source_task_key: activeDoc.source_task_key,
        content_md: activeDoc.content_md,
        expires_at: activeDoc.expires_at || '',
        allow_signer_edits: activeDoc.allow_signer_edits,
        is_template: activeDoc.is_template,
        signers: draftSigners,
      }),
    });
    activeDoc = updated;
    draftSigners = (updated.signers || []).map((s) => ({
      signer_key: s.signer_key,
      name: s.name,
      email: s.email,
      role_label: s.role_label || '',
    }));
    if (!quiet) toast('Draft saved');
    renderDetail();
  }

  function insertAtCursor(text) {
    syncDraftInputsFromDom();
    if (showPreview) {
      showPreview = false;
      activeDoc.content_md = `${activeDoc.content_md || ''}\n${text}`;
      renderDetail();
      return;
    }
    const ta = document.getElementById('doc-md-ta');
    if (!ta) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = `${ta.value.slice(0, start)}${text}${ta.value.slice(end)}`;
    activeDoc.content_md = ta.value;
    autoSizeEditorTextarea(ta);
    ta.focus();
    ta.selectionStart = ta.selectionEnd = start + text.length;
  }

  function autoSizeEditorTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(520, ta.scrollHeight + 12)}px`;
  }

  function bindDetailHandlers() {
    const mdTa = document.getElementById('doc-md-ta');
    if (mdTa) {
      autoSizeEditorTextarea(mdTa);
      mdTa.addEventListener('input', () => autoSizeEditorTextarea(mdTa));
    }

    document.getElementById('doc-back-btn')?.addEventListener('click', (e) => {
      e.preventDefault();
      recentSigningLinks = [];
      navigate(BASE_PATH);
    });

    document.getElementById('toggle-preview-btn')?.addEventListener('click', () => {
      syncDraftInputsFromDom();
      showPreview = !showPreview;
      renderDetail();
    });

    document.getElementById('doc-save-btn')?.addEventListener('click', async () => {
      try {
        await saveDraft(false);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-preview-pdf-btn')?.addEventListener('click', async () => {
      syncDraftInputsFromDom();
      const previewWin = window.open('', '_blank');
      if (previewWin) {
        previewWin.document.title = `Preview — ${activeDoc.title || activeDoc.doc_key}`;
        previewWin.document.body.innerHTML =
          '<p style="font-family:system-ui,sans-serif;padding:24px;color:#374151;">Generating live PDF preview…</p>';
      }
      try {
        const res = await fetch(`${API_BASE}/preview-pdf`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            doc_key: activeDoc.doc_key,
            title: activeDoc.title,
            content_md: activeDoc.content_md,
            signers: draftSigners,
          }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Preview failed (${res.status})`);
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        if (previewWin && !previewWin.closed) {
          previewWin.location.href = blobUrl;
        } else {
          window.open(blobUrl, '_blank', 'noopener,noreferrer');
        }
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
      } catch (err) {
        if (previewWin && !previewWin.closed) previewWin.close();
        toast(err.message, true);
      }
    });

    document.getElementById('add-signer-btn')?.addEventListener('click', () => {
      syncDraftInputsFromDom();
      draftSigners.push({
        signer_key: `signer-${draftSigners.length + 1}`,
        name: '',
        email: '',
        role_label: '',
      });
      renderDetail();
    });

    document.getElementById('doc-sign-now-btn')?.addEventListener('click', async () => {
      try {
        if (activeDoc.status === 'draft') {
          await saveDraft(true);
          const stubs = detectBracketStubs(activeDoc.content_md);
          const msg = stubs.length
            ? `There are ${stubs.length} unfilled bracketed stub(s). Locking the contract for signature prevents further edits. Continue to sign?`
            : 'Lock this contract and open your signing page now?';
          const ok = await window.brivosonDialog.confirm({
            title: 'Lock & Sign Contract',
            message: msg,
            confirmLabel: 'Lock & Sign',
          });
          if (!ok) return;
        }
        const res = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/start-signing`, {
          method: 'POST',
          body: JSON.stringify({}),
        });
        if (res.signing_path) {
          location.href = res.signing_path;
        } else if (res.needs_selection && Array.isArray(res.signers)) {
          const chosenId = await window.brivosonDialog.choose({
            title: 'Choose Signer',
            message: 'Select which signer you are signing as:',
            choices: res.signers.map((s) => ({ label: s.name, sublabel: s.email, value: s.id })),
          });
          if (!chosenId) return;
          const res2 = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/start-signing`, {
            method: 'POST',
            body: JSON.stringify({ signer_id: chosenId }),
          });
          if (res2.signing_path) location.href = res2.signing_path;
        }
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-send-btn')?.addEventListener('click', async () => {
      try {
        await saveDraft(true);
        const ok = await window.brivosonDialog.confirm({
          title: 'Send Signing Links',
          message: 'Lock this document and send signing links to all listed signers?',
          confirmLabel: 'Lock & Send',
        });
        if (!ok) return;
        const res = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/send`, { method: 'POST' });
        activeDoc = res.document;
        recentSigningLinks = res.signing_links || [];
        toast(res.smtp_configured ? `Sent! Emailed ${res.emailed} signer(s).` : 'Document locked! Copy signing links above.');
        renderDetail();
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-void-btn')?.addEventListener('click', async () => {
      const reason = await window.brivosonDialog.prompt({
        title: `Void ${activeDoc.doc_key}`,
        message: 'Voiding invalidates all outstanding signing links for this document.',
        label: 'Reason (optional)',
        placeholder: 'e.g. Duplicate contract, updated legal name',
        confirmLabel: 'Void Document',
        danger: true,
      });
      if (reason === null) return;
      try {
        activeDoc = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/void`, {
          method: 'POST',
          body: JSON.stringify({ reason }),
        });
        recentSigningLinks = [];
        toast('Document voided');
        renderDetail();
      } catch (err) {
        toast(err.message, true);
      }
    });

    // Metadata settings auto-save (works on both draft and non-draft docs)
    const saveMetaSetting = async () => {
      try {
        activeDoc = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            expires_at: document.getElementById('doc-expires-in')?.value || '',
            allow_signer_edits: Boolean(document.getElementById('doc-allow-edits-in')?.checked),
            is_template: Boolean(document.getElementById('doc-is-tpl-in')?.checked),
          }),
        });
        toast('Settings updated');
        renderDetail();
      } catch (err) {
        toast(err.message, true);
      }
    };
    document.getElementById('doc-expires-in')?.addEventListener('change', saveMetaSetting);
    document.getElementById('doc-allow-edits-in')?.addEventListener('change', saveMetaSetting);
    document.getElementById('doc-is-tpl-in')?.addEventListener('change', saveMetaSetting);

    document.getElementById('doc-remind-btn')?.addEventListener('click', async () => {
      try {
        const res = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/remind`, { method: 'POST' });
        recentSigningLinks = res.signing_links || [];
        toast(res.smtp_configured ? `Reminded ${res.emailed} signer(s)` : 'Fresh reminder links generated above');
        await reloadDoc();
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-use-tpl-btn')?.addEventListener('click', async () => {
      const title = await window.brivosonDialog.prompt({
        title: 'Create Contract from Template',
        label: 'New contract title',
        defaultValue: activeDoc.title,
        confirmLabel: 'Next',
      });
      if (!title || !title.trim()) return;
      const taskKey = await window.brivosonDialog.prompt({
        title: 'Link to Task (Optional)',
        label: 'Task key (e.g. admin-9)',
        placeholder: 'Leave blank for no linked task',
        confirmLabel: 'Create Draft',
      });
      if (taskKey === null) return;
      try {
        const created = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/use-template`, {
          method: 'POST',
          body: JSON.stringify({ title: title.trim(), source_task_key: (taskKey || '').trim() }),
        });
        toast(`Created ${created.doc_key} from template`);
        navigate(`${BASE_PATH}/${encodeURIComponent(created.doc_key)}`);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-diff-btn')?.addEventListener('click', () => openRevisionDiffModal());

    document.getElementById('doc-dup-btn')?.addEventListener('click', async () => {
      try {
        const shouldVoidOld =
          activeDoc.status === 'pending' &&
          (await window.brivosonDialog.confirm({
            title: 'Void Current Pending Contract?',
            message: `Void ${activeDoc.doc_key} now so signers are not asked to sign both copies?`,
            confirmLabel: 'Void Old & Duplicate',
            cancelLabel: 'Keep Old Pending',
          }));
        const copy = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/duplicate`, { method: 'POST' });
        if (shouldVoidOld) {
          await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/void`, {
            method: 'POST',
            body: JSON.stringify({ reason: `Replaced by ${copy.doc_key}` }),
          });
        }
        recentSigningLinks = [];
        toast(shouldVoidOld ? `Voided ${activeDoc.doc_key} and created ${copy.doc_key}` : `Duplicated as ${copy.doc_key}`);
        navigate(`${BASE_PATH}/${encodeURIComponent(copy.doc_key)}`);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-del-btn')?.addEventListener('click', async () => {
      const ok = await window.brivosonDialog.confirm({
        title: `Delete ${activeDoc.doc_key}`,
        message: `Permanently delete ${activeDoc.doc_key}? This cannot be undone.`,
        confirmLabel: 'Delete Permanently',
        danger: true,
      });
      if (!ok) return;
      try {
        await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}`, { method: 'DELETE' });
        toast('Document deleted');
        navigate(BASE_PATH);
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-email-pdf-btn')?.addEventListener('click', async () => {
      const extra = await window.brivosonDialog.prompt({
        title: 'Email Executed PDF',
        message: 'Leave blank to email all signers, or add extra comma-separated email addresses.',
        label: 'Extra recipients (optional)',
        placeholder: 'name@example.com, other@example.com',
        confirmLabel: 'Send Email',
      });
      if (extra === null) return;
      try {
        const res = await api(`${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/email-pdf`, {
          method: 'POST',
          body: JSON.stringify({ extra_emails: extra }),
        });
        toast(`Emailed signed PDF to ${res.sent} recipient(s)`);
        await reloadDoc();
      } catch (err) {
        toast(err.message, true);
      }
    });

    document.getElementById('doc-save-wiki-btn')?.addEventListener('click', () => {
      document.getElementById('sw-label').value = `${activeDoc.title} (Signed).pdf`;
      swModal.classList.remove('hidden');
    });

    detailView.onclick = async (e) => {
      const copyBtn = e.target.closest('[data-copy-link]');
      if (copyBtn) {
        await navigator.clipboard?.writeText(copyBtn.dataset.copyLink).catch(() => {});
        toast('Signing link copied');
        return;
      }

      const remBtn = e.target.closest('[data-remove-signer]');
      if (remBtn) {
        syncDraftInputsFromDom();
        draftSigners.splice(Number(remBtn.dataset.removeSigner), 1);
        renderDetail();
        return;
      }

      const insSig = e.target.closest('[data-insert-sig]');
      if (insSig) {
        insertAtCursor(`{{signature:${insSig.dataset.insertSig}}}`);
        return;
      }

      const insDate = e.target.closest('[data-insert-date]');
      if (insDate) {
        insertAtCursor(`{{date:${insDate.dataset.insertDate}}}`);
        return;
      }

      const insField = e.target.closest('[data-insert-field]');
      if (insField) {
        const label = await window.brivosonDialog.prompt({
          title: 'Insert Signer Field',
          label: 'Field label',
          placeholder: 'e.g. Notice Address, Middle Name',
          confirmLabel: 'Insert Field',
        });
        if (label && label.trim()) {
          insertAtCursor(`{{field:${insField.dataset.insertField}:${label.trim()}}}`);
        }
        return;
      }

      const repBtn = e.target.closest('[data-replace-stub]');
      if (repBtn) {
        syncDraftInputsFromDom();
        const stub = repBtn.dataset.replaceStub;
        const val = document.getElementById(`stub-val-${repBtn.dataset.stubIdx}`)?.value || '';
        if (!val.trim()) return toast('Enter a replacement value first', true);
        activeDoc.content_md = String(activeDoc.content_md || '').split(stub).join(val.trim());
        toast(`Replaced ${stub}`);
        renderDetail();
        return;
      }

      const magicBtn = e.target.closest('[data-magic-link]');
      if (magicBtn) {
        const signerId = Number(magicBtn.dataset.magicLink);
        try {
          const res = await api(
            `${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/signers/${signerId}/magic-link`,
            { method: 'POST' }
          );
          await navigator.clipboard?.writeText(res.signing_url).catch(() => {});
          toast(`Direct magic link copied for ${res.signer?.name || 'signer'}`);
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const restoreBtn = e.target.closest('[data-restore-rev]');
      if (restoreBtn) {
        const ok = await window.brivosonDialog.confirm({
          title: 'Restore Revision',
          message: 'Restore this revision into the current draft?',
          confirmLabel: 'Restore',
        });
        if (!ok) return;
        try {
          activeDoc = await api(
            `${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/revisions/${Number(restoreBtn.dataset.restoreRev)}/restore`,
            { method: 'POST' }
          );
          toast('Revision restored');
          renderDetail();
        } catch (err) {
          toast(err.message, true);
        }
        return;
      }

      const resendBtn = e.target.closest('[data-resend-signer]');
      if (resendBtn) {
        const signerId = Number(resendBtn.dataset.resendSigner);
        const signer = (activeDoc.signers || []).find((s) => s.id === signerId);
        try {
          const res = await api(
            `${API_BASE}/${encodeURIComponent(activeDoc.doc_key)}/signers/${signerId}/resend`,
            { method: 'POST' }
          );
          recentSigningLinks = [
            { name: signer ? signer.name : 'Signer', email: signer?.email || '', url: res.signing_url },
          ];
          toast(res.emailed ? 'New signing link emailed!' : 'New signing link generated!');
          await reloadDoc();
        } catch (err) {
          toast(err.message, true);
        }
      }
    };
  }

  async function route() {
    const key = currentKeyFromPath();
    if (!key) {
      activeDoc = null;
      showPreview = false;
      recentSigningLinks = [];
      document.title = 'Documents & Signatures — Brivoson Admin';
      detailView.classList.add('hidden');
      listView.classList.remove('hidden');
      await loadList();
      return;
    }

    listView.classList.add('hidden');
    detailView.classList.remove('hidden');
    detailView.innerHTML = '<section class="card"><p class="muted" style="margin:0;">Loading document…</p></section>';
    try {
      activeDoc = await api(`${API_BASE}/${encodeURIComponent(key)}`);
      draftSigners = (activeDoc.signers || []).map((s) => ({
        signer_key: s.signer_key,
        name: s.name,
        email: s.email,
        role_label: s.role_label || '',
      }));
      showPreview = false;
      renderDetail();
    } catch (err) {
      detailView.innerHTML = `<div class="banner banner-err">${esc(err.message)}</div><a href="${BASE_PATH}" class="btn btn-sm">← All Documents</a>`;
    }
  }

  await route();
})();

'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let myAccess = { spaces: [], pages: [], projects: [] };
let projects = [];
let currentProject = null;
let clientPreview = new URLSearchParams(location.search).get('preview') === 'client';

// Project Wiki state
let wikiPages = [];
let wikiCanEdit = false;
let currentWikiPage = null;
let wikiEditorMode = null; // 'edit' | 'create' | null
let wikiPreviewing = false;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtDuration(sec) {
  const n = Number(sec) || 0;
  if (!n) return '0s';
  const m = Math.floor(n / 60);
  const s = n % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

// Lightweight XSS-safe GFM Markdown renderer (HTML escaped first).
function renderMarkdown(md) {
  const src = String(md || '').replace(/\r\n/g, '\n');
  const codeBlocks = [];
  const text = src.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, _lang, body) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code>${esc(body.replace(/\n$/, ''))}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const inline = (line) => {
    const tokens = [];
    const stash = (html) => {
      const idx = tokens.length;
      tokens.push(html);
      return `@@TOK_${idx}@@`;
    };
    let s = esc(line);
    s = s.replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${code}</code>`));
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_m, label, href) =>
      stash(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    );
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, (_m, url) => {
      const clean = url.replace(/[.,;:!?]+$/, '');
      const trail = url.slice(clean.length);
      return stash(`<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>`) + trail;
    });
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    s = s.replace(/@@TOK_(\d+)@@/g, (_m, i) => tokens[Number(i)]);
    return s;
  };

  const splitTableRow = (row) => {
    let trimmed = row.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
    return trimmed.split('|').map((c) => c.trim());
  };
  const isTableSep = (line) => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);

  const lines = text.split('\n');
  const out = [];
  let listType = null;

  const closeLists = () => {
    if (listType === 'ul' || listType === 'task') out.push('</ul>');
    else if (listType === 'ol') out.push('</ol>');
    listType = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^@@CODEBLOCK_(\d+)@@$/.test(trimmed)) {
      closeLists();
      out.push(codeBlocks[Number(trimmed.match(/\d+/)[0])]);
      continue;
    }
    if (!trimmed) {
      closeLists();
      continue;
    }
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      closeLists();
      const headers = splitTableRow(trimmed);
      let html = '<div class="table-wrap"><table><thead><tr>';
      for (const h of headers) html += `<th>${inline(h)}</th>`;
      html += '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        html += '<tr>';
        for (let c = 0; c < headers.length; c++) html += `<td>${inline(cells[c] || '')}</td>`;
        html += '</tr>';
        i++;
      }
      i--;
      html += '</tbody></table></div>';
      out.push(html);
      continue;
    }
    if (/^---+$/.test(trimmed)) {
      closeLists();
      out.push('<hr />');
      continue;
    }
    const h = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      closeLists();
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      continue;
    }
    if (trimmed.startsWith('> ')) {
      closeLists();
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
      continue;
    }
    const task = trimmed.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
    if (task) {
      if (listType !== 'task') {
        closeLists();
        out.push('<ul class="task-list">');
        listType = 'task';
      }
      const checked = task[1].toLowerCase() === 'x';
      out.push(
        `<li class="task-item${checked ? ' done' : ''}"><span class="task-box" aria-hidden="true">${checked ? '✓' : ''}</span><span>${inline(task[2])}</span></li>`
      );
      continue;
    }
    const ul = trimmed.match(/^[-*]\s+(.+)$/);
    if (ul) {
      if (listType !== 'ul') {
        closeLists();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    const ol = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ol) {
      if (listType !== 'ol') {
        closeLists();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }
    closeLists();
    out.push(`<p>${inline(trimmed)}</p>`);
  }
  closeLists();
  return out.join('\n');
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function effectiveWikiCanEdit() {
  return wikiCanEdit && !clientPreview;
}

function applyAdminChrome() {
  const isAdmin = Boolean(me && me.role === 'admin');
  const showAdminControls = isAdmin && !clientPreview;

  const navAdmin = $('#nav-portal-admin-link');
  if (navAdmin) navAdmin.classList.toggle('hidden', !showAdminControls);
  $('#enter-client-preview-btn').classList.toggle('hidden', !showAdminControls);

  const previewBar = $('#client-preview-bar');
  if (isAdmin && clientPreview) {
    previewBar.classList.remove('hidden');
    if (currentProject) {
      $('#client-preview-text').textContent = `Client Preview Mode — viewing ${currentProject.name} as a client sees it.`;
    }
  } else {
    previewBar.classList.add('hidden');
  }

  const switcher = $('#project-switcher');
  if (projects.length > 1 && !clientPreview) {
    switcher.classList.remove('hidden');
  } else if (isAdmin && !clientPreview && projects.length >= 1) {
    switcher.classList.remove('hidden');
  } else {
    switcher.classList.add('hidden');
  }

  // Update wiki edit buttons when toggling preview mode
  const canEditNow = effectiveWikiCanEdit();
  $('#pwiki-new-btn').classList.toggle('hidden', !canEditNow);
  $('#pwiki-empty-new-btn').classList.toggle('hidden', !canEditNow);
  $('#pwiki-edit-btn').classList.toggle('hidden', !canEditNow);
  $('#pwiki-delete-btn').classList.toggle('hidden', !canEditNow);
  if (!canEditNow && wikiEditorMode) {
    wikiEditorMode = null;
    if (currentWikiPage) showWikiView('read');
    else showWikiView('empty');
  }
}
function setActiveTab(tabName) {
  document.querySelectorAll('.portal-tab').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.portal-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `tab-${tabName}`);
  });
}

document.querySelectorAll('.portal-tab').forEach((btn) => {
  btn.addEventListener('click', () => setActiveTab(btn.dataset.tab));
});

// ───────────────────────── Analytics ─────────────────────────

function renderMetricRows(selector, rows, emptyLabel = 'No data in this window yet') {
  const tbody = $(selector + ' tbody');
  if (!rows || rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="2" class="muted">${esc(emptyLabel)}</td></tr>`;
    return;
  }
  tbody.innerHTML = rows
    .map(
      (r) => `<tr>
        <td style="word-break:break-word;">${esc(r.x || '(direct / none)')}</td>
        <td style="text-align:right;font-family:'JetBrains Mono',monospace;">${Number(r.y || 0).toLocaleString()}</td>
      </tr>`
    )
    .join('');
}

async function loadAnalytics() {
  if (!currentProject) return;
  const range = $('#an-range').value || '7d';
  const errBox = $('#an-error');
  errBox.classList.add('hidden');
  errBox.textContent = '';

  const chart = $('#an-chart');
  chart.innerHTML = '<div class="muted">Loading analytics…</div>';

  try {
    const d = await api(
      `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/analytics?range=${encodeURIComponent(range)}`
    );

    $('#kpi-active').textContent = Number(d.active || 0).toLocaleString();
    $('#kpi-pageviews').textContent = Number(d.stats?.pageviews || 0).toLocaleString();
    $('#kpi-visitors').textContent = Number(d.stats?.visitors || 0).toLocaleString();
    $('#kpi-visits').textContent = Number(d.stats?.visits || 0).toLocaleString();
    $('#kpi-bounce').textContent = `${Number(d.stats?.bounceRate || 0)}%`;
    $('#kpi-duration').textContent = fmtDuration(d.stats?.avgVisitSec);

    $('#an-updated').textContent = `Live data for ${d.project?.domain || currentProject.domain} · Updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    $('#an-chart-subtitle').textContent = d.unit === 'hour' ? 'Hourly breakdown (UTC)' : 'Daily breakdown (UTC)';

    const series = Array.isArray(d.pageviews) ? d.pageviews : [];
    if (!series.length) {
      chart.innerHTML = '<div class="muted">No pageviews recorded in this window yet.</div>';
    } else {
      const maxY = Math.max(1, ...series.map((pt) => Number(pt.y) || 0));
      chart.innerHTML = series
        .map((pt) => {
          const val = Number(pt.y) || 0;
          const pct = val === 0 ? 3 : Math.max(6, Math.round((val / maxY) * 100));
          const lbl = d.unit === 'hour' ? String(pt.x || '').slice(11, 16) : String(pt.x || '').slice(5, 10);
          return `<div class="an-bar-col" title="${esc(pt.x)}: ${val.toLocaleString()} pageviews">
            <div class="an-bar-val">${val > 0 ? val.toLocaleString() : ''}</div>
            <div class="an-bar-track">
              <div class="an-bar-fill" style="height:${pct}%"></div>
            </div>
            <div class="an-bar-lbl">${esc(lbl)}</div>
          </div>`;
        })
        .join('');
    }

    renderMetricRows('#an-pages', d.pages);
    renderMetricRows('#an-referrers', d.referrers);
    renderMetricRows('#an-countries', d.countries);
    const tech = [
      ...(d.browsers || []).map((b) => ({ x: `Browser: ${b.x}`, y: b.y })),
      ...(d.devices || []).map((dv) => ({ x: `Device: ${dv.x}`, y: dv.y })),
    ];
    renderMetricRows('#an-tech', tech);
  } catch (err) {
    errBox.textContent = err.message || 'Unable to load analytics right now.';
    errBox.classList.remove('hidden');
    chart.innerHTML = '<div class="muted">Analytics unavailable.</div>';
    $('#kpi-active').textContent = '—';
    $('#kpi-pageviews').textContent = '—';
    $('#kpi-visitors').textContent = '—';
    $('#kpi-visits').textContent = '—';
    $('#kpi-bounce').textContent = '—';
    $('#kpi-duration').textContent = '—';
    renderMetricRows('#an-pages', [], 'Unavailable');
    renderMetricRows('#an-referrers', [], 'Unavailable');
    renderMetricRows('#an-countries', [], 'Unavailable');
    renderMetricRows('#an-tech', [], 'Unavailable');
  }
}

// ───────────────────────── Project Wiki ─────────────────────────

function showWikiError(msg) {
  const el = $('#pwiki-error');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = msg;
  el.classList.remove('hidden');
}

function renderWikiSidebar() {
  const listEl = $('#pwiki-sidebar-list');
  if (!wikiPages.length) {
    listEl.innerHTML = '<div class="muted" style="font-size:0.86rem;">No pages yet.</div>';
    return;
  }
  const byCat = new Map();
  for (const p of wikiPages) {
    const cat = p.category || 'General';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat).push(p);
  }
  let html = '';
  for (const [cat, pages] of byCat.entries()) {
    html += `<div class="wiki-sidebar-section">
      <div class="wiki-sidebar-cat">${esc(cat)}</div>
      ${pages
        .map(
          (p) =>
            `<a href="#" class="wiki-nav-link${currentWikiPage && currentWikiPage.slug === p.slug ? ' active' : ''}" data-pwiki-slug="${esc(p.slug)}"><span>${esc(p.title)}</span></a>`
        )
        .join('')}
    </div>`;
  }
  listEl.innerHTML = html;
}

function showWikiView(mode) {
  $('#pwiki-read-view').classList.toggle('hidden', mode !== 'read');
  $('#pwiki-empty-view').classList.toggle('hidden', mode !== 'empty');
  $('#pwiki-edit-view').classList.toggle('hidden', mode !== 'edit');
}

async function openWikiPage(pageSlug) {
  if (!currentProject) return;
  showWikiError('');
  wikiEditorMode = null;
  try {
    const page = await api(
      `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/wiki/${encodeURIComponent(pageSlug)}`
    );
    currentWikiPage = page;
    renderWikiSidebar();
    $('#pwiki-meta').textContent = `${page.category || 'General'} · Updated ${page.updated_at || ''} by ${page.updated_by || 'system'}`;
    $('#pwiki-body').innerHTML = renderMarkdown(page.content);
    $('#pwiki-edit-btn').classList.toggle('hidden', !effectiveWikiCanEdit());
    $('#pwiki-delete-btn').classList.toggle('hidden', !effectiveWikiCanEdit());
    showWikiView('read');
  } catch (err) {
    showWikiError(err.message);
  }
}

function openWikiEditor(mode) {
  wikiEditorMode = mode;
  wikiPreviewing = false;
  $('#pwiki-ed-content-wrap').classList.remove('hidden');
  $('#pwiki-ed-preview').classList.add('hidden');
  $('#pwiki-preview-btn').textContent = 'Preview';

  if (mode === 'create') {
    $('#pwiki-editor-heading').textContent = 'New Wiki Page';
    $('#pwiki-ed-title').value = '';
    $('#pwiki-ed-category').value = 'General';
    $('#pwiki-ed-order').value = '100';
    $('#pwiki-ed-content').value = '';
  } else if (currentWikiPage) {
    $('#pwiki-editor-heading').textContent = `Edit: ${currentWikiPage.title}`;
    $('#pwiki-ed-title').value = currentWikiPage.title || '';
    $('#pwiki-ed-category').value = currentWikiPage.category || 'General';
    $('#pwiki-ed-order').value = String(currentWikiPage.sort_order ?? 100);
    $('#pwiki-ed-content').value = currentWikiPage.content || '';
  }
  showWikiView('edit');
  $('#pwiki-ed-title').focus();
}

async function loadProjectWiki(preferSlug = '') {
  if (!currentProject) return;
  showWikiError('');
  wikiEditorMode = null;
  currentWikiPage = null;

  try {
    const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/wiki`);
    wikiPages = res.pages || [];
    wikiCanEdit = Boolean(res.can_edit);

    $('#pwiki-new-btn').classList.toggle('hidden', !effectiveWikiCanEdit());
    $('#pwiki-empty-new-btn').classList.toggle('hidden', !effectiveWikiCanEdit());

    renderWikiSidebar();
    if (!wikiPages.length) {
      showWikiView('empty');
      return;
    }
    const target = (preferSlug && wikiPages.find((p) => p.slug === preferSlug)) || wikiPages[0];
    await openWikiPage(target.slug);
  } catch (err) {
    showWikiError(err.message);
  }
}

$('#pwiki-sidebar-list').addEventListener('click', (e) => {
  const link = e.target.closest('[data-pwiki-slug]');
  if (!link) return;
  e.preventDefault();
  openWikiPage(link.dataset.pwikiSlug);
});

$('#pwiki-new-btn').addEventListener('click', () => openWikiEditor('create'));
$('#pwiki-empty-new-btn').addEventListener('click', () => openWikiEditor('create'));
$('#pwiki-edit-btn').addEventListener('click', () => openWikiEditor('edit'));

$('#pwiki-cancel-btn').addEventListener('click', () => {
  wikiEditorMode = null;
  if (currentWikiPage) showWikiView('read');
  else showWikiView('empty');
});

$('#pwiki-preview-btn').addEventListener('click', () => {
  wikiPreviewing = !wikiPreviewing;
  $('#pwiki-ed-content-wrap').classList.toggle('hidden', wikiPreviewing);
  $('#pwiki-ed-preview').classList.toggle('hidden', !wikiPreviewing);
  $('#pwiki-preview-btn').textContent = wikiPreviewing ? 'Edit Markdown' : 'Preview';
  if (wikiPreviewing) {
    $('#pwiki-ed-preview').innerHTML = renderMarkdown($('#pwiki-ed-content').value);
  }
});

$('#pwiki-save-btn').addEventListener('click', async () => {
  if (!currentProject || !wikiEditorMode) return;
  showWikiError('');
  const payload = {
    title: $('#pwiki-ed-title').value.trim(),
    category: $('#pwiki-ed-category').value.trim() || 'General',
    sort_order: Number($('#pwiki-ed-order').value) || 100,
    content: $('#pwiki-ed-content').value,
  };
  if (!payload.title) {
    showWikiError('Page title is required.');
    return;
  }
  try {
    let saved;
    if (wikiEditorMode === 'create') {
      saved = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/wiki`, {
        method: 'POST',
        body: payload,
      });
    } else {
      saved = await api(
        `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/wiki/${encodeURIComponent(currentWikiPage.slug)}`,
        { method: 'PUT', body: payload }
      );
    }
    await loadProjectWiki(saved.slug);
  } catch (err) {
    showWikiError(err.message);
  }
});

$('#pwiki-delete-btn').addEventListener('click', async () => {
  if (!currentProject || !currentWikiPage) return;
  if (!confirm(`Delete wiki page "${currentWikiPage.title}"?`)) return;
  showWikiError('');
  try {
    await api(
      `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/wiki/${encodeURIComponent(currentWikiPage.slug)}`,
      { method: 'DELETE' }
    );
    await loadProjectWiki();
  } catch (err) {
    showWikiError(err.message);
  }
});

// ───────────────────────── Project Selection ─────────────────────────

function selectProject(slug) {
  const proj = projects.find((p) => p.slug === slug) || projects[0];
  if (!proj) return;
  currentProject = proj;

  const targetPath = `/portal/${encodeURIComponent(proj.slug)}${clientPreview ? '?preview=client' : ''}`;
  if (location.pathname + location.search !== targetPath) {
    history.replaceState(null, '', targetPath);
  }

  $('#project-switcher').value = proj.slug;
  $('#proj-title').textContent = proj.name;
  $('#proj-plan-badge').textContent = proj.plan_label || 'Client Project';
  $('#proj-subtitle').textContent = proj.domain
    ? `${proj.domain} · ${clientPreview ? 'Client Preview' : `Signed in as ${me.display_name || me.username}`}`
    : clientPreview
      ? 'Client Preview'
      : `Signed in as ${me.display_name || me.username}`;

  const siteLink = $('#proj-site-link');
  if (proj.domain) {
    siteLink.href = `https://${proj.domain}`;
    siteLink.classList.remove('hidden');
  } else {
    siteLink.classList.add('hidden');
  }

  $('#billing-plan-name').textContent = proj.plan_label || 'Managed Website & Support';
  $('#billing-stub-msg').classList.add('hidden');

  applyAdminChrome();
  loadAnalytics();
  loadProjectWiki();
  loadBillingSummary();
  loadProjectContracts();
  loadWorkRequests();
  loadAiUsage();
}

function prettyTaskStatus(status) {
  const map = {
    in_review: { label: 'Ready for Review', cls: 'badge-pending' },
    in_progress: { label: 'In Progress', cls: 'badge-admin' },
    todo: { label: 'Scheduled', cls: '' },
    backlog: { label: 'Submitted / Under Review', cls: '' },
    done: { label: 'Completed', cls: 'badge-live' },
  };
  return map[status] || { label: String(status || 'Open'), cls: '' };
}

async function loadWorkRequests() {
  const listEl = $('#tickets-list');
  if (!listEl || !currentProject) return;
  const isAdminLive = me && me.role === 'admin' && !clientPreview;
  const previewQs = clientPreview ? '?preview=client' : '';
  const openKeys = new Set(
    Array.from(listEl.querySelectorAll('details.ticket-row[open]')).map((el) => el.dataset.ticketKey)
  );
  try {
    const data = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/tickets${previewQs}`);
    const tickets = Array.isArray(data.tickets) ? data.tickets : [];
    if (!tickets.length) {
      listEl.innerHTML = '<p class="muted" style="margin:0;">No active tasks or work requests yet. Use the form below to submit a request anytime.</p>';
      return;
    }

    listEl.innerHTML = `<div class="ticket-list">${tickets
      .map((t) => {
        const st = prettyTaskStatus(t.status);
        const updated = t.updated_at ? new Date(t.updated_at + 'Z').toLocaleDateString('en-US') : '';
        const contractCount = Array.isArray(t.contracts) ? t.contracts.length : 0;
        const noteCount = Array.isArray(t.notes) ? t.notes.length : 0;
        const metaParts = [];
        if (contractCount) metaParts.push(`${contractCount} contract${contractCount === 1 ? '' : 's'}`);
        if (noteCount) metaParts.push(`${noteCount} update${noteCount === 1 ? '' : 's'}`);
        if (updated) metaParts.push(`Updated ${updated}`);

        const descHtml = t.description
          ? `<div class="wiki-body ticket-detail-body">${
              window.marked && window.DOMPurify
                ? window.DOMPurify.sanitize(window.marked.parse(t.description))
                : `<p style="white-space:pre-wrap;margin:0;">${esc(t.description)}</p>`
            }</div>`
          : '<p class="muted" style="margin:0;font-size:0.88rem;">No additional details provided.</p>';

        const contractsHtml = contractCount
          ? `<div class="ticket-detail-contracts">${t.contracts
              .map((c) => {
                const cLabel =
                  c.status === 'completed'
                    ? `Signed Contract: ${c.doc_key}`
                    : c.status === 'pending'
                      ? `Contract Awaiting Signature: ${c.doc_key}`
                      : `Contract Draft: ${c.doc_key}`;
                const studioUrl = `/contracts/${encodeURIComponent(c.doc_key)}`;
                const pdfUrl = `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/contracts/${c.id}/pdf`;
                const visBtn = isAdminLive
                  ? `<button type="button" class="btn btn-sm" data-toggle-contract-vis="${c.id}" data-next-vis="${c.client_visible ? '0' : '1'}">${
                      c.client_visible ? 'Visible to Client (Click to Hide)' : 'Hidden from Client (Click to Show)'
                    }</button>
                    <a href="/portal/admin/documents/${encodeURIComponent(c.doc_key)}" class="btn btn-sm">Signers &amp; Send →</a>`
                  : '';
                const hiddenPill = isAdminLive && !c.client_visible ? '<span class="badge">Hidden</span>' : '';
                return `<div class="billing-contract-row">
                  <div class="billing-contract-info">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                      <span class="badge ${c.status === 'completed' ? 'badge-active' : 'badge-pending'}">${esc(cLabel)}</span>
                      ${hiddenPill}
                      <span style="font-size:0.88rem;font-weight:600;">${esc(c.title)}</span>
                    </div>
                  </div>
                  <div class="billing-contract-actions" style="flex-wrap:wrap;">
                    <a href="${esc(studioUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Open Contract ↗</a>
                    <a href="${esc(pdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>
                    ${visBtn}
                  </div>
                </div>`;
              })
              .join('')}</div>`
          : '';

        const notesHtml = noteCount
          ? `<div class="ticket-detail-notes">
              <div class="kpi-label" style="margin-bottom:6px;">Updates</div>
              ${t.notes
                .map(
                  (n) =>
                    `<div style="font-size:0.86rem;margin-bottom:6px;"><strong>${esc(n.author)}</strong> <span class="muted">(${esc(
                      n.created_at ? new Date(n.created_at + 'Z').toLocaleDateString('en-US') : ''
                    )}):</span> ${esc(n.body)}</div>`
                )
                .join('')}
            </div>`
          : '';

        const isOpen = openKeys.has(t.task_key);
        return `<details class="ticket-row" data-ticket-key="${esc(t.task_key)}"${isOpen ? ' open' : ''}>
          <summary class="ticket-row-summary">
            <div class="ticket-row-left">
              <svg class="ticket-row-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
              <div class="ticket-row-titles">
                <div class="ticket-row-title-line">
                  <span class="ticket-row-key">${esc(t.task_key.toUpperCase())}</span>
                  <strong class="ticket-row-title">${esc(t.title)}</strong>
                </div>
                ${metaParts.length ? `<div class="ticket-row-sub muted">${esc(metaParts.join(' · '))}</div>` : ''}
              </div>
            </div>
            <div class="ticket-row-right">
              <span class="badge ${st.cls}">${esc(st.label)}</span>
            </div>
          </summary>
          <div class="ticket-row-body">
            ${contractsHtml}
            ${descHtml}
            ${notesHtml}
          </div>
        </details>`;
      })
      .join('')}</div>`;
  } catch (err) {
    listEl.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
  }
}

function fmtCentsUsd(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

async function loadBillingSummary() {
  if (!currentProject) return;
  const tbody = $('#billing-invoices-table tbody');
  const pmEl = $('#billing-pm-value');
  const sumEl = $('#billing-invoices-summary');
  const manageLink = $('#admin-manage-billing-link');

  try {
    const data = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/billing/summary`);
    const activeSub = (data.subscriptions || []).find((s) => s.status === 'active' || s.status === 'trialing');
    if (activeSub) {
      $('#billing-plan-name').textContent = `${activeSub.plan_name} (${fmtCentsUsd(activeSub.amount_cents)}/${activeSub.interval || 'mo'})`;
    }
    if (pmEl) pmEl.textContent = data.payment_method || 'Not on file';

    const invs = Array.isArray(data.invoices) ? data.invoices : [];
    if (sumEl) {
      sumEl.textContent =
        data.open_invoice_count > 0
          ? `${fmtCentsUsd(data.open_balance_cents)} (${data.open_invoice_count} open)`
          : '$0.00';
      sumEl.classList.toggle('is-due', data.open_invoice_count > 0);
    }

    const isAdminLive = me && me.role === 'admin' && !clientPreview;
    if (manageLink) {
      manageLink.href = `/portal/admin/billing?project=${encodeURIComponent(currentProject.slug)}`;
      manageLink.classList.toggle('hidden', !isAdminLive);
    }

    if (!tbody) return;
    if (!invs.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No invoices yet.</td></tr>';
      return;
    }

    tbody.innerHTML = invs
      .map((inv) => {
        const dt = inv.created ? new Date(inv.created).toLocaleDateString('en-US') : '—';
        const st = String(inv.status || 'draft');
        const stClass = st === 'paid' ? 'badge-active' : st === 'open' ? 'badge-pending' : '';
        const amt = fmtCentsUsd(st === 'paid' ? inv.amount_paid : inv.total || inv.amount_due);
        const payBtn =
          st === 'open' && inv.hosted_invoice_url
            ? `<a href="${esc(inv.hosted_invoice_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Pay ↗</a>`
            : '';
        const pdfUrl = inv.id
          ? `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/billing/invoices/${encodeURIComponent(inv.id)}/pdf`
          : inv.invoice_pdf;
        const pdfBtn = inv.invoice_pdf
          ? `<a href="${esc(pdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>`
          : '';
        return `<tr>
          <td class="mono">${esc(inv.number)}</td>
          <td>${esc(inv.description)}</td>
          <td class="muted">${esc(dt)}</td>
          <td><span class="badge ${stClass}">${esc(st.toUpperCase())}</span></td>
          <td class="mono"><strong>${esc(amt)}</strong></td>
          <td style="text-align:right;white-space:nowrap;display:flex;gap:6px;justify-content:flex-end;">${payBtn}${pdfBtn}</td>
        </tr>`;
      })
      .join('');
  } catch (err) {
    if (pmEl) pmEl.textContent = 'Unavailable';
    if (sumEl) sumEl.textContent = '—';
    if (tbody) tbody.innerHTML = `<tr><td colspan="6" class="muted">${esc(err.message)}</td></tr>`;
  }
}

async function loadProjectContracts() {
  const listEl = $('#billing-contracts-list');
  const countEl = $('#billing-contracts-count');
  if (!listEl || !currentProject) return;
  try {
    const data = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/contracts`);
    const contracts = Array.isArray(data.contracts) ? data.contracts : [];
    if (countEl) {
      countEl.textContent = String(contracts.length);
      countEl.classList.toggle('hidden', contracts.length === 0);
    }
    if (!contracts.length) {
      listEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.9rem;">No contracts for this project yet.</p>';
      return;
    }

    listEl.innerHTML = contracts
      .map((c) => {
        const isSigned = c.status === 'completed';
        const isPending = c.status === 'pending';
        const statusLabel = isSigned ? 'Signed' : isPending ? 'Awaiting Signature' : 'Draft';
        const badgeCls = isSigned ? 'badge-active' : isPending ? 'badge-pending' : 'badge-customer';
        const rawDate = c.completed_at || c.sent_at || c.updated_at || c.created_at;
        const dateLabel = rawDate
          ? `${isSigned ? 'Signed' : isPending ? 'Sent' : 'Updated'} ${new Date(String(rawDate).replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
          : '';
        const openUrl = `/contracts/${encodeURIComponent(c.doc_key)}`;
        const pdfUrl = `/api/portal/projects/${encodeURIComponent(currentProject.slug)}/contracts/${c.id}/pdf`;
        const primaryLabel = isPending ? 'Review & Sign ↗' : 'View ↗';

        return `<div class="billing-contract-row">
          <div class="billing-contract-info">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:0.94rem;">${esc(c.title)}</strong>
              <span class="badge ${badgeCls}">${esc(statusLabel)}</span>
            </div>
            <div class="muted" style="font-size:0.8rem;margin-top:2px;">
              <span class="mono">${esc(c.doc_key)}</span>${dateLabel ? ` · ${esc(dateLabel)}` : ''}
            </div>
          </div>
          <div class="billing-contract-actions">
            <a href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm ${isPending ? 'btn-primary' : ''}">${primaryLabel}</a>
            <a href="${esc(pdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>
          </div>
        </div>`;
      })
      .join('');
  } catch (err) {
    if (countEl) countEl.classList.add('hidden');
    listEl.innerHTML = `<p class="muted" style="margin:0;font-size:0.9rem;">${esc(err.message)}</p>`;
  }
}

async function loadAiUsage() {
  const card = $('#ai-credits-card');
  if (!card || !currentProject) return;
  try {
    const data = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/ai-usage`);
    if (!data || !data.configured || !data.account) {
      card.classList.add('hidden');
      return;
    }
    const a = data.account;
    const fmt = (n) => Number(n || 0).toLocaleString('en-US');
    const allowance = Number(a.monthly_credit_allowance || 0);
    const remaining = Number(a.monthly_credits_remaining || 0);
    const pctRemaining = allowance > 0 ? Math.max(0, Math.min(100, Math.round((remaining / allowance) * 100))) : 0;

    $('#ai-tier-badge').textContent = `${String(a.tier || 'pro').toUpperCase()} PLAN`;
    $('#ai-monthly-remaining').textContent = `${fmt(remaining)}`;
    $('#ai-monthly-meta').textContent = `of ${fmt(allowance)} monthly credits remaining`;

    const fill = $('#ai-progress-fill');
    if (fill) fill.style.width = `${pctRemaining}%`;

    const topupEl = $('#ai-topup-inline');
    if (topupEl) {
      const topup = Number(a.topup_credits_balance || 0);
      topupEl.textContent = `+ ${fmt(topup)} top-up credits`;
      topupEl.classList.toggle('hidden', topup <= 0);
    }

    const statusPill = $('#ai-status-pill');
    if (statusPill) {
      const isPaused = a.billing_status && a.billing_status !== 'active';
      statusPill.textContent = String(a.billing_status || '').replace(/_/g, ' ');
      statusPill.classList.toggle('hidden', !isPaused);
    }

    const tierSel = $('#ai-plan-tier-select');
    const limInp = $('#ai-plan-limit-input');
    const stSel = $('#ai-plan-status-select');
    if (tierSel && ['starter', 'pro', 'business', 'scale'].includes(String(a.tier || '').toLowerCase())) {
      tierSel.value = String(a.tier).toLowerCase();
    }
    if (limInp) limInp.value = String(a.monthly_credit_allowance || 4900);
    if (stSel) stSel.value = a.billing_status === 'paused' ? 'paused' : 'active';

    const botsWrap = $('#ai-bots-breakdown');
    if (Array.isArray(data.bots) && data.bots.length) {
      botsWrap.innerHTML = data.bots
        .map(
          (b) =>
            `<div class="ai-bot-row">
              <span style="font-weight:500;">${esc(b.name)}</span>
              <span class="muted" style="font-size:0.84rem;">${fmt(b.month_credits)} cr · ${fmt(b.month_messages)} msgs</span>
            </div>`
        )
        .join('');
    } else {
      botsWrap.innerHTML = '';
    }
    card.classList.remove('hidden');
  } catch {
    card.classList.add('hidden');
  }
}

$('#project-switcher').addEventListener('change', (e) => {
  selectProject(e.target.value);
});

$('#enter-client-preview-btn').addEventListener('click', () => {
  if (!me || me.role !== 'admin') return;
  clientPreview = true;
  if (currentProject) {
    history.replaceState(null, '', `/portal/${encodeURIComponent(currentProject.slug)}?preview=client`);
    $('#proj-subtitle').textContent = currentProject.domain ? `${currentProject.domain} · Client Preview` : 'Client Preview';
  }
  applyAdminChrome();
  loadBillingSummary();
  loadWorkRequests();
});

$('#exit-client-preview-btn').addEventListener('click', () => {
  clientPreview = false;
  if (currentProject) {
    history.replaceState(null, '', `/portal/${encodeURIComponent(currentProject.slug)}`);
    $('#proj-subtitle').textContent = currentProject.domain
      ? `${currentProject.domain} · Signed in as ${me.display_name || me.username}`
      : `Signed in as ${me.display_name || me.username}`;
  }
  applyAdminChrome();
  loadBillingSummary();
  loadWorkRequests();
});

$('#an-range').addEventListener('change', loadAnalytics);
$('#an-refresh').addEventListener('click', loadAnalytics);

$('#stub-stripe-btn').addEventListener('click', async () => {
  if (!currentProject) return;
  const box = $('#billing-stub-msg');
  const btn = $('#stub-stripe-btn');
  btn.disabled = true;
  try {
    const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/billing/portal-session`, {
      method: 'POST',
    });
    if (res.url) {
      window.location.href = res.url;
      return;
    }
    box.textContent = res.message || 'Stripe Billing Portal is not configured yet.';
    box.className = 'banner banner-info';
  } catch (err) {
    box.textContent = err.message;
    box.className = 'banner banner-err';
  } finally {
    btn.disabled = false;
  }
});

const aiAdjustBtn = $('#ai-adjust-toggle-btn');
if (aiAdjustBtn) {
  aiAdjustBtn.addEventListener('click', () => {
    const drawer = $('#ai-plan-drawer');
    if (!drawer) return;
    const isHidden = drawer.classList.toggle('hidden');
    aiAdjustBtn.setAttribute('aria-expanded', isHidden ? 'false' : 'true');
    aiAdjustBtn.textContent = isHidden ? 'Adjust Plan' : 'Hide Settings';
  });
}

const aiTierSel = $('#ai-plan-tier-select');
if (aiTierSel) {
  const TIER_CAPS = { starter: 4900, pro: 10000, business: 20000, scale: 35000 };
  aiTierSel.addEventListener('change', () => {
    const limInp = $('#ai-plan-limit-input');
    if (limInp && TIER_CAPS[aiTierSel.value]) limInp.value = String(TIER_CAPS[aiTierSel.value]);
  });
}

const aiPlanForm = $('#ai-plan-form');
if (aiPlanForm) {
  aiPlanForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentProject) return;
    const msgEl = $('#ai-plan-msg');
    const btn = $('#ai-plan-save-btn');
    btn.disabled = true;
    try {
      const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/ai-plan`, {
        method: 'PATCH',
        body: {
          tier: $('#ai-plan-tier-select').value,
          monthly_credit_allowance: Number($('#ai-plan-limit-input').value),
          billing_status: $('#ai-plan-status-select').value,
        },
      });
      msgEl.textContent = `Saved! AI plan set to ${String(res.tier).toUpperCase()} (${Number(res.monthly_credit_allowance).toLocaleString('en-US')} credits/mo · ${res.billing_status}).`;
      msgEl.className = 'banner banner-ok';
      await loadAiUsage();
    } catch (err) {
      msgEl.textContent = err.message;
      msgEl.className = 'banner banner-err';
    } finally {
      btn.disabled = false;
    }
  });
}

const ticketsRefreshBtn = $('#tickets-refresh-btn');
if (ticketsRefreshBtn) ticketsRefreshBtn.addEventListener('click', loadWorkRequests);

const ticketsListEl = $('#tickets-list');
if (ticketsListEl) {
  ticketsListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-toggle-contract-vis]');
    if (!btn || !currentProject) return;
    const docId = btn.dataset.toggleContractVis;
    const nextVis = btn.dataset.nextVis === '1';
    btn.disabled = true;
    try {
      await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/contracts/${encodeURIComponent(docId)}/visibility`, {
        method: 'PATCH',
        body: { client_visible: nextVis },
      });
      await loadWorkRequests();
    } catch (err) {
      btn.disabled = false;
      const box = $('#ticket-stub-msg');
      if (box) {
        box.textContent = err.message;
        box.className = 'banner banner-err';
      }
    }
  });
}

const stubTicketForm = $('#stub-ticket-form');
if (stubTicketForm) {
  stubTicketForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!currentProject) return;
    const box = $('#ticket-stub-msg');
    try {
      const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/tickets`, {
        method: 'POST',
        body: {
          title: $('#tk-title').value.trim(),
          priority: $('#tk-priority').value,
          description: $('#tk-desc').value.trim(),
        },
      });
      box.textContent = res.message || 'Work request submitted.';
      box.className = 'banner banner-ok';
      stubTicketForm.reset();
      await loadWorkRequests();
    } catch (err) {
      box.textContent = err.message;
      box.className = 'banner banner-err';
    }
  });
}

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

async function loadCustomerUnsignedBanner() {
  if (document.getElementById('unsigned-contracts-banner')) return;
  try {
    const items = await api('/api/portal/pending-signatures');
    if (!Array.isArray(items) || !items.length) return;
    const first = items[0];
    const banner = document.createElement('div');
    banner.id = 'unsigned-contracts-banner';
    banner.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 20px;background:rgba(217,119,6,0.14);border-bottom:1px solid rgba(217,119,6,0.35);font-size:0.9rem;';
    const label =
      items.length === 1
        ? `✍ You have an unsigned contract ready for your signature: <strong>${esc(first.title)}</strong>`
        : `✍ You have <strong>${items.length} unsigned contracts</strong> ready for your signature (next: <strong>${esc(first.title)}</strong>)`;
    banner.innerHTML = `
      <div>${label}</div>
      <button type="button" class="btn btn-sm btn-primary" id="cust-banner-sign-btn">Review &amp; Sign →</button>`;
    banner.querySelector('#cust-banner-sign-btn').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'Opening…';
      try {
        const res = await api(`/api/portal/pending-signatures/${first.document_id}/open`, { method: 'POST' });
        if (res && res.signing_path) location.href = res.signing_path;
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
        btn.textContent = 'Review & Sign →';
      }
    });
    const header = document.querySelector('header');
    if (header && header.parentNode) {
      header.parentNode.insertBefore(banner, header.nextSibling);
    } else {
      document.body.insertBefore(banner, document.body.firstChild);
    }
  } catch {
    // ignore
  }
}

(async function init() {
  try {
    const res = await api('/api/auth/me');
    me = res.user;
    myAccess = res.access || { spaces: [], pages: [], projects: [] };
    projects = myAccess.projects || [];
    void loadCustomerUnsignedBanner();

    if (me.role !== 'admin') {
      clientPreview = false;
    }

    if (!projects.length) {
      applyAdminChrome();
      $('#no-projects-card').classList.remove('hidden');
      return;
    }

    $('#portal-workspace').classList.remove('hidden');

    const switcher = $('#project-switcher');
    if (projects.length > 1 || me.role === 'admin') {
      switcher.innerHTML = projects
        .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)}${p.domain ? ` (${esc(p.domain)})` : ''}</option>`)
        .join('');
    }

    const match = location.pathname.match(/^\/portal\/([^/]+)/);
    const urlSlug = match ? decodeURIComponent(match[1]) : '';
    selectProject(urlSlug || projects[0].slug);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
})();

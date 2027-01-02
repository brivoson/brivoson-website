'use strict';

const $ = (s) => document.querySelector(s);

const BASE_PATH = '/portal/admin/wiki';
const API_BASE = '/api/portal/admin/wiki';

let spaces = [];
let currentSpace = null;
let spacePages = [];
let currentPage = null;
let currentPageFiles = [];
let editorMode = null; // 'edit' | 'create' | null
let previewing = false;
let pendingUploadInsert = false;
let sidebarFilterText = '';

const EXPANDED_STORAGE_KEY = 'brivoson_wiki_expanded_cats_v1';
const CATEGORY_ORDER = [
  'Start Here',
  'General',
  'Onboarding',
  'Operations',
  'Business & Legal',
  'Clients',
  'Infrastructure',
];

function loadExpandedState() {
  try {
    const raw = localStorage.getItem(EXPANDED_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function saveExpandedState(map) {
  try {
    localStorage.setItem(EXPANDED_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

let expandedCats = loadExpandedState(); // null = default (expand active category only)

function formatDateFriendly(isoOrSql) {
  if (!isoOrSql) return '';
  const d = new Date(String(isoOrSql).replace(' ', 'T') + (String(isoOrSql).includes('T') ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return String(isoOrSql);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function slugifyHeading(text) {
  return (
    'sec-' +
    String(text || '')
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  );
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function linkHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'link';
  }
}

function markdownLinkForFile(file) {
  const safeLabel = String(file.label || 'file').replace(/[\[\]]/g, '');
  return `[${safeLabel}](${file.href})`;
}

function insertAtCursor(textarea, text) {
  if (!textarea) return;
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? textarea.value.length;
  const before = textarea.value.slice(0, start);
  const after = textarea.value.slice(end);
  textarea.value = `${before}${text}${after}`;
  const pos = start + text.length;
  textarea.selectionStart = pos;
  textarea.selectionEnd = pos;
  textarea.focus();
}

function setFilesStatus(msg) {
  const el = $('#page-files-status');
  if (!el) return;
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.classList.remove('hidden');
    el.textContent = msg;
  }
}

const VIEWABLE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'md', 'txt', 'log', 'json', 'csv', 'mp4', 'mov', 'webm']);

function viewerHrefForFile(href, label) {
  const cleanHref = String(href || '').trim();
  if (!cleanHref.startsWith('/api/portal/admin/wiki/files/')) return cleanHref;
  const ext = (String(label || '').split('.').pop() || '').toLowerCase();
  if (VIEWABLE_EXTS.has(ext)) {
    return `/view?src=${encodeURIComponent(cleanHref)}&name=${encodeURIComponent(label || 'file')}`;
  }
  return `${cleanHref}?download=1`;
}

function renderFilesList() {
  const countEl = $('#page-files-count');
  if (countEl) countEl.textContent = String(currentPageFiles.length);
  const filesSection = $('#page-files-section');
  if (filesSection) filesSection.classList.toggle('is-empty', currentPageFiles.length === 0);

  const listEl = $('#page-files-list');
  if (listEl) {
    if (!currentPageFiles.length) {
      listEl.innerHTML = '';
    } else {
      listEl.innerHTML = currentPageFiles
        .map((f) => {
          const isUpload = f.kind === 'upload';
          const badge = isUpload
            ? `<span class="badge badge-admin">File</span>`
            : `<span class="badge badge-read">Link</span>`;
          const meta = isUpload
            ? `${esc(formatBytes(f.size_bytes))} · Uploaded ${esc(f.created_at)} by ${esc(f.uploaded_by)}`
            : `${esc(linkHost(f.href))} · Added ${esc(f.created_at)} by ${esc(f.uploaded_by)}`;
          const openHref = isUpload ? viewerHrefForFile(f.href, f.label) : f.href;
          return `
            <div class="wiki-file-row" data-file-id="${f.id}">
              <div class="wiki-file-info">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  ${badge}
                  <a href="${esc(openHref)}" target="_blank" rel="noopener noreferrer" class="wiki-file-name">${esc(f.label)}</a>
                </div>
                <div class="muted" style="font-size:0.78rem;margin-top:2px;">${meta}</div>
              </div>
              <div class="wiki-file-actions">
                <button type="button" class="btn btn-sm btn-danger" data-delete-file="${f.id}">Delete</button>
              </div>
            </div>`;
        })
        .join('');
    }
  }

  const edListEl = $('#ed-files-list');
  if (edListEl) {
    if (editorMode === 'create') {
      $('#ed-files-hint').textContent = 'Save this new page first to attach files or external links.';
      $('#ed-files-actions').classList.add('hidden');
      $('#ed-add-link-form').classList.add('hidden');
      edListEl.innerHTML = '';
    } else {
      $('#ed-files-hint').innerHTML = 'Click <strong>Insert</strong> to drop a Markdown link at your cursor.';
      $('#ed-files-actions').classList.remove('hidden');
      if (!currentPageFiles.length) {
        edListEl.innerHTML = '<p class="muted" style="margin:10px 0 0;font-size:0.84rem;">No files or links yet. Upload one or add a Google Drive / Docs link above.</p>';
      } else {
        edListEl.innerHTML = currentPageFiles
          .map((f) => {
            const isUpload = f.kind === 'upload';
            const badge = isUpload
              ? `<span class="badge badge-admin">File</span>`
              : `<span class="badge badge-read">Link</span>`;
            const detail = isUpload ? formatBytes(f.size_bytes) : linkHost(f.href);
            return `
              <div class="wiki-file-row">
                <div class="wiki-file-info" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                  ${badge}
                  <span class="wiki-file-name">${esc(f.label)}</span>
                  <span class="muted" style="font-size:0.78rem;">${esc(detail)}</span>
                </div>
                <div class="wiki-file-actions">
                  <button type="button" class="btn btn-sm btn-primary" data-insert-file="${f.id}">Insert</button>
                </div>
              </div>`;
          })
          .join('');
      }
    }
  }
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Lightweight XSS-safe GFM Markdown renderer (HTML is escaped first).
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
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_m, label, href) => {
      const isInternalWiki = href.startsWith(`${BASE_PATH}/`);
      const targetHref = href.startsWith('/api/portal/admin/wiki/files/')
        ? `/view?src=${encodeURIComponent(href)}&name=${encodeURIComponent(label)}`
        : href;
      if (isInternalWiki) {
        return stash(`<a href="${targetHref}" data-internal-wiki-link="1">${label}</a>`);
      }
      return stash(`<a href="${targetHref}" target="_blank" rel="noopener noreferrer">${label}</a>`);
    });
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
        for (let c = 0; c < headers.length; c++) {
          html += `<td>${inline(cells[c] || '')}</td>`;
        }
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
      const level = h[1].length;
      const headingHtml = inline(h[2]);
      if (level === 2) {
        const hid = slugifyHeading(h[2]);
        out.push(`<h2 id="${esc(hid)}">${headingHtml}</h2>`);
      } else {
        out.push(`<h${level}>${headingHtml}</h${level}>`);
      }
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

function parseRoute() {
  const rel = location.pathname.replace(new RegExp(`^${BASE_PATH}/?`), '').replace(/\/+$/, '');
  if (!rel) return { spaceSlug: null, pageSlug: null };
  const parts = rel.split('/');
  return {
    spaceSlug: parts[0] ? decodeURIComponent(parts[0]) : null,
    pageSlug: parts[1] ? decodeURIComponent(parts[1]) : null,
  };
}

function setWikiError(msg) {
  const el = $('#wiki-error');
  if (!msg) {
    el.classList.add('hidden');
    el.textContent = '';
  } else {
    el.classList.remove('hidden');
    el.textContent = msg;
  }
}

function populateSpaceSwitcher(selectedSlug) {
  const sel = $('#space-switcher');
  if (!spaces.length) {
    sel.classList.add('hidden');
    return;
  }
  sel.classList.remove('hidden');
  const opts = [`<option value="">All Spaces (Directory)</option>`];
  for (const s of spaces) {
    opts.push(`<option value="${esc(s.slug)}" ${s.slug === selectedSlug ? 'selected' : ''}>${esc(s.name)}</option>`);
  }
  sel.innerHTML = opts.join('');
}

function showDirectory() {
  $('#search-view').classList.add('hidden');
  $('#space-view').classList.add('hidden');
  $('#directory-view').classList.remove('hidden');
  populateSpaceSwitcher('');

  const grid = $('#directory-grid');
  grid.innerHTML = spaces
    .map(
      (s) => `
    <a class="space-card" href="${BASE_PATH}/${encodeURIComponent(s.slug)}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <strong>${esc(s.name)}</strong>
        <span class="badge badge-admin">Internal</span>
      </div>
      <div class="muted" style="font-size:0.85rem;">${esc(s.description || '')}</div>
      <div class="muted" style="font-size:0.8rem;margin-top:auto;">
        <code>${BASE_PATH}/${esc(s.slug)}</code> · ${s.page_count} page${s.page_count === 1 ? '' : 's'}
      </div>
    </a>`
    )
    .join('');
}

function getOrderedCategoryEntries(pagesList) {
  const grouped = new Map();
  for (const p of pagesList) {
    const cat = p.category || 'General';
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(p);
  }
  const entries = Array.from(grouped.entries());
  entries.sort(([a], [b]) => {
    const ia = CATEGORY_ORDER.findIndex((c) => c.toLowerCase() === a.toLowerCase());
    const ib = CATEGORY_ORDER.findIndex((c) => c.toLowerCase() === b.toLowerCase());
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, undefined, { sensitivity: 'base' });
  });
  return entries;
}

function catStorageKey(cat) {
  return `${currentSpace ? currentSpace.slug : 'brivoson'}::${cat}`;
}

function isCategoryExpanded(cat, activeCat, isFiltering) {
  if (isFiltering) return true;
  if (expandedCats === null) {
    return activeCat ? cat === activeCat : false;
  }
  const key = catStorageKey(cat);
  if (key in expandedCats) return Boolean(expandedCats[key]);
  return activeCat ? cat === activeCat : false;
}

function updateExpandAllButton(entries, activeCat, isFiltering) {
  const btn = $('#sidebar-toggle-all');
  if (!btn) return;
  if (!entries.length) {
    btn.classList.add('hidden');
    return;
  }
  btn.classList.remove('hidden');
  const allExpanded = entries.every(([cat]) => isCategoryExpanded(cat, activeCat, isFiltering));
  btn.textContent = allExpanded ? 'Collapse all' : 'Expand all';
  btn.dataset.state = allExpanded ? 'expanded' : 'collapsed';
}

function renderSidebar() {
  $('#sidebar-space-name').textContent = currentSpace.name;
  $('#sidebar-space-desc').textContent = currentSpace.description || `${BASE_PATH}/${currentSpace.slug}`;
  $('#sidebar-admin-footer').classList.toggle('hidden', currentSpace.slug === 'brivoson');

  const container = $('#sidebar-pages');
  if (!spacePages.length) {
    container.innerHTML = '<p class="muted" style="padding:8px;">No pages yet.</p>';
    updateExpandAllButton([], null, false);
    return;
  }

  const q = sidebarFilterText.trim().toLowerCase();
  const isFiltering = q.length > 0;
  const filteredPages = isFiltering
    ? spacePages.filter(
        (p) =>
          (p.title || '').toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q) ||
          (p.slug || '').toLowerCase().includes(q)
      )
    : spacePages;

  if (!filteredPages.length) {
    container.innerHTML = '<p class="muted" style="padding:10px 8px;font-size:0.84rem;">No matching pages.</p>';
    updateExpandAllButton([], null, isFiltering);
    return;
  }

  const activeCat = currentPage ? currentPage.category || 'General' : null;
  const entries = getOrderedCategoryEntries(filteredPages);
  updateExpandAllButton(entries, activeCat, isFiltering);

  let html = '';
  for (const [cat, list] of entries) {
    const expanded = isCategoryExpanded(cat, activeCat, isFiltering);
    const hasActive = Boolean(currentPage && list.some((p) => p.slug === currentPage.slug));
    html += `<div class="wiki-sidebar-section ${expanded ? 'is-open' : 'is-collapsed'}${hasActive ? ' has-active' : ''}">
      <button type="button" class="wiki-cat-toggle" data-toggle-cat="${esc(cat)}" aria-expanded="${expanded ? 'true' : 'false'}">
        <span class="wiki-cat-left">
          <svg class="wiki-cat-chevron" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
          <span class="wiki-cat-label">${esc(cat)}</span>
        </span>
        <span class="wiki-cat-count">${list.length}</span>
      </button>
      <div class="wiki-cat-pages">`;
    for (const p of list) {
      const active = currentPage && currentPage.slug === p.slug;
      html += `<a class="wiki-nav-link ${active ? 'active' : ''}" href="${BASE_PATH}/${encodeURIComponent(currentSpace.slug)}/${encodeURIComponent(p.slug)}" data-nav-page="${esc(p.slug)}">
        <span>${esc(p.title)}</span>
      </a>`;
    }
    html += '</div></div>';
  }
  container.innerHTML = html;
}

function renderToc() {
  const tocEl = $('#page-toc');
  if (!tocEl) return;
  const headings = Array.from(document.querySelectorAll('#page-body h2[id]'));
  if (headings.length < 2) {
    tocEl.classList.add('hidden');
    tocEl.innerHTML = '';
    return;
  }
  const pills = headings
    .map(
      (h) =>
        `<a class="wiki-toc-pill" href="#${esc(h.id)}">${esc(h.textContent.trim())}</a>`
    )
    .join('');
  tocEl.innerHTML = `<span class="wiki-toc-label">Jump to:</span><div class="wiki-toc-list">${pills}</div>`;
  tocEl.classList.remove('hidden');
}

function showReadPage(page) {
  currentPage = page;
  currentPageFiles = Array.isArray(page.files) ? page.files : [];
  editorMode = null;

  // Ensure the active page's category is expanded in the sidebar
  if (expandedCats !== null && currentSpace) {
    const cat = page.category || 'General';
    expandedCats[catStorageKey(cat)] = true;
    saveExpandedState(expandedCats);
  }

  $('#page-edit-view').classList.add('hidden');
  $('#page-empty-view').classList.add('hidden');
  $('#page-read-view').classList.remove('hidden');
  $('#add-link-form').classList.add('hidden');
  setFilesStatus('');

  const catName = page.category || 'General';
  const updatedStr = formatDateFriendly(page.updated_at);
  $('#page-meta').innerHTML = `
    <span class="wiki-meta-cat">${esc(catName)}</span>
    <span class="wiki-meta-sep" aria-hidden="true">·</span>
    <span class="wiki-meta-updated">Updated ${esc(updatedStr)} by <strong>${esc(page.updated_by)}</strong></span>
  `;
  $('#page-body').innerHTML = renderMarkdown(page.content);
  renderToc();
  renderFilesList();
  renderSidebar();
}

function openEditor(mode, page = null) {
  editorMode = mode;
  previewing = false;
  if (mode === 'create') {
    currentPageFiles = [];
  } else if (page && Array.isArray(page.files)) {
    currentPageFiles = page.files;
  }
  $('#page-read-view').classList.add('hidden');
  $('#page-empty-view').classList.add('hidden');
  $('#page-edit-view').classList.remove('hidden');
  $('#ed-content-wrap').classList.remove('hidden');
  $('#ed-preview-wrap').classList.add('hidden');
  $('#ed-add-link-form').classList.add('hidden');
  $('#toggle-preview-btn').textContent = 'Preview';

  $('#editor-heading').textContent = mode === 'create' ? `New Page in ${currentSpace.name}` : `Edit: ${page.title}`;
  $('#ed-title').value = page ? page.title : '';
  $('#ed-category').value = page ? page.category || 'General' : 'General';
  $('#ed-order').value = page ? page.sort_order ?? 100 : 100;
  $('#ed-content').value = page ? page.content || '' : '# New Page\n\n';
  renderFilesList();
  $('#ed-title').focus();
}

async function openPage(spaceSlug, pageSlug, pushUrl = true) {
  setWikiError('');
  try {
    const page = await api(`${API_BASE}/spaces/${encodeURIComponent(spaceSlug)}/pages/${encodeURIComponent(pageSlug)}`);
    if (pushUrl) {
      history.pushState({}, '', `${BASE_PATH}/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(pageSlug)}`);
    }
    showReadPage(page);
  } catch (err) {
    setWikiError(err.message);
  }
}

async function openSpace(spaceSlug, pageSlug = null) {
  setWikiError('');
  $('#directory-view').classList.add('hidden');
  $('#search-view').classList.add('hidden');
  $('#space-view').classList.remove('hidden');
  populateSpaceSwitcher(spaceSlug);

  try {
    const data = await api(`${API_BASE}/spaces/${encodeURIComponent(spaceSlug)}/pages`);
    currentSpace = data.space;
    spacePages = data.pages || [];
    currentPage = null;
    renderSidebar();

    if (!spacePages.length) {
      $('#page-read-view').classList.add('hidden');
      $('#page-edit-view').classList.add('hidden');
      $('#page-empty-view').classList.remove('hidden');
      return;
    }

    const targetSlug = pageSlug || spacePages[0].slug;
    await openPage(spaceSlug, targetSlug, !pageSlug);
  } catch (err) {
    currentSpace = { slug: spaceSlug, name: spaceSlug, description: '' };
    spacePages = [];
    renderSidebar();
    $('#page-read-view').classList.add('hidden');
    $('#page-edit-view').classList.add('hidden');
    $('#page-empty-view').classList.add('hidden');
    setWikiError(err.message);
  }
}

$('#space-switcher').addEventListener('change', (e) => {
  const val = e.target.value;
  if (!val) {
    history.pushState({}, '', BASE_PATH);
    showDirectory();
  } else {
    history.pushState({}, '', `${BASE_PATH}/${encodeURIComponent(val)}`);
    openSpace(val);
  }
});

$('#sidebar-pages').addEventListener('click', (e) => {
  const toggleBtn = e.target.closest('button[data-toggle-cat]');
  if (toggleBtn) {
    const cat = toggleBtn.dataset.toggleCat;
    const activeCat = currentPage ? currentPage.category || 'General' : null;
    if (expandedCats === null) {
      expandedCats = {};
      for (const [c] of getOrderedCategoryEntries(spacePages)) {
        expandedCats[catStorageKey(c)] = c === activeCat;
      }
    }
    const key = catStorageKey(cat);
    expandedCats[key] = !isCategoryExpanded(cat, activeCat, false);
    saveExpandedState(expandedCats);
    renderSidebar();
    return;
  }

  const link = e.target.closest('a[data-nav-page]');
  if (!link) return;
  e.preventDefault();
  openPage(currentSpace.slug, link.dataset.navPage, true);
});

$('#sidebar-filter').addEventListener('input', (e) => {
  sidebarFilterText = e.target.value || '';
  renderSidebar();
});

$('#sidebar-toggle-all').addEventListener('click', () => {
  const btn = $('#sidebar-toggle-all');
  const shouldExpand = btn.dataset.state !== 'expanded';
  if (expandedCats === null) expandedCats = {};
  for (const [cat] of getOrderedCategoryEntries(spacePages)) {
    expandedCats[catStorageKey(cat)] = shouldExpand;
  }
  saveExpandedState(expandedCats);
  renderSidebar();
});

$('#wiki-sidebar-toggle').addEventListener('click', () => {
  const shell = $('#space-view');
  const collapsed = shell.classList.toggle('sidebar-collapsed');
  $('#wiki-sidebar-toggle').setAttribute('aria-expanded', collapsed ? 'false' : 'true');
});

// Intercept internal wiki links inside page content for smooth SPA navigation
$('#page-body').addEventListener('click', (e) => {
  const link = e.target.closest('a[data-internal-wiki-link]');
  if (!link) return;
  const href = link.getAttribute('href') || '';
  const rel = href.replace(new RegExp(`^${BASE_PATH}/?`), '').replace(/\/+$/, '');
  const parts = rel.split('/');
  if (parts[0] && parts[1]) {
    e.preventDefault();
    const targetSpace = decodeURIComponent(parts[0]);
    const targetPage = decodeURIComponent(parts[1]);
    if (currentSpace && targetSpace === currentSpace.slug) {
      openPage(targetSpace, targetPage, true);
    } else {
      openSpace(targetSpace, targetPage);
    }
  }
});

// Quick keyboard shortcut: "/" focuses global wiki search
document.addEventListener('keydown', (e) => {
  if (
    e.key === '/' &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.altKey &&
    !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')
  ) {
    e.preventDefault();
    $('#wiki-search')?.focus();
  }
});

$('#new-page-btn').addEventListener('click', () => openEditor('create'));
$('#empty-new-page-btn').addEventListener('click', () => openEditor('create'));
$('#edit-page-btn').addEventListener('click', () => currentPage && openEditor('edit', currentPage));

$('#cancel-edit-btn').addEventListener('click', () => {
  if (currentPage) showReadPage(currentPage);
  else {
    $('#page-edit-view').classList.add('hidden');
    $('#page-empty-view').classList.remove('hidden');
  }
});

$('#toggle-preview-btn').addEventListener('click', () => {
  previewing = !previewing;
  $('#ed-content-wrap').classList.toggle('hidden', previewing);
  $('#ed-preview-wrap').classList.toggle('hidden', !previewing);
  $('#toggle-preview-btn').textContent = previewing ? 'Back to Markdown' : 'Preview';
  if (previewing) $('#ed-preview-wrap').innerHTML = renderMarkdown($('#ed-content').value);
});

$('#save-page-btn').addEventListener('click', async () => {
  setWikiError('');
  const payload = {
    title: $('#ed-title').value.trim(),
    category: $('#ed-category').value.trim() || 'General',
    sort_order: Number($('#ed-order').value) || 100,
    content: $('#ed-content').value,
  };
  if (!payload.title) {
    setWikiError('Title is required.');
    return;
  }
  try {
    let saved;
    if (editorMode === 'create') {
      saved = await api(`${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages`, {
        method: 'POST',
        body: payload,
      });
    } else {
      saved = await api(
        `${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}`,
        { method: 'PUT', body: payload }
      );
    }
    const refreshed = await api(`${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages`);
    spacePages = refreshed.pages || [];
    history.replaceState({}, '', `${BASE_PATH}/${encodeURIComponent(currentSpace.slug)}/${encodeURIComponent(saved.slug)}`);
    showReadPage(saved);
  } catch (err) {
    setWikiError(err.message);
  }
});

$('#delete-page-btn').addEventListener('click', async () => {
  if (!currentPage || !confirm(`Delete page "${currentPage.title}"?`)) return;
  try {
    await api(
      `${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}`,
      { method: 'DELETE' }
    );
    await openSpace(currentSpace.slug);
  } catch (err) {
    setWikiError(err.message);
  }
});

// --- Files & External Links Handlers ---
async function uploadWikiFile(file, insertIntoEditor = false) {
  if (!currentSpace || !currentPage || !file) return;
  setWikiError('');
  setFilesStatus(`Uploading "${file.name}"…`);
  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch(
      `${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}/files/upload`,
      { method: 'POST', body: fd }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || res.statusText);
    currentPageFiles = [data, ...currentPageFiles];
    if (currentPage) currentPage.files = currentPageFiles;
    renderFilesList();
    setFilesStatus('');
    if (insertIntoEditor && editorMode === 'edit') {
      insertAtCursor($('#ed-content'), markdownLinkForFile(data));
    }
  } catch (err) {
    setFilesStatus('');
    setWikiError(err.message);
  }
}

$('#upload-file-btn').addEventListener('click', () => {
  pendingUploadInsert = false;
  $('#file-upload-input').value = '';
  $('#file-upload-input').click();
});

$('#ed-upload-file-btn').addEventListener('click', () => {
  pendingUploadInsert = true;
  $('#file-upload-input').value = '';
  $('#file-upload-input').click();
});

$('#file-upload-input').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (file) uploadWikiFile(file, pendingUploadInsert);
});

$('#add-link-toggle-btn').addEventListener('click', () => {
  const form = $('#add-link-form');
  form.classList.toggle('hidden');
  if (!form.classList.contains('hidden')) {
    form.reset();
    $('#link-label').focus();
  }
});

$('#add-link-cancel-btn').addEventListener('click', () => {
  $('#add-link-form').classList.add('hidden');
});

$('#add-link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentSpace || !currentPage) return;
  setWikiError('');
  try {
    const created = await api(
      `${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}/files/link`,
      {
        method: 'POST',
        body: {
          label: $('#link-label').value.trim(),
          url: $('#link-url').value.trim(),
        },
      }
    );
    currentPageFiles = [created, ...currentPageFiles];
    if (currentPage) currentPage.files = currentPageFiles;
    $('#add-link-form').reset();
    $('#add-link-form').classList.add('hidden');
    renderFilesList();
  } catch (err) {
    setWikiError(err.message);
  }
});

$('#ed-add-link-toggle-btn').addEventListener('click', () => {
  const box = $('#ed-add-link-form');
  box.classList.toggle('hidden');
  if (!box.classList.contains('hidden')) {
    $('#ed-link-label').value = '';
    $('#ed-link-url').value = '';
    $('#ed-link-label').focus();
  }
});

$('#ed-add-link-cancel-btn').addEventListener('click', () => {
  $('#ed-add-link-form').classList.add('hidden');
});

$('#ed-add-link-save-btn').addEventListener('click', async () => {
  if (!currentSpace || !currentPage) return;
  setWikiError('');
  try {
    const created = await api(
      `${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}/files/link`,
      {
        method: 'POST',
        body: {
          label: $('#ed-link-label').value.trim(),
          url: $('#ed-link-url').value.trim(),
        },
      }
    );
    currentPageFiles = [created, ...currentPageFiles];
    if (currentPage) currentPage.files = currentPageFiles;
    $('#ed-add-link-form').classList.add('hidden');
    renderFilesList();
    insertAtCursor($('#ed-content'), markdownLinkForFile(created));
  } catch (err) {
    setWikiError(err.message);
  }
});

$('#page-files-list').addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-delete-file]');
  if (delBtn) {
    const f = currentPageFiles.find((item) => String(item.id) === delBtn.dataset.deleteFile);
    if (!f || !confirm(`Remove "${f.label}" from this page?`)) return;
    setWikiError('');
    try {
      await api(`${API_BASE}/files/${f.id}`, { method: 'DELETE' });
      currentPageFiles = currentPageFiles.filter((item) => item.id !== f.id);
      if (currentPage) currentPage.files = currentPageFiles;
      renderFilesList();
    } catch (err) {
      setWikiError(err.message);
    }
  }
});

$('#ed-files-list').addEventListener('click', (e) => {
  const insBtn = e.target.closest('[data-insert-file]');
  if (!insBtn) return;
  const f = currentPageFiles.find((item) => String(item.id) === insBtn.dataset.insertFile);
  if (!f) return;
  if (previewing) {
    $('#toggle-preview-btn').click();
  }
  insertAtCursor($('#ed-content'), markdownLinkForFile(f));
});

$('#delete-space-btn').addEventListener('click', async () => {
  if (!currentSpace || !confirm(`Delete entire wiki space "${currentSpace.name}" and all its pages?`)) return;
  try {
    await api(`${API_BASE}/spaces/${encodeURIComponent(currentSpace.slug)}`, { method: 'DELETE' });
    spaces = await api(`${API_BASE}/spaces`);
    history.pushState({}, '', BASE_PATH);
    showDirectory();
  } catch (err) {
    setWikiError(err.message);
  }
});

const openSpaceModal = () => {
  $('#new-space-form').reset();
  $('#space-modal').classList.remove('hidden');
  $('#sp-name').focus();
};
$('#new-space-btn').addEventListener('click', openSpaceModal);
$('#dir-new-space-btn').addEventListener('click', openSpaceModal);
$('#space-modal-close').addEventListener('click', () => $('#space-modal').classList.add('hidden'));
$('#space-modal-cancel').addEventListener('click', () => $('#space-modal').classList.add('hidden'));

$('#new-space-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const created = await api(`${API_BASE}/spaces`, {
      method: 'POST',
      body: {
        name: $('#sp-name').value.trim(),
        slug: $('#sp-slug').value.trim(),
        description: $('#sp-desc').value.trim(),
        seedTemplate: $('#sp-seed').checked,
      },
    });
    $('#space-modal').classList.add('hidden');
    spaces = await api(`${API_BASE}/spaces`);
    history.pushState({}, '', `${BASE_PATH}/${encodeURIComponent(created.slug)}`);
    await openSpace(created.slug);
  } catch (err) {
    alert(err.message);
  }
});

let searchTimer = null;
$('#wiki-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('#wiki-search').value.trim();
  if (!q) {
    $('#search-view').classList.add('hidden');
    if (currentSpace) $('#space-view').classList.remove('hidden');
    else $('#directory-view').classList.remove('hidden');
    return;
  }
  searchTimer = setTimeout(async () => {
    const hits = await api(`${API_BASE}/search?q=${encodeURIComponent(q)}`);
    $('#directory-view').classList.add('hidden');
    $('#space-view').classList.add('hidden');
    $('#search-view').classList.remove('hidden');
    $('#search-heading').textContent = `Search results for "${q}" (${hits.length})`;
    $('#search-results').innerHTML = hits.length
      ? hits
          .map(
            (h) => `
          <a class="space-card" style="margin-bottom:10px;" href="${BASE_PATH}/${encodeURIComponent(h.space_slug)}/${encodeURIComponent(h.slug)}">
            <strong>${esc(h.title)}</strong>
            <div class="muted" style="font-size:0.84rem;">${esc(h.space_name)} · ${esc(h.category)}</div>
          </a>`
          )
          .join('')
      : '<p class="muted">No matching pages found.</p>';
  }, 200);
});

$('#search-close').addEventListener('click', () => {
  $('#wiki-search').value = '';
  $('#search-view').classList.add('hidden');
  if (currentSpace) $('#space-view').classList.remove('hidden');
  else $('#directory-view').classList.remove('hidden');
});

window.addEventListener('popstate', () => {
  const { spaceSlug, pageSlug } = parseRoute();
  if (spaceSlug) openSpace(spaceSlug, pageSlug);
  else showDirectory();
});

(async function init() {
  try {
    const res = await api('/api/auth/me');
    if (!res.user || res.user.role !== 'admin') {
      location.href = '/portal';
      return;
    }
    if (window.initAdminShell) window.initAdminShell(res.user);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    return;
  }

  spaces = await api(`${API_BASE}/spaces`);
  const { spaceSlug, pageSlug } = parseRoute();

  if (spaceSlug) {
    await openSpace(spaceSlug, pageSlug);
  } else if (spaces.length === 1) {
    // If there's only the primary Brivoson Internal space, open it directly for fewer clicks.
    await openSpace(spaces[0].slug);
  } else {
    showDirectory();
  }
})();

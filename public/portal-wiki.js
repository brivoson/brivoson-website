'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let spaces = [];
let currentSpace = null;
let spacePages = [];
let currentPage = null;
let editorMode = null; // 'edit' | 'create' | null
let previewing = false;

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
    // 1. Inline code (stash first so URLs/asterisks inside code are never touched)
    s = s.replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${code}</code>`));
    // 2. Markdown links [label](url)
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+)\)/g, (_m, label, href) =>
      stash(`<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`)
    );
    // 3. Bare URLs
    s = s.replace(/(https?:\/\/[^\s<)]+)/g, (_m, url) => {
      const clean = url.replace(/[.,;:!?]+$/, '');
      const trail = url.slice(clean.length);
      return stash(`<a href="${clean}" target="_blank" rel="noopener noreferrer">${clean}</a>`) + trail;
    });
    // 4. Bold, italic, strikethrough
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    // 5. Restore stashed inline HTML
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
  let listType = null; // 'ul' | 'ol' | 'task'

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
      const idx = Number(trimmed.match(/\d+/)[0]);
      out.push(codeBlocks[idx]);
      continue;
    }
    if (!trimmed) {
      closeLists();
      continue;
    }
    // GFM Table: header row + separator row
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      closeLists();
      const headers = splitTableRow(trimmed);
      let html = '<div class="table-wrap"><table><thead><tr>';
      for (const h of headers) html += `<th>${inline(h)}</th>`;
      html += '</tr></thead><tbody>';
      i += 2; // skip header and separator
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        html += '<tr>';
        for (let c = 0; c < headers.length; c++) {
          html += `<td>${inline(cells[c] || '')}</td>`;
        }
        html += '</tr>';
        i++;
      }
      i--; // step back so outer loop increments cleanly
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
      const lvl = h[1].length;
      out.push(`<h${lvl}>${inline(h[2])}</h${lvl}>`);
      continue;
    }
    if (trimmed.startsWith('> ')) {
      closeLists();
      out.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
      continue;
    }
    // Task list item: - [ ] or - [x]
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
  const parts = location.pathname.replace(/^\/+|\/+$/g, '').split('/');
  // parts[0] === 'wiki'
  return {
    spaceSlug: parts[1] ? decodeURIComponent(parts[1]) : null,
    pageSlug: parts[2] ? decodeURIComponent(parts[2]) : null,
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
  const opts = [];
  if (me && me.role === 'admin') {
    opts.push(`<option value="">All Spaces (Directory)</option>`);
  }
  for (const s of spaces) {
    opts.push(`<option value="${esc(s.slug)}" ${s.slug === selectedSlug ? 'selected' : ''}>${esc(s.name)} (/wiki/${esc(s.slug)})</option>`);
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
    <a class="space-card" href="/wiki/${encodeURIComponent(s.slug)}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <strong>${esc(s.name)}</strong>
        ${s.is_admin_only ? '<span class="badge badge-admin">Admin Only</span>' : '<span class="badge badge-write">Client Space</span>'}
      </div>
      <div class="muted" style="font-size:0.85rem;">${esc(s.description || '')}</div>
      <div class="muted" style="font-size:0.8rem;margin-top:auto;">
        <code>/wiki/${esc(s.slug)}</code> · ${s.page_count} page${s.page_count === 1 ? '' : 's'}
      </div>
    </a>`
    )
    .join('');
}

function renderSidebar() {
  $('#sidebar-space-name').textContent = currentSpace.name;
  $('#sidebar-space-desc').textContent = currentSpace.description || `/wiki/${currentSpace.slug}`;
  const canCreate = currentSpace.can_edit && !currentSpace.partial;
  $('#new-page-btn').classList.toggle('hidden', !canCreate);
  $('#empty-new-page-btn').classList.toggle('hidden', !canCreate);

  const canDelSpace = me && me.role === 'admin' && currentSpace.slug !== 'brivoson';
  $('#sidebar-admin-footer').classList.toggle('hidden', !canDelSpace);

  const grouped = new Map();
  for (const p of spacePages) {
    const cat = p.category || 'General';
    if (!grouped.has(cat)) grouped.set(cat, []);
    grouped.get(cat).push(p);
  }

  const container = $('#sidebar-pages');
  if (!spacePages.length) {
    container.innerHTML = '<p class="muted" style="padding:0 8px;">No pages yet.</p>';
    return;
  }

  let html = '';
  for (const [cat, list] of grouped) {
    html += `<div class="wiki-sidebar-section"><div class="wiki-sidebar-cat">${esc(cat)}</div>`;
    for (const p of list) {
      const active = currentPage && currentPage.slug === p.slug;
      html += `<a class="wiki-nav-link ${active ? 'active' : ''}" href="/wiki/${encodeURIComponent(currentSpace.slug)}/${encodeURIComponent(p.slug)}" data-nav-page="${esc(p.slug)}">
        <span>${esc(p.title)}</span>
      </a>`;
    }
    html += '</div>';
  }
  container.innerHTML = html;
}

function showReadPage(page) {
  currentPage = page;
  editorMode = null;
  $('#page-edit-view').classList.add('hidden');
  $('#page-empty-view').classList.add('hidden');
  $('#page-read-view').classList.remove('hidden');

  $('#page-meta').innerHTML = `<strong>${esc(currentSpace.name)}</strong> / ${esc(page.category || 'General')} · Updated ${esc(page.updated_at)} by ${esc(page.updated_by)}`;
  $('#page-access-badge').innerHTML = `<span class="badge badge-${esc(page.access)}">${page.can_edit ? 'Write' : 'Read only'}</span>`;
  $('#edit-page-btn').classList.toggle('hidden', !page.can_edit);
  $('#delete-page-btn').classList.toggle('hidden', !page.can_edit);
  $('#page-body').innerHTML = renderMarkdown(page.content);
  renderSidebar();
}

function openEditor(mode, page = null) {
  editorMode = mode;
  previewing = false;
  $('#page-read-view').classList.add('hidden');
  $('#page-empty-view').classList.add('hidden');
  $('#page-edit-view').classList.remove('hidden');
  $('#ed-content-wrap').classList.remove('hidden');
  $('#ed-preview-wrap').classList.add('hidden');
  $('#toggle-preview-btn').textContent = 'Preview';

  $('#editor-heading').textContent = mode === 'create' ? `New Page in ${currentSpace.name}` : `Edit: ${page.title}`;
  $('#ed-title').value = page ? page.title : '';
  $('#ed-category').value = page ? page.category || 'General' : 'General';
  $('#ed-order').value = page ? page.sort_order ?? 100 : 100;
  $('#ed-content').value = page ? page.content || '' : '# New Page\n\n';
  $('#ed-title').focus();
}

async function openPage(spaceSlug, pageSlug, pushUrl = true) {
  setWikiError('');
  try {
    const page = await api(`/api/wiki/spaces/${encodeURIComponent(spaceSlug)}/pages/${encodeURIComponent(pageSlug)}`);
    if (pushUrl) {
      history.pushState({}, '', `/wiki/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(pageSlug)}`);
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
    const data = await api(`/api/wiki/spaces/${encodeURIComponent(spaceSlug)}/pages`);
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
    currentSpace = { slug: spaceSlug, name: spaceSlug, description: '', can_edit: false };
    spacePages = [];
    renderSidebar();
    $('#page-read-view').classList.add('hidden');
    $('#page-edit-view').classList.add('hidden');
    $('#page-empty-view').classList.add('hidden');
    setWikiError(err.message);
  }
}

// Events
$('#space-switcher').addEventListener('change', (e) => {
  const val = e.target.value;
  if (!val) {
    history.pushState({}, '', '/wiki');
    showDirectory();
  } else {
    history.pushState({}, '', `/wiki/${encodeURIComponent(val)}`);
    openSpace(val);
  }
});

$('#sidebar-pages').addEventListener('click', (e) => {
  const link = e.target.closest('a[data-nav-page]');
  if (!link) return;
  e.preventDefault();
  openPage(currentSpace.slug, link.dataset.navPage, true);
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
      saved = await api(`/api/wiki/spaces/${encodeURIComponent(currentSpace.slug)}/pages`, {
        method: 'POST',
        body: payload,
      });
    } else {
      saved = await api(
        `/api/wiki/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}`,
        { method: 'PUT', body: payload }
      );
    }
    const refreshed = await api(`/api/wiki/spaces/${encodeURIComponent(currentSpace.slug)}/pages`);
    spacePages = refreshed.pages || [];
    history.replaceState({}, '', `/wiki/${encodeURIComponent(currentSpace.slug)}/${encodeURIComponent(saved.slug)}`);
    showReadPage(saved);
  } catch (err) {
    setWikiError(err.message);
  }
});

$('#delete-page-btn').addEventListener('click', async () => {
  if (!currentPage || !confirm(`Delete page "${currentPage.title}"?`)) return;
  try {
    await api(
      `/api/wiki/spaces/${encodeURIComponent(currentSpace.slug)}/pages/${encodeURIComponent(currentPage.slug)}`,
      { method: 'DELETE' }
    );
    await openSpace(currentSpace.slug);
  } catch (err) {
    setWikiError(err.message);
  }
});

$('#delete-space-btn').addEventListener('click', async () => {
  if (!currentSpace || !confirm(`Delete entire wiki space "${currentSpace.name}" and all its pages?`)) return;
  try {
    await api(`/api/wiki/spaces/${encodeURIComponent(currentSpace.slug)}`, { method: 'DELETE' });
    spaces = await api('/api/wiki/spaces');
    history.pushState({}, '', '/wiki');
    showDirectory();
  } catch (err) {
    setWikiError(err.message);
  }
});

// New space modal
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
    const created = await api('/api/wiki/spaces', {
      method: 'POST',
      body: {
        name: $('#sp-name').value.trim(),
        slug: $('#sp-slug').value.trim(),
        description: $('#sp-desc').value.trim(),
        is_admin_only: $('#sp-admin-only').checked,
        seedTemplate: $('#sp-seed').checked,
      },
    });
    $('#space-modal').classList.add('hidden');
    spaces = await api('/api/wiki/spaces');
    history.pushState({}, '', `/wiki/${encodeURIComponent(created.slug)}`);
    await openSpace(created.slug);
  } catch (err) {
    alert(err.message);
  }
});

// Search
let searchTimer = null;
$('#wiki-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const q = $('#wiki-search').value.trim();
  if (!q) {
    $('#search-view').classList.add('hidden');
    if (currentSpace) $('#space-view').classList.remove('hidden');
    else if (me && me.role === 'admin') $('#directory-view').classList.remove('hidden');
    return;
  }
  searchTimer = setTimeout(async () => {
    const hits = await api(`/api/wiki/search?q=${encodeURIComponent(q)}`);
    $('#directory-view').classList.add('hidden');
    $('#space-view').classList.add('hidden');
    $('#search-view').classList.remove('hidden');
    $('#search-heading').textContent = `Search results for "${q}" (${hits.length})`;
    $('#search-results').innerHTML = hits.length
      ? hits
          .map(
            (h) => `
          <a class="space-card" style="margin-bottom:10px;" href="/wiki/${encodeURIComponent(h.space_slug)}/${encodeURIComponent(h.slug)}">
            <strong>${esc(h.title)}</strong>
            <div class="muted" style="font-size:0.84rem;">${esc(h.space_name)} · ${esc(h.category)} · /wiki/${esc(h.space_slug)}/${esc(h.slug)}</div>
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
  else if (me && me.role === 'admin') $('#directory-view').classList.remove('hidden');
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

window.addEventListener('popstate', () => {
  const { spaceSlug, pageSlug } = parseRoute();
  if (spaceSlug) openSpace(spaceSlug, pageSlug);
  else if (me && me.role === 'admin') showDirectory();
  else location.href = '/account';
});

(async function init() {
  try {
    const res = await api('/api/auth/me');
    me = res.user;
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    return;
  }

  if (me.role === 'admin') {
    $('#new-space-btn').classList.remove('hidden');
  }

  spaces = await api('/api/wiki/spaces');
  const { spaceSlug, pageSlug } = parseRoute();

  if (spaceSlug) {
    await openSpace(spaceSlug, pageSlug);
    return;
  }

  // /wiki root: administrators see the full directory; customers are sent to /account (their portal of assigned wikis).
  if (me.role === 'admin') {
    showDirectory();
  } else {
    location.href = '/account';
  }
})();

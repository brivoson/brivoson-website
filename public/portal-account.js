'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let myAccess = { spaces: [], pages: [], projects: [] };
let allSpaces = [];
let allPages = [];
let allProjects = [];
let editingUserId = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showBanner(msg, kind = 'ok') {
  const el = $('#global-msg');
  if (!msg) {
    el.className = 'banner hidden';
    el.textContent = '';
    return;
  }
  el.className = `banner banner-${kind}`;
  el.textContent = msg;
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

function renderMyAccess() {
  const projGrid = $('#my-projects-grid');
  if (projGrid) {
    if (!myAccess.projects || !myAccess.projects.length) {
      projGrid.innerHTML =
        '<p class="muted" style="margin:0;">No client portal projects assigned to your account yet.</p>';
    } else {
      projGrid.innerHTML = myAccess.projects
        .map(
          (p) => `
        <a class="space-card" href="/portal/${encodeURIComponent(p.slug)}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong>${esc(p.name)}</strong>
            <span class="badge badge-active">Portal</span>
          </div>
          <div class="muted" style="font-size:0.85rem;">${esc(p.domain || p.plan_label || `/portal/${p.slug}`)}</div>
          <div class="muted" style="font-size:0.8rem;margin-top:auto;">
            <code>/portal/${esc(p.slug)}</code> · Analytics &amp; Support
          </div>
        </a>`
        )
        .join('');
    }
  }

  const grid = $('#my-spaces-grid');
  if (!myAccess.spaces.length) {
    grid.innerHTML =
      '<p class="muted" style="margin:0;">No wiki spaces assigned to your account yet. Contact an administrator if you expect access to a client wiki.</p>';
  } else {
    grid.innerHTML = myAccess.spaces
      .map(
        (s) => `
      <a class="space-card" href="/wiki/${encodeURIComponent(s.slug)}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <strong>${esc(s.name)}</strong>
          <span class="badge badge-${esc(s.access)}">${esc(s.access)}</span>
        </div>
        <div class="muted" style="font-size:0.85rem;">${esc(s.description || `/wiki/${s.slug}`)}</div>
        <div class="muted" style="font-size:0.8rem;margin-top:auto;">
          <code>/wiki/${esc(s.slug)}</code> · ${s.page_count} page${s.page_count === 1 ? '' : 's'}
          ${s.is_admin_only ? ' · <span class="badge badge-admin">Admin only</span>' : ''}
        </div>
      </a>`
      )
      .join('');
  }

  const pagesWrap = $('#my-pages-wrap');
  const pagesList = $('#my-pages-list');
  if (myAccess.pages && myAccess.pages.length) {
    pagesWrap.classList.remove('hidden');
    pagesList.innerHTML = myAccess.pages
      .map(
        (p) => `
      <div class="grant-row">
        <div>
          <a href="/wiki/${encodeURIComponent(p.space_slug)}/${encodeURIComponent(p.slug)}"><strong>${esc(p.title)}</strong></a>
          <span class="muted"> in ${esc(p.space_name)}</span>
        </div>
        <span class="badge badge-${esc(p.access)}">${esc(p.access)}</span>
      </div>`
      )
      .join('');
  } else {
    pagesWrap.classList.add('hidden');
  }
}

function buildGrantPickerHtml(
  prefix,
  spaces,
  pages,
  projects = [],
  existingSpaceMap = new Map(),
  existingPageMap = new Map(),
  existingProjectMap = new Map()
) {
  const projectHtml = projects.length
    ? projects
        .map((p) => {
          const cur = existingProjectMap.get(p.slug);
          return `
        <div class="grant-row">
          <label>
            <input type="checkbox" data-${prefix}-project="${esc(p.slug)}" ${cur ? 'checked' : ''} />
            <span><strong>${esc(p.name)}</strong>${p.domain ? ` <span class="muted">(${esc(p.domain)})</span>` : ''}</span>
          </label>
          <select data-${prefix}-project-role="${esc(p.slug)}">
            <option value="member" ${cur !== 'owner' ? 'selected' : ''}>Client Member</option>
            <option value="owner" ${cur === 'owner' ? 'selected' : ''}>Project Owner</option>
          </select>
        </div>`;
        })
        .join('')
    : '<p class="muted" style="margin:0;">No client portal projects configured yet.</p>';

  const nonAdminSpaces = spaces.filter((s) => !s.is_admin_only);
  const spaceHtml = nonAdminSpaces.length
    ? nonAdminSpaces
        .map((s) => {
          const cur = existingSpaceMap.get(s.slug);
          return `
        <div class="grant-row">
          <label>
            <input type="checkbox" data-${prefix}-space="${esc(s.slug)}" ${cur ? 'checked' : ''} />
            <span><strong>${esc(s.name)}</strong> <span class="muted">(/wiki/${esc(s.slug)})</span></span>
          </label>
          <select data-${prefix}-space-access="${esc(s.slug)}">
            <option value="read" ${cur !== 'write' ? 'selected' : ''}>Read</option>
            <option value="write" ${cur === 'write' ? 'selected' : ''}>Write</option>
          </select>
        </div>`;
        })
        .join('')
    : '<p class="muted" style="margin:0;">No client wiki spaces yet. Create one on the <a href="/wiki">Wiki</a> page (e.g. <code>salas</code>).</p>';

  const nonAdminPages = pages.filter((p) => !p.is_admin_only);
  const pageHtml = nonAdminPages.length
    ? nonAdminPages
        .map((p) => {
          const cur = existingPageMap.get(p.id);
          return `
        <div class="grant-row">
          <label>
            <input type="checkbox" data-${prefix}-page="${p.id}" ${cur ? 'checked' : ''} />
            <span><strong>${esc(p.title)}</strong> <span class="muted">(${esc(p.space_name)} · /wiki/${esc(p.space_slug)}/${esc(p.slug)})</span></span>
          </label>
          <select data-${prefix}-page-access="${p.id}">
            <option value="read" ${cur !== 'write' ? 'selected' : ''}>Read</option>
            <option value="write" ${cur === 'write' ? 'selected' : ''}>Write</option>
          </select>
        </div>`;
        })
        .join('')
    : '<p class="muted" style="margin:0;">No client wiki pages available yet.</p>';

  return { projectHtml, spaceHtml, pageHtml };
}

function readGrantsFromContainer(container, prefix) {
  const projectGrants = [];
  container.querySelectorAll(`input[data-${prefix}-project]:checked`).forEach((cb) => {
    const slug = cb.getAttribute(`data-${prefix}-project`);
    const sel = container.querySelector(`select[data-${prefix}-project-role="${CSS.escape(slug)}"]`);
    projectGrants.push({ project_slug: slug, role: sel ? sel.value : 'member' });
  });
  const spaceGrants = [];
  container.querySelectorAll(`input[data-${prefix}-space]:checked`).forEach((cb) => {
    const slug = cb.getAttribute(`data-${prefix}-space`);
    const sel = container.querySelector(`select[data-${prefix}-space-access="${CSS.escape(slug)}"]`);
    spaceGrants.push({ space_slug: slug, access: sel ? sel.value : 'read' });
  });
  const pageGrants = [];
  container.querySelectorAll(`input[data-${prefix}-page]:checked`).forEach((cb) => {
    const id = Number(cb.getAttribute(`data-${prefix}-page`));
    const sel = container.querySelector(`select[data-${prefix}-page-access="${id}"]`);
    pageGrants.push({ page_id: id, access: sel ? sel.value : 'read' });
  });
  return { projectGrants, spaceGrants, pageGrants };
}

async function loadAdminData() {
  if (!me || me.role !== 'admin') return;
  $('#admin-invites-section').classList.remove('hidden');
  $('#admin-users-section').classList.remove('hidden');

  const [spaces, pages, projects, users, invites] = await Promise.all([
    api('/api/wiki/spaces'),
    api('/api/wiki/all-pages'),
    api('/api/portal/projects'),
    api('/api/auth/users'),
    api('/api/auth/invites'),
  ]);
  allSpaces = spaces;
  allPages = pages;
  allProjects = projects;

  // Populate invite pickers
  const { projectHtml, spaceHtml, pageHtml } = buildGrantPickerHtml('inv', allSpaces, allPages, allProjects);
  $('#inv-projects-picker').innerHTML = projectHtml;
  $('#inv-spaces-picker').innerHTML = spaceHtml;
  $('#inv-pages-picker').innerHTML = pageHtml;

  // Render invites table
  const invBody = $('#invites-table tbody');
  if (!invites.length) {
    invBody.innerHTML = '<tr><td colspan="5" class="muted">No invite links generated yet.</td></tr>';
  } else {
    invBody.innerHTML = invites
      .map((inv) => {
        const url = `${location.origin}/login?invite=${encodeURIComponent(inv.token)}`;
        const grants = [
          ...(inv.projectGrants || []).map((p) => `Portal: ${p.name}`),
          ...(inv.spaceGrants || []).map((s) => `${s.name} (${s.access})`),
          ...(inv.pageGrants || []).map((p) => `${p.space_name}/${p.title} (${p.access})`),
        ];
        const statusBadge = inv.used_at
          ? '<span class="badge badge-active">Used</span>'
          : inv.expired
            ? '<span class="badge badge-expired">Expired</span>'
            : '<span class="badge badge-pending">Active</span>';
        return `<tr>
          <td>
            <strong>${esc(inv.label || inv.username_hint || '(unlabeled)')}</strong>
            ${inv.email ? `<div class="muted" style="font-size:0.8rem;">${esc(inv.email)}</div>` : ''}
          </td>
          <td><span class="badge badge-${esc(inv.role)}">${esc(inv.role)}</span></td>
          <td style="font-size:0.85rem;">${grants.length ? esc(grants.join(', ')) : '<span class="muted">None</span>'}</td>
          <td>${statusBadge}</td>
          <td style="white-space:nowrap;">
            ${inv.usable ? `<button type="button" class="btn btn-sm" data-copy-invite="${esc(url)}">Copy Link</button> ` : ''}
            <button type="button" class="btn btn-sm btn-danger" data-del-invite="${esc(inv.token)}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }

  // Render users table
  const uBody = $('#users-table tbody');
  uBody.innerHTML = users
    .map((u) => {
      const isSelf = me && u.id === me.id;
      const grants =
        u.role === 'admin'
          ? '<span class="muted">All projects &amp; spaces (Admin)</span>'
          : [
              ...(u.projectGrants || []).map((p) => `<span class="badge badge-active">Portal: ${esc(p.project_name)}</span>`),
              ...(u.spaceGrants || []).map((s) => `<span class="badge badge-${esc(s.access)}">${esc(s.space_name)}: ${esc(s.access)}</span>`),
              ...(u.pageGrants || []).map((p) => `<span class="badge badge-${esc(p.access)}">${esc(p.space_slug)}/${esc(p.slug)}: ${esc(p.access)}</span>`),
            ].join(' ') || '<span class="muted">None</span>';

      const btns = [];
      if (u.status === 'pending') {
        btns.push(`<button type="button" class="btn btn-sm btn-primary" data-approve-user="${u.id}">Approve</button>`);
      }
      if (u.role !== 'admin') {
        btns.push(`<button type="button" class="btn btn-sm" data-perm-user="${u.id}">Edit Access</button>`);
      }
      if (!isSelf) {
        const nextRole = u.role === 'admin' ? 'customer' : 'admin';
        btns.push(
          `<button type="button" class="btn btn-sm" data-role-user="${u.id}" data-next-role="${nextRole}">${u.role === 'admin' ? 'Make Customer' : 'Make Admin'}</button>`
        );
        btns.push(
          `<button type="button" class="btn btn-sm btn-danger" data-del-user="${u.id}" data-username="${esc(u.username)}">Remove</button>`
        );
      }

      return `<tr>
        <td>
          <strong>${esc(u.username)}</strong>${isSelf ? ' <span class="muted">(you)</span>' : ''}
          ${u.display_name || u.email ? `<div class="muted" style="font-size:0.8rem;">${esc([u.display_name, u.email].filter(Boolean).join(' · '))}</div>` : ''}
        </td>
        <td><span class="badge badge-${esc(u.role)}">${esc(u.role)}</span></td>
        <td><span class="badge badge-${esc(u.status)}">${esc(u.status)}</span></td>
        <td>${grants}</td>
        <td style="white-space:nowrap;">${btns.join(' ')}</td>
      </tr>`;
    })
    .join('');

  // Store users for modal lookup
  window.__adminUsers = users;
}

$('#invite-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showBanner('');
  const { projectGrants, spaceGrants, pageGrants } = readGrantsFromContainer($('#invite-form'), 'inv');
  try {
    const created = await api('/api/auth/invites', {
      method: 'POST',
      body: {
        label: $('#inv-label').value.trim(),
        username_hint: $('#inv-username').value.trim(),
        email: $('#inv-email').value.trim(),
        role: $('#inv-role').value,
        projectGrants,
        spaceGrants,
        pageGrants,
      },
    });
    const box = $('#invite-result');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div><strong>Invite link ready!</strong> Send this link to your customer:</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap;">
        <input type="text" readonly value="${esc(created.inviteUrl)}" style="flex:1;min-width:220px;" onclick="this.select()" />
        <button type="button" class="btn btn-sm btn-primary" id="copy-new-invite">Copy Link</button>
      </div>`;
    $('#copy-new-invite').addEventListener('click', () => {
      navigator.clipboard.writeText(created.inviteUrl).catch(() => {});
      $('#copy-new-invite').textContent = 'Copied!';
    });
    $('#invite-form').reset();
    await loadAdminData();
  } catch (err) {
    showBanner(err.message, 'err');
  }
});

$('#invites-table').addEventListener('click', async (e) => {
  const copyBtn = e.target.closest('[data-copy-invite]');
  if (copyBtn) {
    navigator.clipboard.writeText(copyBtn.dataset.copyInvite).catch(() => {});
    copyBtn.textContent = 'Copied!';
    setTimeout(() => (copyBtn.textContent = 'Copy Link'), 1500);
    return;
  }
  const delBtn = e.target.closest('[data-del-invite]');
  if (delBtn) {
    await api(`/api/auth/invites/${encodeURIComponent(delBtn.dataset.delInvite)}`, { method: 'DELETE' });
    await loadAdminData();
  }
});

$('#users-table').addEventListener('click', async (e) => {
  const approveBtn = e.target.closest('[data-approve-user]');
  if (approveBtn) {
    await api(`/api/auth/users/${approveBtn.dataset.approveUser}`, { method: 'PATCH', body: { status: 'active' } });
    await loadAdminData();
    return;
  }
  const roleBtn = e.target.closest('[data-role-user]');
  if (roleBtn) {
    await api(`/api/auth/users/${roleBtn.dataset.roleUser}`, {
      method: 'PATCH',
      body: { role: roleBtn.dataset.nextRole },
    });
    await loadAdminData();
    return;
  }
  const delBtn = e.target.closest('[data-del-user]');
  if (delBtn) {
    if (!confirm(`Remove user "${delBtn.dataset.username}"?`)) return;
    await api(`/api/auth/users/${delBtn.dataset.delUser}`, { method: 'DELETE' });
    await loadAdminData();
    return;
  }
  const permBtn = e.target.closest('[data-perm-user]');
  if (permBtn) {
    const uid = Number(permBtn.dataset.permUser);
    const user = (window.__adminUsers || []).find((u) => u.id === uid);
    if (!user) return;
    editingUserId = uid;
    $('#perm-modal-title').textContent = `Portal & Wiki Access — ${user.username}`;
    const spMap = new Map((user.spaceGrants || []).map((g) => [g.space_slug, g.access]));
    const pgMap = new Map((user.pageGrants || []).map((g) => [g.page_id, g.access]));
    const prMap = new Map((user.projectGrants || []).map((g) => [g.project_slug, g.role]));
    const { projectHtml, spaceHtml, pageHtml } = buildGrantPickerHtml('perm', allSpaces, allPages, allProjects, spMap, pgMap, prMap);
    $('#perm-projects-picker').innerHTML = projectHtml;
    $('#perm-spaces-picker').innerHTML = spaceHtml;
    $('#perm-pages-picker').innerHTML = pageHtml;
    $('#perm-modal').classList.remove('hidden');
  }
});

$('#perm-modal-close').addEventListener('click', () => $('#perm-modal').classList.add('hidden'));
$('#perm-cancel').addEventListener('click', () => $('#perm-modal').classList.add('hidden'));
$('#perm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editingUserId) return;
  const { projectGrants, spaceGrants, pageGrants } = readGrantsFromContainer($('#perm-form'), 'perm');
  try {
    await api(`/api/auth/users/${editingUserId}/permissions`, {
      method: 'PUT',
      body: { projectGrants, spaceGrants, pageGrants },
    });
    $('#perm-modal').classList.add('hidden');
    showBanner('Permissions updated.', 'ok');
    await loadAdminData();
  } catch (err) {
    showBanner(err.message, 'err');
  }
});

$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#pw-msg');
  msg.textContent = '';
  const currentPassword = $('#pw-current').value;
  const newPassword = $('#pw-new').value;
  const confirmPassword = $('#pw-confirm').value;
  if (newPassword !== confirmPassword) {
    msg.textContent = 'New passwords do not match.';
    return;
  }
  try {
    await api('/api/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } });
    $('#pw-form').reset();
    msg.textContent = 'Password updated.';
  } catch (err) {
    msg.textContent = err.message;
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

(async function init() {
  try {
    const res = await api('/api/auth/me');
    me = res.user;
    myAccess = res.access || { spaces: [], pages: [] };
    $('#welcome-heading').textContent = me.display_name ? `Welcome, ${me.display_name}` : `Welcome, ${me.username}`;
    $('#whoami-line').innerHTML = `Signed in as <strong>${esc(me.username)}</strong>${me.email ? ` (${esc(me.email)})` : ''} · <span class="badge badge-${esc(me.role)}">${esc(me.role)}</span>`;
    renderMyAccess();
    await loadAdminData();
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
})();

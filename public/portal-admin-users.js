'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let allProjects = [];
let allUsers = [];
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

function buildProjectPickerHtml(prefix, projects = [], existingProjectMap = new Map()) {
  if (!projects.length) {
    return '<p class="muted" style="margin:0;">No client portal projects configured yet.</p>';
  }
  return projects
    .map((p) => {
      const cur = existingProjectMap.get(p.slug);
      return `
      <div class="grant-row">
        <label>
          <input type="checkbox" data-${prefix}-project="${esc(p.slug)}" ${cur ? 'checked' : ''} />
          <span><strong>${esc(p.name)}</strong>${p.domain ? ` <span class="muted">(${esc(p.domain)})</span>` : ''}</span>
        </label>
        <select data-${prefix}-project-role="${esc(p.slug)}">
          <option value="member" ${cur !== 'owner' ? 'selected' : ''}>Client Member (read wiki)</option>
          <option value="owner" ${cur === 'owner' ? 'selected' : ''}>Project Owner (edit wiki)</option>
        </select>
      </div>`;
    })
    .join('');
}

function readProjectGrants(container, prefix) {
  const projectGrants = [];
  container.querySelectorAll(`input[data-${prefix}-project]:checked`).forEach((cb) => {
    const slug = cb.getAttribute(`data-${prefix}-project`);
    const sel = container.querySelector(`select[data-${prefix}-project-role="${CSS.escape(slug)}"]`);
    projectGrants.push({ project_slug: slug, role: sel ? sel.value : 'member' });
  });
  return projectGrants;
}

function renderUsers() {
  const uBody = $('#users-table tbody');
  const q = ($('#users-filter')?.value || '').trim().toLowerCase();
  const sorted = [...allUsers].sort((a, b) => {
    // Surface pending approvals at the top
    if (a.status === 'pending' && b.status !== 'pending') return -1;
    if (b.status === 'pending' && a.status !== 'pending') return 1;
    return String(a.username || '').localeCompare(String(b.username || ''));
  });

  const filtered = q
    ? sorted.filter(
        (u) =>
          (u.username || '').toLowerCase().includes(q) ||
          (u.display_name || '').toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          (u.role || '').toLowerCase().includes(q) ||
          (u.status || '').toLowerCase().includes(q)
      )
    : sorted;

  const pendingCount = allUsers.filter((u) => u.status === 'pending').length;
  $('#users-count').textContent = `${filtered.length} of ${allUsers.length} user${allUsers.length === 1 ? '' : 's'}${
    pendingCount ? ` · ${pendingCount} pending approval` : ''
  }`;

  if (!filtered.length) {
    uBody.innerHTML = '<tr><td colspan="5" class="muted">No matching users.</td></tr>';
    return;
  }

  uBody.innerHTML = filtered
    .map((u) => {
      const isSelf = me && u.id === me.id;
      const grants =
        u.role === 'admin'
          ? '<span class="muted">All projects &amp; Admin Wiki</span>'
          : (u.projectGrants || [])
              .map((p) => `<span class="badge badge-active">${esc(p.project_name)} (${esc(p.role)})</span>`)
              .join(' ') || '<span class="muted">None</span>';

      const btns = [];
      if (u.status === 'pending') {
        btns.push(`<button type="button" class="btn btn-sm btn-primary" data-approve-user="${u.id}">Approve</button>`);
      }
      if (u.role !== 'admin') {
        btns.push(`<button type="button" class="btn btn-sm" data-perm-user="${u.id}">Edit Projects</button>`);
      }
      if (!isSelf) {
        const nextRole = u.role === 'admin' ? 'customer' : 'admin';
        btns.push(
          `<button type="button" class="btn btn-sm" data-role-user="${u.id}" data-next-role="${nextRole}">${
            u.role === 'admin' ? 'Make Customer' : 'Make Admin'
          }</button>`
        );
        btns.push(
          `<button type="button" class="btn btn-sm btn-danger" data-del-user="${u.id}" data-username="${esc(u.username)}">Remove</button>`
        );
      }

      return `<tr>
        <td>
          <strong>${esc(u.username)}</strong>${isSelf ? ' <span class="muted">(you)</span>' : ''}
          ${
            u.display_name || u.email
              ? `<div class="muted" style="font-size:0.8rem;">${esc([u.display_name, u.email].filter(Boolean).join(' · '))}</div>`
              : ''
          }
        </td>
        <td><span class="badge badge-${esc(u.role)}">${esc(u.role)}</span></td>
        <td><span class="badge badge-${esc(u.status)}">${esc(u.status)}</span></td>
        <td>${grants}</td>
        <td style="white-space:nowrap;text-align:right;">${btns.join(' ')}</td>
      </tr>`;
    })
    .join('');
}

async function loadAdminData() {
  const [projects, users, invites] = await Promise.all([
    api('/api/portal/projects'),
    api('/api/auth/users'),
    api('/api/auth/invites'),
  ]);
  allProjects = projects;
  allUsers = users;

  $('#inv-projects-picker').innerHTML = buildProjectPickerHtml('inv', allProjects);
  renderUsers();

  // Render invites table
  const invBody = $('#invites-table tbody');
  if (!invites.length) {
    invBody.innerHTML = '<tr><td colspan="5" class="muted">No invite links generated yet.</td></tr>';
  } else {
    invBody.innerHTML = invites
      .map((inv) => {
        const url = `${location.origin}/login?invite=${encodeURIComponent(inv.token)}`;
        const grants = (inv.projectGrants || []).map((p) => `${p.name} (${p.role})`);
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
          <td style="font-size:0.85rem;">${
            inv.role === 'admin'
              ? '<span class="muted">All projects &amp; Admin Wiki</span>'
              : grants.length
                ? esc(grants.join(', '))
                : '<span class="muted">None</span>'
          }</td>
          <td>${statusBadge}</td>
          <td style="white-space:nowrap;text-align:right;">
            ${inv.usable ? `<button type="button" class="btn btn-sm" data-copy-invite="${esc(url)}">Copy Link</button> ` : ''}
            <button type="button" class="btn btn-sm btn-danger" data-del-invite="${esc(inv.token)}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }
}

$('#users-filter').addEventListener('input', renderUsers);

$('#inv-role').addEventListener('change', () => {
  const isAdminInvite = $('#inv-role').value === 'admin';
  $('#inv-projects-wrap').classList.toggle('hidden', isAdminInvite);
});

$('#invite-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showBanner('');
  const role = $('#inv-role').value;
  const projectGrants = role === 'admin' ? [] : readProjectGrants($('#invite-form'), 'inv');
  try {
    const created = await api('/api/auth/invites', {
      method: 'POST',
      body: {
        label: $('#inv-label').value.trim(),
        username_hint: $('#inv-username').value.trim(),
        email: $('#inv-email').value.trim(),
        role,
        projectGrants,
      },
    });
    const box = $('#invite-result');
    box.classList.remove('hidden');
    box.innerHTML = `
      <div><strong>Invite link ready!</strong> Send this link to the new ${role === 'admin' ? 'administrator' : 'customer'}:</div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap;">
        <input type="text" readonly value="${esc(created.inviteUrl)}" style="flex:1;min-width:220px;" onclick="this.select()" />
        <button type="button" class="btn btn-sm btn-primary" id="copy-new-invite">Copy Link</button>
      </div>`;
    $('#copy-new-invite').addEventListener('click', () => {
      navigator.clipboard.writeText(created.inviteUrl).catch(() => {});
      $('#copy-new-invite').textContent = 'Copied!';
    });
    $('#invite-form').reset();
    $('#inv-projects-wrap').classList.remove('hidden');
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
    showBanner('Account approved.', 'ok');
    await loadAdminData();
    return;
  }
  const roleBtn = e.target.closest('[data-role-user]');
  if (roleBtn) {
    await api(`/api/auth/users/${roleBtn.dataset.roleUser}`, {
      method: 'PATCH',
      body: { role: roleBtn.dataset.nextRole },
    });
    showBanner('User role updated.', 'ok');
    await loadAdminData();
    return;
  }
  const delBtn = e.target.closest('[data-del-user]');
  if (delBtn) {
    if (!confirm(`Remove user "${delBtn.dataset.username}"?`)) return;
    await api(`/api/auth/users/${delBtn.dataset.delUser}`, { method: 'DELETE' });
    showBanner(`Removed user "${delBtn.dataset.username}".`, 'ok');
    await loadAdminData();
    return;
  }
  const permBtn = e.target.closest('[data-perm-user]');
  if (permBtn) {
    const uid = Number(permBtn.dataset.permUser);
    const user = allUsers.find((u) => u.id === uid);
    if (!user) return;
    editingUserId = uid;
    $('#perm-modal-title').textContent = `Portal Access — ${user.username}`;
    const prMap = new Map((user.projectGrants || []).map((g) => [g.project_slug, g.role]));
    $('#perm-projects-picker').innerHTML = buildProjectPickerHtml('perm', allProjects, prMap);
    $('#perm-modal').classList.remove('hidden');
  }
});

$('#perm-modal-close').addEventListener('click', () => $('#perm-modal').classList.add('hidden'));
$('#perm-cancel').addEventListener('click', () => $('#perm-modal').classList.add('hidden'));
$('#perm-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!editingUserId) return;
  const projectGrants = readProjectGrants($('#perm-form'), 'perm');
  try {
    await api(`/api/auth/users/${editingUserId}/permissions`, {
      method: 'PUT',
      body: { projectGrants },
    });
    $('#perm-modal').classList.add('hidden');
    showBanner('Portal access updated.', 'ok');
    await loadAdminData();
  } catch (err) {
    showBanner(err.message, 'err');
  }
});

(async function init() {
  try {
    const res = await api('/api/auth/me');
    if (!res.user || res.user.role !== 'admin') {
      location.href = '/portal';
      return;
    }
    me = res.user;
    if (window.initAdminShell) window.initAdminShell(me);
    await loadAdminData();
  } catch {
    location.href = '/login?next=%2Fportal%2Fadmin%2Fusers';
  }
})();

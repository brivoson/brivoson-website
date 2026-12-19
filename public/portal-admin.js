'use strict';

const $ = (s) => document.querySelector(s);

let projects = [];
let editingSlug = null;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showMsg(msg, kind = 'ok') {
  const el = $('#admin-msg');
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

function renderProjects() {
  const tbody = $('#projects-table tbody');
  const q = ($('#projects-filter')?.value || '').trim().toLowerCase();
  const filtered = q
    ? projects.filter(
        (p) =>
          (p.name || '').toLowerCase().includes(q) ||
          (p.slug || '').toLowerCase().includes(q) ||
          (p.domain || '').toLowerCase().includes(q)
      )
    : projects;

  $('#projects-count').textContent = `${filtered.length} of ${projects.length} project${projects.length === 1 ? '' : 's'}`;

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">${
      projects.length ? 'No matching projects.' : 'No client projects yet. Click + New Project to add one.'
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((p) => {
      const hasAnalytics = Boolean(p.umami_website_id);
      const membersHtml =
        p.members && p.members.length
          ? p.members
              .map(
                (m) =>
                  `<span class="badge badge-customer">${esc(m.display_name || m.username)}</span>`
              )
              .join(' ')
          : '<span class="muted">None</span>';

      return `<tr>
        <td>
          <strong>${esc(p.name)}</strong>
          <div class="muted" style="font-size:0.8rem;">
            ${p.domain ? `<a href="https://${esc(p.domain)}" target="_blank" rel="noopener">${esc(p.domain)} ↗</a>` : `<code>/portal/${esc(p.slug)}</code>`}
          </div>
        </td>
        <td style="font-size:0.86rem;">${esc(p.plan_label || 'Client Portal')}</td>
        <td>
          <span class="badge ${hasAnalytics ? 'badge-active' : 'badge-customer'}">${hasAnalytics ? 'Connected' : 'Unlinked'}</span>
        </td>
        <td style="font-family:'JetBrains Mono',monospace;font-size:0.85rem;">${Number(p.wiki_page_count || 0)}</td>
        <td>${membersHtml}</td>
        <td style="white-space:nowrap;text-align:right;">
          <a href="/portal/${encodeURIComponent(p.slug)}" class="btn btn-sm btn-primary">Open →</a>
          <a href="/portal/${encodeURIComponent(p.slug)}?preview=client" class="btn btn-sm">Client View</a>
          <button type="button" class="btn btn-sm" data-edit-project="${esc(p.slug)}">Settings</button>
        </td>
      </tr>`;
    })
    .join('');
}

async function loadProjects() {
  projects = await api('/api/portal/admin/projects');
  renderProjects();
}

function openModal(proj = null) {
  editingSlug = proj ? proj.slug : null;
  $('#proj-modal-title').textContent = proj ? `Edit Project — ${proj.name}` : 'New Client Project';
  $('#proj-modal-submit').textContent = proj ? 'Save Changes' : 'Create Project';
  $('#pf-name').value = proj ? proj.name : '';
  $('#pf-slug').value = proj ? proj.slug : '';
  $('#pf-slug').disabled = Boolean(proj);
  $('#pf-domain').value = proj ? proj.domain || '' : '';
  $('#pf-plan').value = proj ? proj.plan_label || '' : 'Managed Website & Support';
  $('#pf-umami').value = proj ? proj.umami_website_id || '' : '';
  $('#project-modal').classList.remove('hidden');
  $('#pf-name').focus();
}

function closeModal() {
  $('#project-modal').classList.add('hidden');
  editingSlug = null;
}

$('#new-project-btn').addEventListener('click', () => openModal(null));
$('#proj-modal-close').addEventListener('click', closeModal);
$('#proj-modal-cancel').addEventListener('click', closeModal);

$('#projects-filter').addEventListener('input', renderProjects);

$('#projects-table').addEventListener('click', (e) => {
  const editBtn = e.target.closest('[data-edit-project]');
  if (editBtn) {
    const proj = projects.find((p) => p.slug === editBtn.dataset.editProject);
    if (proj) openModal(proj);
  }
});

$('#project-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showMsg('');
  const payload = {
    name: $('#pf-name').value.trim(),
    slug: $('#pf-slug').value.trim().toLowerCase(),
    domain: $('#pf-domain').value.trim(),
    plan_label: $('#pf-plan').value.trim(),
    umami_website_id: $('#pf-umami').value.trim(),
  };
  try {
    if (editingSlug) {
      await api(`/api/portal/projects/${encodeURIComponent(editingSlug)}`, {
        method: 'PATCH',
        body: payload,
      });
      showMsg(`Updated "${payload.name}".`, 'ok');
    } else {
      await api('/api/portal/projects', {
        method: 'POST',
        body: payload,
      });
      showMsg(`Created "${payload.name}" with a starter project wiki.`, 'ok');
    }
    closeModal();
    await loadProjects();
  } catch (err) {
    showMsg(err.message, 'err');
  }
});

$('#logout-btn').addEventListener('click', async () => {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

(async function init() {
  try {
    const res = await api('/api/auth/me');
    if (!res.user || res.user.role !== 'admin') {
      location.href = '/portal';
      return;
    }
    $('#admin-subtitle').textContent = `Signed in as ${res.user.display_name || res.user.username} (Administrator) · Browse any client project or preview what your client sees.`;
    await loadProjects();
  } catch {
    location.href = '/login?next=%2Fportal%2Fadmin';
  }
})();

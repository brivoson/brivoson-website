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
  const grid = $('#projects-grid');
  if (!projects.length) {
    grid.innerHTML = `<div class="card">
      <h2 style="margin-bottom:6px;">No client projects yet</h2>
      <p class="muted">Click <strong>+ New Project</strong> to add your first client portal.</p>
    </div>`;
    return;
  }

  grid.innerHTML = projects
    .map((p) => {
      const hasAnalytics = Boolean(p.umami_website_id);
      const membersHtml =
        p.members && p.members.length
          ? p.members
              .map(
                (m) =>
                  `<span class="badge badge-customer">${esc(m.display_name || m.username)} (${esc(m.role)})</span>`
              )
              .join(' ')
          : '<span class="muted" style="font-size:0.84rem;">No client users assigned yet</span>';

      return `<article class="card" style="margin-bottom:0;display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div>
            <h2 style="margin:0 0 2px;font-size:1.25rem;">${esc(p.name)}</h2>
            <div class="muted" style="font-size:0.86rem;">
              ${p.domain ? `<a href="https://${esc(p.domain)}" target="_blank" rel="noopener">${esc(p.domain)} ↗</a>` : `<code>/portal/${esc(p.slug)}</code>`}
            </div>
          </div>
          <span class="badge badge-admin">${esc(p.plan_label || 'Client Portal')}</span>
        </div>

        <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:0.84rem;color:var(--muted);padding:8px 10px;background:var(--bg);border:1px solid var(--border);border-radius:8px;">
          <span>Analytics: <strong style="color:${hasAnalytics ? 'var(--ok-text)' : 'var(--muted)'};">${hasAnalytics ? 'Connected' : 'Not linked'}</strong></span>
          <span>Wiki pages: <strong style="color:var(--text);">${Number(p.wiki_page_count || 0)}</strong></span>
          <span>Clients: <strong style="color:var(--text);">${Number(p.member_count || 0)}</strong></span>
        </div>

        <div>
          <div class="muted" style="font-size:0.78rem;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:5px;">Assigned Users</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">${membersHtml}</div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:8px;border-top:1px solid var(--border);">
          <a href="/portal/${encodeURIComponent(p.slug)}" class="btn btn-sm btn-primary">Open Portal (Admin) →</a>
          <a href="/portal/${encodeURIComponent(p.slug)}?preview=client" class="btn btn-sm">View as Client</a>
          <button type="button" class="btn btn-sm" data-edit-project="${esc(p.slug)}">Settings</button>
        </div>
      </article>`;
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

$('#projects-grid').addEventListener('click', (e) => {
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

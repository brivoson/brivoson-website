'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let myAccess = { spaces: [], pages: [], projects: [] };
let projects = [];
let currentProject = null;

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

function selectProject(slug) {
  const proj = projects.find((p) => p.slug === slug) || projects[0];
  if (!proj) return;
  currentProject = proj;

  const targetPath = `/portal/${encodeURIComponent(proj.slug)}`;
  if (location.pathname !== targetPath) {
    history.replaceState(null, '', targetPath);
  }

  $('#project-switcher').value = proj.slug;
  $('#proj-title').textContent = proj.name;
  $('#proj-plan-badge').textContent = proj.plan_label || 'Client Project';
  $('#proj-subtitle').textContent = proj.domain
    ? `${proj.domain} · Signed in as ${me.display_name || me.username}`
    : `Signed in as ${me.display_name || me.username}`;

  const siteLink = $('#proj-site-link');
  if (proj.domain) {
    siteLink.href = `https://${proj.domain}`;
    siteLink.classList.remove('hidden');
  } else {
    siteLink.classList.add('hidden');
  }

  const wikiLink = $('#proj-wiki-link');
  const hasWikiAccess =
    proj.wiki_space_slug &&
    (me.role === 'admin' || (myAccess.spaces || []).some((s) => s.slug === proj.wiki_space_slug));
  if (hasWikiAccess) {
    wikiLink.href = `/wiki/${encodeURIComponent(proj.wiki_space_slug)}`;
    wikiLink.classList.remove('hidden');
  } else {
    wikiLink.classList.add('hidden');
  }

  $('#billing-plan-name').textContent = proj.plan_label || 'Managed Website & Support';
  $('#billing-stub-msg').classList.add('hidden');
  $('#ticket-stub-msg').classList.add('hidden');

  loadAnalytics();
}

$('#project-switcher').addEventListener('change', (e) => {
  selectProject(e.target.value);
});

$('#an-range').addEventListener('change', loadAnalytics);
$('#an-refresh').addEventListener('click', loadAnalytics);

$('#stub-stripe-btn').addEventListener('click', async () => {
  if (!currentProject) return;
  const box = $('#billing-stub-msg');
  try {
    const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/billing/portal-session`, {
      method: 'POST',
    });
    box.textContent = res.message || 'Stripe Billing Portal is coming soon.';
    box.className = 'banner banner-info';
  } catch (err) {
    box.textContent = err.message;
    box.className = 'banner banner-err';
  }
});

$('#stub-ticket-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!currentProject) return;
  const box = $('#ticket-stub-msg');
  try {
    const res = await api(`/api/portal/projects/${encodeURIComponent(currentProject.slug)}/tickets`, {
      method: 'POST',
      body: {
        title: $('#tk-title').value.trim(),
        category: $('#tk-category').value,
        priority: $('#tk-priority').value,
        description: $('#tk-desc').value.trim(),
      },
    });
    box.textContent = res.message || 'Work request tickets are coming soon.';
    box.className = 'banner banner-info';
    $('#stub-ticket-form').reset();
  } catch (err) {
    box.textContent = err.message;
    box.className = 'banner banner-err';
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
    myAccess = res.access || { spaces: [], pages: [], projects: [] };
    projects = myAccess.projects || [];

    if (me.role !== 'admin' && (!myAccess.spaces || !myAccess.spaces.length)) {
      $('#nav-wiki-link').classList.add('hidden');
    }

    if (!projects.length) {
      $('#no-projects-card').classList.remove('hidden');
      return;
    }

    $('#portal-workspace').classList.remove('hidden');

    const switcher = $('#project-switcher');
    if (projects.length > 1 || me.role === 'admin') {
      switcher.innerHTML = projects
        .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)}${p.domain ? ` (${esc(p.domain)})` : ''}</option>`)
        .join('');
      switcher.classList.remove('hidden');
    }

    const match = location.pathname.match(/^\/portal\/([^/]+)/);
    const urlSlug = match ? decodeURIComponent(match[1]) : '';
    selectProject(urlSlug || projects[0].slug);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
})();

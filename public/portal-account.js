'use strict';

const $ = (s) => document.querySelector(s);

let me = null;
let myAccess = { spaces: [], pages: [], projects: [] };

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function renderCustomerProjects() {
  if (!me || me.role === 'admin') return;
  const card = $('#customer-projects-card');
  const projGrid = $('#my-projects-grid');
  if (!card || !projGrid) return;

  card.classList.remove('hidden');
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
          <code>/portal/${esc(p.slug)}</code> · Analytics, Wiki &amp; Support
        </div>
      </a>`
      )
      .join('');
  }
}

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
    myAccess = res.access || { spaces: [], pages: [], projects: [] };

    if (me.role === 'admin') {
      $('#account-brand-link').href = '/portal/admin';
      $('#account-brand-text').textContent = 'Brivoson Admin';
      $('#nav-admin-back').classList.remove('hidden');
      $('#nav-client-portal').classList.add('hidden');
    }

    $('#welcome-heading').textContent = me.display_name ? `My Account — ${me.display_name}` : `My Account — ${me.username}`;
    $('#whoami-line').innerHTML = `Signed in as <strong>${esc(me.username)}</strong>${me.email ? ` (${esc(me.email)})` : ''} · <span class="badge badge-${esc(me.role)}">${esc(me.role)}</span>`;

    renderCustomerProjects();
    renderOAuthLinks(res.oauthIdentities || []);
  } catch {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
})();

async function renderOAuthLinks(identities) {
  const card = $('#oauth-links-card');
  const listEl = $('#oauth-links-list');
  const slot = $('#oauth-link-google-slot');
  const msgEl = $('#oauth-link-msg');
  if (!card || !listEl || !slot) return;

  let providers;
  try {
    providers = await api('/api/auth/providers');
  } catch {
    return;
  }
  const google = ((providers && providers.oauth) || []).find((p) => p.id === 'google' && p.clientId);
  if (!google) return;

  card.classList.remove('hidden');
  const googleLinked = identities.find((i) => i.provider === 'google');
  if (googleLinked) {
    listEl.innerHTML = `<div class="banner banner-ok" style="margin:0;">Google linked: <strong>${esc(googleLinked.email || 'Connected')}</strong></div>`;
    slot.innerHTML = '';
    return;
  }

  listEl.innerHTML = '<p class="muted" style="margin:0;">No Google account linked yet.</p>';
  const script = document.createElement('script');
  script.src = 'https://accounts.google.com/gsi/client';
  script.async = true;
  script.defer = true;
  script.onload = () => {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
    window.google.accounts.id.initialize({
      client_id: google.clientId,
      ux_mode: 'popup',
      callback: async (response) => {
        if (msgEl) msgEl.textContent = '';
        try {
          const updated = await api('/api/auth/oauth/google', {
            method: 'POST',
            body: { credential: response.credential, link: true },
          });
          renderOAuthLinks(updated.oauthIdentities || []);
          if (msgEl) msgEl.textContent = 'Google account linked.';
        } catch (err) {
          if (msgEl) msgEl.textContent = err.message;
        }
      },
    });
    window.google.accounts.id.renderButton(slot, {
      theme: 'outline',
      size: 'large',
      width: 280,
      text: 'continue_with',
    });
  };
  document.head.appendChild(script);
}

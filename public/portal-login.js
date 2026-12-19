'use strict';

const $ = (s) => document.querySelector(s);

const params = new URLSearchParams(location.search);
const inviteToken = params.get('invite') || '';
const nextUrl = params.get('next') || '';
const presetUser = params.get('username') || '';
const wantRegister = params.get('register') === '1' || params.get('register') === 'true' || Boolean(inviteToken);

function showAlert(msg, kind = 'err') {
  const el = $('#auth-alert');
  if (!msg) {
    el.className = 'banner hidden';
    el.textContent = '';
    return;
  }
  el.className = `banner banner-${kind}`;
  el.textContent = msg;
}

function setTab(mode) {
  const isReg = mode === 'register';
  $('#tab-login').classList.toggle('active', !isReg);
  $('#tab-register').classList.toggle('active', isReg);
  $('#login-form').classList.toggle('hidden', isReg);
  $('#register-form').classList.toggle('hidden', !isReg);
  showAlert('');
}

$('#tab-login').addEventListener('click', () => setTab('login'));
$('#tab-register').addEventListener('click', () => setTab('register'));

function safeNext(user) {
  if (nextUrl && nextUrl.startsWith('/') && !nextUrl.startsWith('//')) return nextUrl;
  return '/portal';
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showAlert('');
  try {
    const res = await apiJson('/api/auth/login', {
      method: 'POST',
      body: {
        username: $('#login-username').value.trim(),
        password: $('#login-password').value,
      },
    });
    location.href = safeNext(res.user);
  } catch (err) {
    showAlert(err.message, 'err');
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showAlert('');
  try {
    const res = await apiJson('/api/auth/register', {
      method: 'POST',
      body: {
        username: $('#reg-username').value.trim(),
        display_name: $('#reg-display-name').value.trim(),
        email: $('#reg-email').value.trim(),
        password: $('#reg-password').value,
        inviteToken,
      },
    });
    if (res.user && res.user.status === 'active') {
      location.href = safeNext(res.user);
    } else {
      showAlert(res.message || 'Account created — awaiting administrator approval.', 'ok');
      $('#register-form').reset();
    }
  } catch (err) {
    showAlert(err.message, 'err');
  }
});

(async function init() {
  // If already logged in and not opening a fresh invite, send them straight to their portal.
  if (!inviteToken) {
    try {
      const me = await apiJson('/api/auth/me');
      if (me && me.user) {
        location.href = safeNext(me.user);
        return;
      }
    } catch {}
  }

  if (wantRegister) setTab('register');
  if (presetUser) {
    $('#login-username').value = presetUser;
    $('#reg-username').value = presetUser;
  }

  if (inviteToken) {
    try {
      const inv = await apiJson(`/api/auth/invite/${encodeURIComponent(inviteToken)}`);
      const banner = $('#invite-banner');
      banner.classList.remove('hidden');
      const grants = [];
      for (const p of inv.projectGrants || []) {
        grants.push(`${p.name} Portal`);
      }
      for (const s of inv.spaceGrants || []) {
        grants.push(`${s.name} Wiki (${s.access})`);
      }
      for (const p of inv.pageGrants || []) {
        grants.push(`${p.space_name} / ${p.title} (${p.access})`);
      }
      const grantSummary = grants.length ? ` Included access: ${grants.join(', ')}.` : '';
      banner.textContent = `You've been invited to Brivoson${inv.label ? ` (${inv.label})` : ''}.${grantSummary} Create your account below to access your portal immediately.`;
      $('#register-heading').textContent = 'Accept Your Brivoson Invite';
      $('#register-subtext').textContent = 'Set your username and password below — your client portal will be ready right away.';
      if (inv.username_hint && !$('#reg-username').value) $('#reg-username').value = inv.username_hint;
      if (inv.email) $('#reg-email').value = inv.email;
      if (inv.label && !$('#reg-display-name').value) $('#reg-display-name').value = inv.label;
      if ($('#reg-username').value) $('#reg-password').focus();
    } catch (err) {
      showAlert(err.message, 'err');
    }
  }
})();

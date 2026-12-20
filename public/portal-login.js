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
  if (nextUrl) {
    try {
      const u = new URL(nextUrl);
      if (u.protocol === 'https:' && (u.hostname === 'brivoson.com' || u.hostname.endsWith('.brivoson.com'))) {
        return u.href;
      }
    } catch { /* ignore invalid URL */ }
  }
  return user && user.role === 'admin' ? '/portal/admin' : '/portal';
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
      const sess = await apiJson('/api/auth/session');
      if (sess && sess.authenticated && sess.user) {
        location.href = safeNext(sess.user);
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
      const grants = (inv.projectGrants || []).map((p) => `${p.name} Portal`);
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

  initGoogleOAuth();
})();

async function initGoogleOAuth() {
  const section = $('#oauth-section');
  const slot = $('#google-btn-slot');
  if (!section || !slot) return;
  let providers;
  try {
    providers = await apiJson('/api/auth/providers');
  } catch {
    return;
  }
  const google = (providers && providers.oauth || []).find((p) => p.id === 'google' && p.clientId);
  if (!google) return;

  section.classList.remove('hidden');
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
        showAlert('');
        try {
          const res = await apiJson('/api/auth/oauth/google', {
            method: 'POST',
            body: { credential: response.credential, inviteToken },
          });
          if (res.user && res.user.status === 'active') {
            location.href = safeNext(res.user);
          } else {
            showAlert(res.message || 'Account created — awaiting administrator approval.', 'ok');
          }
        } catch (err) {
          showAlert(err.message, 'err');
        }
      },
    });
    window.google.accounts.id.renderButton(slot, {
      theme: 'outline',
      size: 'large',
      width: 320,
      text: 'continue_with',
    });
  };
  document.head.appendChild(script);
}

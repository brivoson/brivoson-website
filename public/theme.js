'use strict';

// Runs synchronously in <head> before CSS paints to prevent light/dark flash,
// and binds all [data-theme-toggle] buttons across portal and admin pages.
// Public-facing pages set data-theme-lock="light" on <html> to stay in light mode
// without overwriting the user's saved portal theme preference.
(function () {
  var STORAGE_KEY = 'bv_theme';
  var rawLock = document.documentElement.dataset.themeLock;
  var LOCKED_THEME = rawLock === 'light' || rawLock === 'dark' ? rawLock : '';

  function detectTheme() {
    if (LOCKED_THEME) return LOCKED_THEME;
    try {
      var saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) {}
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark';
    }
    return 'light';
  }

  function applyTheme(theme) {
    var next = LOCKED_THEME || (theme === 'dark' ? 'dark' : 'light');
    document.documentElement.dataset.theme = next;
    return next;
  }

  // Apply immediately before first paint
  applyTheme(detectTheme());

  var SUN_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="12" r="4"/>' +
    '<path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/>' +
    '<path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>' +
    '</svg>';

  var MOON_SVG =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>' +
    '</svg>';

  function getTheme() {
    var cur = document.documentElement.dataset.theme;
    return cur === 'dark' || cur === 'light' ? cur : detectTheme();
  }

  function syncButtons(theme) {
    var isDark = theme === 'dark';
    var label = isDark ? 'Switch to light mode' : 'Switch to dark mode';
    var icon = isDark ? SUN_SVG : MOON_SVG;
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < buttons.length; i++) {
      var btn = buttons[i];
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
      btn.setAttribute('aria-pressed', String(isDark));
      if (btn.dataset.themeLabel === '1') {
        btn.innerHTML =
          '<span class="admin-nav-icon">' +
          icon +
          '</span><span class="admin-nav-label">' +
          (isDark ? 'Light mode' : 'Dark mode') +
          '</span>';
      } else {
        btn.innerHTML = icon;
      }
      if (!btn.dataset.themeBound) {
        btn.dataset.themeBound = '1';
        btn.addEventListener('click', toggleTheme);
      }
    }
  }

  function setTheme(theme) {
    if (LOCKED_THEME) return;
    var next = applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (e) {}
    syncButtons(next);
  }

  function toggleTheme() {
    if (LOCKED_THEME) return;
    setTheme(getTheme() === 'dark' ? 'light' : 'dark');
  }

  window.brivosonTheme = {
    get: getTheme,
    set: setTheme,
    toggle: toggleTheme,
    sync: function () {
      syncButtons(getTheme());
    },
  };

  // Suppress password manager autofill icons (LastPass, 1Password, Bitwarden, Dashlane)
  // on non-auth inputs site-wide, while leaving /login and password fields untouched.
  var SKIP_INPUT_TYPES = {
    password: 1,
    hidden: 1,
    checkbox: 1,
    radio: 1,
    file: 1,
    submit: 1,
    button: 1,
    reset: 1,
    image: 1,
  };
  var AUTH_AUTOCOMPLETE = {
    username: 1,
    'current-password': 1,
    'new-password': 1,
    'one-time-code': 1,
  };

  function markNoAutofill(el) {
    if (!el || el.nodeType !== 1) return;
    var tag = el.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA') return;
    if (el.dataset && el.dataset.allowPwAutofill === 'true') return;
    if (tag === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (SKIP_INPUT_TYPES[type]) return;
    }
    var ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (AUTH_AUTOCOMPLETE[ac]) return;
    if (el.form && el.form.querySelector('input[type="password"]')) return;

    if (!el.hasAttribute('data-lpignore')) el.setAttribute('data-lpignore', 'true');
    if (!el.hasAttribute('data-1p-ignore')) el.setAttribute('data-1p-ignore', 'true');
    if (!el.hasAttribute('data-bwignore')) el.setAttribute('data-bwignore', 'true');
    if (!el.hasAttribute('data-form-type')) el.setAttribute('data-form-type', 'other');
    if (!ac) el.setAttribute('autocomplete', 'off');
  }

  function scanNoAutofill(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.nodeType === 1 && (root.tagName === 'INPUT' || root.tagName === 'TEXTAREA')) {
      markNoAutofill(root);
    }
    var fields = root.querySelectorAll('input, textarea');
    for (var i = 0; i < fields.length; i++) {
      markNoAutofill(fields[i]);
    }
  }

  function initNoAutofill() {
    var path = (window.location && window.location.pathname) || '';
    if (path === '/login' || path.indexOf('/login/') === 0) return;
    scanNoAutofill(document);
    if (typeof MutationObserver !== 'undefined' && document.body) {
      var obs = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var added = mutations[i].addedNodes;
          for (var j = 0; j < added.length; j++) {
            var n = added[j];
            if (n && n.nodeType === 1) scanNoAutofill(n);
          }
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
  }

  function onReady() {
    syncButtons(getTheme());
    initNoAutofill();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onReady);
  } else {
    onReady();
  }
})();

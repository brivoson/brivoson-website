'use strict';

// Runs synchronously in <head> before CSS paints to prevent light/dark flash,
// and binds all [data-theme-toggle] buttons across public, portal, and admin pages.
(function () {
  var STORAGE_KEY = 'bv_theme';

  function detectTheme() {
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
    var next = theme === 'dark' ? 'dark' : 'light';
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
    var next = applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch (e) {}
    syncButtons(next);
  }

  function toggleTheme() {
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      syncButtons(getTheme());
    });
  } else {
    syncButtons(getTheme());
  }
})();

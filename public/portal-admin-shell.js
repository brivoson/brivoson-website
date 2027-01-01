'use strict';

(function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const ICONS = {
    projects:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    users:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    wiki:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>',
    tokens:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>',
    tasks:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    documents:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15l2 2 4-4"/></svg>',
    chat:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    billing:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="2" y1="10" x2="22" y2="10"/></svg>',
    dashboard:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
    account:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M20 21a8 8 0 1 0-16 0"/></svg>',
    logout:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>',
    menu:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>',
    close:
      '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  };

  function renderSidebar(activeKey, user) {
    const sidebar = document.getElementById('admin-sidebar');
    if (!sidebar) return;

    const displayName = user ? user.display_name || user.username : 'Administrator';
    const userEmail = user && user.email ? user.email : user ? `@${user.username}` : '';

    const navLink = (key, href, label, icon, opts = {}) => {
      const isActive = key && activeKey === key;
      const extAttrs = opts.external ? ' target="_blank" rel="noopener noreferrer"' : '';
      const extTag = opts.external ? '<span class="admin-nav-ext" aria-hidden="true">↗</span>' : '';
      const badge = opts.badge ? `<span class="admin-nav-badge">${esc(opts.badge)}</span>` : '';
      return `<a href="${href}" class="admin-nav-item${isActive ? ' active' : ''}"${extAttrs}>
        <span class="admin-nav-icon">${icon}</span>
        <span class="admin-nav-label">${esc(label)}</span>
        ${badge}${extTag}
      </a>`;
    };

    sidebar.innerHTML = `
      <div class="admin-sidebar-head">
        <a href="/" class="portal-brand" title="Back to brivoson.com">
          <img src="/favicon.svg" alt="" width="28" height="28" />
          <span>Brivoson Admin</span>
        </a>
        <button type="button" class="admin-sidebar-close" id="admin-sidebar-close" aria-label="Close navigation">
          ${ICONS.close}
        </button>
      </div>

      <nav class="admin-sidebar-nav" aria-label="Admin navigation">
        <div class="admin-nav-group">
          <div class="admin-nav-heading">Core</div>
          ${navLink('projects', '/portal/admin', 'Projects', ICONS.projects)}
          ${navLink('tasks', '/portal/admin/tasks', 'Tasks', ICONS.tasks)}
          ${navLink('documents', '/portal/admin/documents', 'Documents', ICONS.documents)}
          ${navLink('billing', '/portal/admin/billing', 'Billing & Invoices', ICONS.billing)}
          ${navLink('chatbots', '/portal/admin/chatbots', 'Customer Chatbots', ICONS.chat)}
          ${navLink('users', '/portal/admin/users', 'Users & Invites', ICONS.users)}
          ${navLink('wiki', '/portal/admin/wiki', 'Internal Wiki', ICONS.wiki)}
          ${navLink('tokens', '/portal/admin/tokens', 'API Tokens', ICONS.tokens)}
        </div>

        <div class="admin-nav-group">
          <div class="admin-nav-heading">Apps (SSO)</div>
          ${navLink('', 'https://dashboard.brivoson.com', 'VPS Dashboard', ICONS.dashboard, { external: true })}
        </div>
      </nav>

      <div class="admin-sidebar-footer">
        <div class="admin-user-chip">
          <div class="admin-user-name">${esc(displayName)}</div>
          ${userEmail ? `<div class="admin-user-sub">${esc(userEmail)}</div>` : ''}
        </div>
        <button type="button" class="admin-nav-item admin-nav-btn" data-theme-toggle data-theme-label="1"></button>
        <a href="/account" class="admin-nav-item">
          <span class="admin-nav-icon">${ICONS.account}</span>
          <span class="admin-nav-label">My Account</span>
        </a>
        <button type="button" id="admin-logout-btn" class="admin-nav-item admin-nav-btn">
          <span class="admin-nav-icon">${ICONS.logout}</span>
          <span class="admin-nav-label">Log out</span>
        </button>
      </div>
    `;

    if (window.brivosonTheme) window.brivosonTheme.sync();

    const closeBtn = document.getElementById('admin-sidebar-close');
    if (closeBtn) closeBtn.addEventListener('click', closeDrawer);

    const logoutBtn = document.getElementById('admin-logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
        location.href = '/login';
      });
    }
  }

  function ensureMobileChrome() {
    const layout = document.querySelector('.admin-layout');
    if (!layout) return;

    if (!document.getElementById('admin-drawer-backdrop')) {
      const backdrop = document.createElement('div');
      backdrop.id = 'admin-drawer-backdrop';
      backdrop.className = 'admin-drawer-backdrop';
      backdrop.addEventListener('click', closeDrawer);
      layout.appendChild(backdrop);
    }

    const toggleBtn = document.getElementById('admin-menu-toggle');
    if (toggleBtn && !toggleBtn.dataset.bound) {
      toggleBtn.dataset.bound = '1';
      toggleBtn.innerHTML = ICONS.menu;
      toggleBtn.addEventListener('click', () => {
        document.body.classList.toggle('admin-drawer-open');
      });
    }
  }

  function closeDrawer() {
    document.body.classList.remove('admin-drawer-open');
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
  });

  // Render initial shell immediately so there is no layout flash before /api/auth/me resolves.
  const sidebarEl = document.getElementById('admin-sidebar');
  const activeKey = sidebarEl ? sidebarEl.dataset.active || '' : '';
  renderSidebar(activeKey, null);
  ensureMobileChrome();

  async function loadUnsignedContractsBanner() {
    if (document.getElementById('unsigned-contracts-banner')) return;
    try {
      const res = await fetch('/api/portal/pending-signatures');
      if (!res.ok) return;
      const items = await res.json().catch(() => []);
      if (!Array.isArray(items) || items.length === 0) return;

      const host = document.querySelector('.admin-content') || document.body;
      const banner = document.createElement('div');
      banner.id = 'unsigned-contracts-banner';
      banner.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 20px;background:rgba(217,119,6,0.14);border-bottom:1px solid rgba(217,119,6,0.35);font-size:0.88rem;';

      const first = items[0];
      const label =
        items.length === 1
          ? `✍ You have an unsigned contract waiting for your signature: <strong>${esc(first.title)}</strong> (${esc(first.doc_key)})`
          : `✍ You have <strong>${items.length} unsigned contracts</strong> waiting for your signature (next: <strong>${esc(first.title)}</strong>)`;

      banner.innerHTML = `
        <div>${label}</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${first.source_task_key ? `<a class="btn btn-sm" href="/portal/admin/tasks/${encodeURIComponent(first.source_task_key)}">View Task ${esc(first.source_task_key)}</a>` : ''}
          <button type="button" class="btn btn-sm btn-primary" data-banner-sign-doc="${first.document_id}">Sign Now →</button>
        </div>`;

      banner.querySelector('[data-banner-sign-doc]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Opening…';
        try {
          const openRes = await fetch(`/api/portal/pending-signatures/${first.document_id}/open`, { method: 'POST' });
          const openData = await openRes.json().catch(() => ({}));
          if (!openRes.ok || !openData.signing_path) throw new Error(openData.error || 'Unable to open signing page');
          location.href = openData.signing_path;
        } catch (err) {
          await window.brivosonDialog.alert({ title: 'Unable to Open Signing Page', message: err.message });
          btn.disabled = false;
          btn.textContent = 'Sign Now →';
        }
      });

      host.insertBefore(banner, host.firstChild);
    } catch {
      // ignore banner errors
    }
  }

  function openDialogModal({ title, message, input, choices, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false, hideCancel = false }) {
    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      backdrop.style.zIndex = '1200';

      const box = document.createElement('div');
      box.className = 'modal-box';
      box.style.maxWidth = '460px';
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');

      const inputHtml = input
        ? `<div class="field" style="margin-top:12px;margin-bottom:0;">
            ${input.label ? `<label for="bv-dlg-input">${esc(input.label)}</label>` : ''}
            <input id="bv-dlg-input" type="text" placeholder="${esc(input.placeholder || '')}" value="${esc(input.defaultValue || '')}" />
          </div>`
        : '';

      const choicesHtml = Array.isArray(choices)
        ? `<div style="display:flex;flex-direction:column;gap:8px;margin-top:12px;">
            ${choices
              .map(
                (c, i) => `<button type="button" class="btn" data-dlg-choice="${i}" style="display:flex;justify-content:space-between;align-items:center;text-align:left;width:100%;">
                  <span><strong>${esc(c.label)}</strong></span>
                  ${c.sublabel ? `<span class="muted" style="font-size:0.8rem;">${esc(c.sublabel)}</span>` : ''}
                </button>`
              )
              .join('')}
          </div>`
        : '';

      box.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;">
          <h3 style="margin:0;font-size:1.05rem;">${esc(title || 'Confirm')}</h3>
          <button type="button" class="btn btn-sm" data-dlg-close aria-label="Close">✕</button>
        </div>
        ${message ? `<p class="muted" style="margin:0;font-size:0.9rem;line-height:1.5;white-space:pre-line;">${esc(message)}</p>` : ''}
        ${inputHtml}
        ${choicesHtml}
        ${
          Array.isArray(choices)
            ? `<div style="display:flex;justify-content:flex-end;margin-top:14px;">
                <button type="button" class="btn" data-dlg-cancel>${esc(cancelLabel)}</button>
              </div>`
            : `<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px;">
                ${hideCancel ? '' : `<button type="button" class="btn" data-dlg-cancel>${esc(cancelLabel)}</button>`}
                <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-dlg-ok>${esc(confirmLabel)}</button>
              </div>`
        }
      `;

      backdrop.appendChild(box);
      document.body.appendChild(backdrop);

      let settled = false;
      function finish(val) {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKey);
        backdrop.remove();
        resolve(val);
      }

      const inpEl = box.querySelector('#bv-dlg-input');
      const okBtn = box.querySelector('[data-dlg-ok]');

      function onKey(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(input ? null : choices ? null : false);
        } else if (e.key === 'Enter' && input && document.activeElement === inpEl) {
          e.preventDefault();
          finish(inpEl.value);
        }
      }
      document.addEventListener('keydown', onKey);

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) finish(input ? null : choices ? null : false);
      });
      box.querySelector('[data-dlg-close]')?.addEventListener('click', () => finish(input ? null : choices ? null : false));
      box.querySelector('[data-dlg-cancel]')?.addEventListener('click', () => finish(input ? null : choices ? null : false));
      okBtn?.addEventListener('click', () => finish(input ? inpEl.value : true));
      box.querySelectorAll('[data-dlg-choice]').forEach((btn) => {
        btn.addEventListener('click', () => finish(choices[Number(btn.dataset.dlgChoice)].value));
      });

      setTimeout(() => {
        if (inpEl) {
          inpEl.focus();
          inpEl.select();
        } else {
          okBtn?.focus();
        }
      }, 10);
    });
  }

  window.brivosonDialog = {
    confirm(opts) {
      const o = typeof opts === 'string' ? { message: opts } : opts || {};
      return openDialogModal({
        title: o.title || 'Please Confirm',
        message: o.message || '',
        confirmLabel: o.confirmLabel || 'Confirm',
        cancelLabel: o.cancelLabel || 'Cancel',
        danger: Boolean(o.danger),
      });
    },
    prompt(opts) {
      const o = typeof opts === 'string' ? { message: opts } : opts || {};
      return openDialogModal({
        title: o.title || 'Enter Details',
        message: o.message || '',
        input: { label: o.label || '', placeholder: o.placeholder || '', defaultValue: o.defaultValue || '' },
        confirmLabel: o.confirmLabel || 'Continue',
        cancelLabel: o.cancelLabel || 'Cancel',
        danger: Boolean(o.danger),
      });
    },
    alert(opts) {
      const o = typeof opts === 'string' ? { message: opts } : opts || {};
      return openDialogModal({
        title: o.title || 'Notice',
        message: o.message || '',
        confirmLabel: o.okLabel || 'OK',
        hideCancel: true,
      });
    },
    choose(opts) {
      const o = opts || {};
      return openDialogModal({
        title: o.title || 'Select an Option',
        message: o.message || '',
        choices: o.choices || [],
        cancelLabel: o.cancelLabel || 'Cancel',
      });
    },
  };

  window.initAdminShell = function initAdminShell(user) {
    renderSidebar(activeKey, user);
    ensureMobileChrome();
    if (user) void loadUnsignedContractsBanner();
  };
})();

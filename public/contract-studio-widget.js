'use strict';

/**
 * BrivosonContractStudio — Reusable, embeddable Contract Studio Widget.
 *
 * Mount anywhere with:
 *   window.BrivosonContractStudio.mount(containerEl, {
 *     docKey: 'DOC-2027-0001',
 *     embedded: false,   // true when embedded inside Admin Documents or a customer app
 *     onBack: null,      // optional callback for a "← All Documents" button
 *   });
 */
(function (global) {
  const STYLE_ID = 'brivoson-contract-studio-widget-styles';

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .bcs-shell { display: flex; flex-direction: column; min-height: 100vh; background: var(--bg, #0b1120); color: var(--text, #e2e8f0); }
      .bcs-shell.bcs-embedded { min-height: calc(100vh - 80px); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
      .bcs-topbar {
        position: sticky; top: 0; z-index: 40;
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
        padding: 10px 16px; border-bottom: 1px solid var(--border); background: var(--surface);
      }
      .bcs-title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; flex-wrap: wrap; }
      .bcs-title { font-weight: 700; font-size: 0.94rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 360px; }
      .bcs-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .bcs-body {
        flex: 1;
        display: grid;
        grid-template-columns: minmax(0, 1fr) 310px;
        min-height: 0;
      }
      .bcs-body.bcs-tools-hidden {
        grid-template-columns: minmax(0, 1fr);
      }
      .bcs-body.bcs-tools-hidden .bcs-sidebar {
        display: none;
      }
      @media (max-width: 1120px) {
        .bcs-body { grid-template-columns: 1fr; }
        .bcs-sidebar { border-left: 0 !important; border-top: 1px solid var(--border); }
      }
      .bcs-canvas {
        background: #1e293b;
        padding: 24px 18px 80px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
      }
      .bcs-doc-stage {
        position: relative;
        display: flex;
        align-items: flex-start;
        justify-content: center;
        gap: 18px;
        width: 100%;
        max-width: 1080px;
      }
      @media (max-width: 960px) {
        .bcs-canvas { padding: 12px 10px 64px; }
        .bcs-doc-stage { flex-direction: column; align-items: stretch; }
        .bcs-paper-sheet {
          flex: none !important;
          width: 100% !important;
          max-width: 100% !important;
          height: auto !important;
          min-height: 0 !important;
          overflow: visible !important;
        }
        .bcs-paper-body { overflow-x: auto; }
        .bcs-paper-body table { display: block; overflow-x: auto; max-width: 100%; }
        .bcs-margin-rail { display: none !important; }
      }
      .bcs-mobile-break {
        position: static !important;
        margin: 8px 0 12px !important;
        box-shadow: 0 3px 10px rgba(0, 0, 0, 0.12) !important;
      }
      .bcs-mobile-break::before { display: none !important; }
      .bcs-margin-card.stub-card {
        border-color: #93c5fd;
        border-left-color: #2563eb;
        background: #eff6ff;
      }
      .bcs-margin-card.stub-card::before {
        border-color: transparent #2563eb transparent transparent;
      }
      .bcs-margin-card.stub-card.stub-done {
        border-color: #a7f3d0;
        border-left-color: #10b981;
        background: #f0fdf4;
      }
      .bcs-margin-card.stub-card.stub-done::before {
        border-color: transparent #10b981 transparent transparent;
      }
      .bcs-margin-card input[type="text"] {
        width: 100%;
        padding: 5px 7px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        background: #ffffff;
        color: #0f172a;
        font-family: inherit;
        font-size: 12px;
      }
      .bcs-margin-rail {
        flex: 0 0 265px;
        width: 265px;
        position: relative;
        min-height: 200px;
      }
      .bcs-margin-rail.bcs-margin-empty {
        flex: 0 0 220px;
        width: 220px;
      }
      .bcs-margin-hint {
        padding: 12px;
        border: 1px dashed rgba(148, 163, 184, 0.35);
        border-radius: 8px;
        color: #94a3b8;
        font-family: 'Plus Jakarta Sans', sans-serif;
        font-size: 0.78rem;
        line-height: 1.45;
      }
      .bcs-margin-card {
        position: absolute;
        left: 0;
        right: 0;
        padding: 10px 11px;
        border-radius: 8px;
        border: 1px solid #f59e0b;
        border-left: 4px solid #d97706;
        background: #fffbeb;
        color: #1e293b;
        box-shadow: 0 8px 22px rgba(0, 0, 0, 0.25);
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif;
        font-size: 12px;
        line-height: 1.42;
        transition: top 0.16s ease, box-shadow 0.15s ease, transform 0.15s ease;
      }
      .bcs-margin-card::before {
        content: '';
        position: absolute;
        left: -9px;
        top: 12px;
        border-width: 5px 5px 5px 0;
        border-style: solid;
        border-color: transparent #d97706 transparent transparent;
      }
      .bcs-margin-card.is-active {
        box-shadow: 0 0 0 2px #f59e0b, 0 10px 26px rgba(0, 0, 0, 0.35);
        z-index: 6;
      }
      .bcs-margin-card.resolved {
        border-color: #cbd5e1;
        border-left-color: #10b981;
        background: #f8fafc;
        opacity: 0.9;
      }
      .bcs-margin-card.resolved::before {
        border-color: transparent #10b981 transparent transparent;
      }
      .bcs-margin-card.collapsed {
        padding: 6px 9px;
        cursor: pointer;
      }
      .bcs-margin-card textarea {
        width: 100%;
        margin: 6px 0;
        padding: 6px 8px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        background: #ffffff;
        color: #0f172a;
        font-family: inherit;
        font-size: 12px;
      }
      .bcs-margin-reply {
        margin-top: 6px;
        padding: 5px 7px;
        border-radius: 6px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
      }
      .bcs-editor-wrap {
        width: 100%;
        max-width: 860px;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 12px;
        padding: 18px;
      }
      .bcs-editor-wrap textarea {
        width: 100%;
        min-height: 66vh;
        font-family: 'JetBrains Mono', monospace;
        font-size: 0.84rem;
        line-height: 1.5;
      }
      .bcs-paper-stack {
        flex: 0 1 780px;
        min-width: 0;
        width: 100%;
        max-width: 780px;
        display: flex;
        flex-direction: column;
        gap: 20px;
      }
      @media (max-width: 960px) {
        .bcs-paper-stack { flex: none !important; width: 100% !important; max-width: 100% !important; }
      }
      .bcs-cert-sheet {
        min-height: 0 !important;
      }
      .bcs-cert-body {
        padding: 22px 54px 32px;
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif;
        font-size: 12.5px;
        line-height: 1.5;
        color: #1e293b;
      }
      @media (max-width: 640px) {
        .bcs-cert-body { padding: 18px 18px 24px; }
      }
      .bcs-cert-hash {
        font-family: 'JetBrains Mono', monospace;
        font-size: 10.5px;
        background: #f1f5f9;
        color: #0f172a;
        padding: 4px 7px;
        border-radius: 4px;
        border: 1px solid #cbd5e1;
        word-break: break-all;
        display: block;
      }
      .bcs-cert-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        margin: 12px 0 16px;
      }
      @media (max-width: 640px) {
        .bcs-cert-grid { grid-template-columns: 1fr; }
      }
      .bcs-cert-box {
        padding: 10px 12px;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        background: #f8fafc;
      }
      .bcs-cert-label {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: #64748b;
        margin-bottom: 4px;
      }
      .bcs-paper-sheet {
        width: 100%;
        min-height: 1056px;
        background: #ffffff !important;
        color: #1e293b !important;
        border: 1px solid #cbd5e1 !important;
        border-radius: 3px;
        box-shadow: 0 18px 46px rgba(0, 0, 0, 0.35), 0 2px 8px rgba(0, 0, 0, 0.12);
        overflow: hidden;
        display: flex;
        flex-direction: column;
      }
      .bcs-paper-top-bar { height: 7px; background: #0b1120; border-bottom: 2.5px solid #d97706; flex-shrink: 0; }
      .bcs-paper-letterhead {
        display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap;
        padding: 22px 64px 14px; border-bottom: 1px solid #e2e8f0;
      }
      .bcs-paper-brand { display: flex; align-items: center; gap: 12px; }
      .bcs-paper-brand-name { font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-weight: 700; font-size: 15px; letter-spacing: 0.12em; color: #0b1120; }
      .bcs-paper-brand-sub { font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-size: 9.5px; letter-spacing: 0.05em; color: #64748b; margin-top: 2px; }
      .bcs-paper-meta { text-align: right; font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-size: 10px; font-weight: 700; letter-spacing: 0.04em; color: #64748b; }
      .bcs-paper-body {
        padding: 22px 64px 36px;
        font-family: 'Times New Roman', Times, Georgia, serif;
        font-size: 14.2px;
        line-height: 1.48;
        color: #1e293b;
        flex: 1;
      }
      @media (max-width: 640px) {
        .bcs-paper-letterhead, .bcs-paper-body { padding-left: 20px; padding-right: 20px; }
      }
      .bcs-paper-body h1 { font-size: 20px; font-weight: 700; text-align: center; color: #0b1120; margin: 0 0 14px; padding-bottom: 8px; border-bottom: 1.5px solid #0b1120; }
      .bcs-paper-body h2 { font-size: 15.5px; font-weight: 700; color: #0b1120; margin: 22px 0 10px; padding-bottom: 4px; border-bottom: 1px solid #cbd5e1; position: relative; }
      .bcs-paper-body h2::after { content: ''; position: absolute; left: 0; bottom: -1px; width: 48px; height: 2px; background: #d97706; }
      .bcs-paper-body h3 { font-size: 14.2px; font-weight: 700; color: #0b1120; margin: 14px 0 6px; }
      .bcs-paper-body p { margin: 0 0 9px; color: #1e293b; }
      .bcs-paper-body ul, .bcs-paper-body ol { margin: 0 0 10px; padding-left: 24px; }
      .bcs-paper-body li { margin-bottom: 4px; color: #1e293b; }
      .bcs-paper-body table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 13px; }
      .bcs-paper-body th, .bcs-paper-body td { border: 1px solid #cbd5e1; padding: 6px 8px; text-align: left; color: #1e293b; }
      .bcs-paper-body th { background: #f1f5f9; font-weight: 700; color: #0b1120; }
      .bcs-commentable { position: relative; border-radius: 4px; transition: background 0.12s ease; }
      .bcs-commentable:hover { background: rgba(217, 119, 6, 0.08); cursor: pointer; }
      .bcs-commentable.has-notes { background: rgba(245, 158, 11, 0.14); border-left: 3px solid #d97706; padding-left: 8px; }
      .bcs-commentable.is-active { background: rgba(245, 158, 11, 0.24); outline: 1px solid rgba(217, 119, 6, 0.45); }
      .bcs-line-trigger {
        display: none; position: absolute; right: -48px; top: 0;
        font-family: 'Plus Jakarta Sans', sans-serif; font-size: 11px; font-weight: 600;
        padding: 2px 7px; border-radius: 999px; border: 1px solid #d97706;
        background: #fffbeb; color: #b45309; cursor: pointer; white-space: nowrap;
      }
      .bcs-commentable:hover .bcs-line-trigger { display: inline-block; }
      .bcs-stub-unfilled { display: inline-block; padding: 0 4px; border-radius: 4px; background: #fef3c7; border: 1px dashed #d97706; color: #92400e; font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 12.5px; cursor: pointer; }
      .bcs-stub-filled { background: rgba(16, 185, 129, 0.14); border-bottom: 1.5px solid #059669; padding: 0 2px; border-radius: 2px; cursor: pointer; }
      .bcs-sig-box {
        display: inline-flex; flex-direction: column; gap: 3px; min-width: 175px; max-width: 100%;
        padding: 7px 10px 6px; border-radius: 6px;
        border: 1.5px dashed #d97706; background: #fffbeb;
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; color: #92400e; vertical-align: middle;
      }
      .bcs-sig-box.signed {
        border-style: solid; border-color: #10b981; background: #f0fdf4; color: #065f46;
      }
      .bcs-sig-top { display: flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 700; letter-spacing: 0.02em; }
      .bcs-sig-line { border-bottom: 1px dotted #cbd5e1; height: 14px; margin: 1px 0; }
      .bcs-sig-sub { font-size: 10px; color: #64748b; font-weight: 500; }
      .bcs-sig-img { max-height: 36px; max-width: 180px; object-fit: contain; display: block; margin: 2px 0; }
      .bcs-sig-cursive { font-family: Georgia, 'Times New Roman', serif; font-style: italic; font-size: 16px; color: #0f172a; line-height: 1.2; }
      .bcs-date-box {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 4px 9px; border-radius: 5px;
        border: 1px dashed #94a3b8; background: #f8fafc;
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-size: 11px; font-weight: 600; color: #475569;
        white-space: nowrap;
      }
      .bcs-date-box.signed { border-style: solid; border-color: #10b981; background: #f0fdf4; color: #065f46; }
      .bcs-field-box {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 1px 7px; border-radius: 4px;
        border-bottom: 1.5px dashed #3b82f6; background: #eff6ff;
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-size: 11.5px; font-weight: 600; color: #1d4ed8;
      }
      .bcs-sidebar {
        border-left: 1px solid var(--border); background: var(--surface);
        padding: 12px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px;
      }
      .bcs-card { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; }
      .bcs-card h3 { margin: 0 0 8px; font-size: 0.86rem; }
      details.bcs-card > summary {
        list-style: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-weight: 600;
        font-size: 0.84rem;
        user-select: none;
      }
      .bcs-sum-title {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
      }
      .bcs-sum-pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 20px;
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 0.72rem;
        font-weight: 700;
        background: rgba(148, 163, 184, 0.16);
        color: var(--muted, #94a3b8);
      }
      details.bcs-card > summary::-webkit-details-marker { display: none; }
      details.bcs-card > summary::after {
        content: '▸';
        font-size: 0.82rem;
        opacity: 0.7;
        transition: transform 0.14s ease;
      }
      details.bcs-card[open] > summary::after {
        transform: rotate(90deg);
      }
      details.bcs-card[open] > summary {
        margin-bottom: 10px;
        padding-bottom: 6px;
        border-bottom: 1px solid var(--border);
      }
      .bcs-note-item { border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; font-size: 0.82rem; }
      .bcs-note-item.resolved { opacity: 0.6; }
      .bcs-excerpt { font-size: 0.75rem; font-style: italic; padding: 4px 6px; border-left: 2px solid #d97706; background: rgba(217, 119, 6, 0.08); margin-bottom: 5px; border-radius: 3px; }
      .bcs-field { margin-bottom: 8px; }
      .bcs-field label { display: block; font-size: 0.75rem; font-weight: 600; margin-bottom: 3px; }
      .bcs-field input { width: 100%; font-size: 0.82rem; padding: 6px 8px; }
      .bcs-signer-box { border: 1px solid var(--border); border-radius: 8px; padding: 8px; margin-bottom: 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
      .bcs-signer-box input { font-size: 0.78rem; padding: 5px 7px; width: 100%; }
      .bcs-mono { font-family: 'JetBrains Mono', monospace; font-size: 0.78rem; }
      .bcs-modal-backdrop {
        position: fixed; inset: 0; z-index: 9999;
        background: rgba(2, 6, 23, 0.72); backdrop-filter: blur(3px);
        display: flex; align-items: center; justify-content: center; padding: 16px;
      }
      .bcs-modal-backdrop.hidden { display: none !important; }
      .bcs-modal-box {
        width: 100%; max-width: 460px;
        background: var(--surface, #0f172a); color: var(--text, #e2e8f0);
        border: 1px solid var(--border, #334155); border-radius: 12px;
        padding: 20px 22px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.5);
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif;
      }
      .bcs-modal-title { margin: 0 0 8px; font-size: 1.02rem; font-weight: 700; }
      .bcs-modal-msg { margin: 0 0 18px; font-size: 0.88rem; line-height: 1.5; color: var(--muted, #94a3b8); }
      .bcs-modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
    `;
    document.head.appendChild(style);
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtCentsUsd(cents) {
    return `$${(Number(cents || 0) / 100).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function mount(containerEl, opts = {}) {
    injectStyles();
    const docKey = String(opts.docKey || '').trim();
    const embedded = Boolean(opts.embedded);
    const onBack = typeof opts.onBack === 'function' ? opts.onBack : null;
    const onDeleted = typeof opts.onDeleted === 'function' ? opts.onDeleted : null;

    containerEl.innerHTML = `
      <div class="bcs-shell ${embedded ? 'bcs-embedded' : ''}">
        <header class="bcs-topbar">
          <div class="bcs-title-wrap">
            ${onBack ? '<button type="button" class="btn btn-sm" data-bcs-back>← All Documents</button>' : '<img src="/favicon.svg" alt="" width="24" height="24" />'}
            <span class="bcs-mono muted" data-bcs-key>${esc(docKey)}</span>
            <span class="bcs-title" data-bcs-title>Loading contract…</span>
            <span class="badge" data-bcs-status></span>
          </div>
          <div class="bcs-actions">
            <button type="button" class="btn btn-sm hidden" data-bcs-view-as></button>
            <button type="button" class="btn btn-sm hidden" data-bcs-mode>Edit Markdown</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-vis></button>
            <button type="button" class="btn btn-sm btn-primary hidden" data-bcs-sign-now>✍ Sign Contract</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-send>Send Links</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-remind>Send Reminder</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-reopen>Reopen Draft</button>
            <button type="button" class="btn btn-sm btn-danger hidden" data-bcs-void>Void</button>
            <a class="btn btn-sm" data-bcs-pdf href="#" target="_blank" rel="noopener noreferrer">PDF ↗</a>
            <button type="button" class="btn btn-sm" data-bcs-toggle-tools title="Collapse or expand right tools panel">Hide Tools</button>
            <button type="button" class="btn btn-sm btn-danger hidden" data-bcs-delete>Delete</button>
            ${embedded ? `<a class="btn btn-sm" data-bcs-fullscreen href="/contracts/${encodeURIComponent(docKey)}" target="_blank" rel="noopener noreferrer">Full Screen ↗</a>` : ''}
          </div>
        </header>

        <div class="hidden" data-bcs-customer-banner style="padding:7px 16px;background:rgba(245,158,11,0.16);border-bottom:1px solid rgba(245,158,11,0.4);color:#fbbf24;font-size:0.82rem;display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <span><strong>Customer Preview Mode</strong> — You are seeing exactly what the customer sees (admin tools hidden).</span>
          <button type="button" class="btn btn-sm" data-bcs-exit-customer>← Back to Admin View</button>
        </div>

        <div class="banner hidden" data-bcs-banner style="margin:0;border-radius:0;"></div>

        <div class="bcs-body" data-bcs-body>
          <main class="bcs-canvas">
            <div class="bcs-doc-stage" data-bcs-stage>
              <div class="bcs-paper-stack">
                <article class="bcs-paper-sheet" data-bcs-paper>
                  <div class="bcs-paper-top-bar"></div>
                  <div class="bcs-paper-letterhead">
                    <div class="bcs-paper-brand">
                      <img src="/favicon.svg" alt="" width="30" height="30" />
                      <div>
                        <div class="bcs-paper-brand-name">BRIVOSON LLC</div>
                        <div class="bcs-paper-brand-sub">717 DOVER DR. · MIDLOTHIAN, TX 76065 · BRIVOSON.COM</div>
                      </div>
                    </div>
                    <div class="bcs-paper-meta">
                      <div data-bcs-paper-key>${esc(docKey)}</div>
                      <div data-bcs-paper-status style="color:#b45309;margin-top:2px;">DRAFT</div>
                    </div>
                  </div>
                  <div class="bcs-paper-body" data-bcs-paper-body><p class="muted">Loading contract…</p></div>
                </article>

                <article class="bcs-paper-sheet bcs-cert-sheet hidden" data-bcs-cert-sheet></article>
              </div>

              <aside class="bcs-margin-rail" data-bcs-margin-rail aria-label="Review margin notes"></aside>
            </div>

            <section class="bcs-editor-wrap hidden" data-bcs-editor>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
                <strong>Edit Contract Markdown</strong>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <button type="button" class="btn btn-sm" data-bcs-insert="{{signature:client}}">+ Signature</button>
                  <button type="button" class="btn btn-sm" data-bcs-insert="{{date:client}}">+ Date</button>
                  <button type="button" class="btn btn-sm" data-bcs-insert="{{field:client:Full Legal Name}}">+ Field</button>
                  <button type="button" class="btn btn-sm" data-bcs-cancel-edit>Branded Preview</button>
                  <button type="button" class="btn btn-sm btn-primary" data-bcs-save-md>Save Draft</button>
                </div>
              </div>
              <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;margin-bottom:8px;">
                <div class="bcs-field"><label>Contract Title</label><input type="text" data-bcs-edit-title /></div>
                <div class="bcs-field"><label>Linked Task Key</label><input type="text" data-bcs-edit-task placeholder="e.g. salas-1" /></div>
              </div>
              <textarea data-bcs-edit-md></textarea>
            </section>
          </main>

          <aside class="bcs-sidebar">
            <details class="bcs-card" open>
              <summary><span class="bcs-sum-title">Signing Readiness</span></summary>
              <div data-bcs-gate style="font-size:0.82rem;">Checking…</div>
              <div data-bcs-notes-list style="margin-top:8px;"></div>
            </details>

            <details class="bcs-card hidden" data-bcs-signers-card>
              <summary><span class="bcs-sum-title">Signers <span class="bcs-sum-pill" data-bcs-signers-count>0</span></span></summary>
              <div style="display:flex;justify-content:flex-end;margin-bottom:6px;">
                <button type="button" class="btn btn-sm hidden" data-bcs-add-signer>+ Add Signer</button>
              </div>
              <div data-bcs-signers-wrap></div>
              <button type="button" class="btn btn-sm hidden" data-bcs-save-signers style="width:100%;">Save Signers</button>
            </details>

            <details class="bcs-card" data-bcs-invoices-card>
              <summary><span class="bcs-sum-title">Attached Invoices <span class="bcs-sum-pill" data-bcs-invoices-count>0</span></span></summary>
              <div data-bcs-invoices-list></div>
            </details>

            <details class="bcs-card hidden" data-bcs-billing-card>
              <summary><span class="bcs-sum-title">Contract Invoicing (Stripe)</span></summary>
              <form data-bcs-billing-form>
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                  <div class="bcs-field"><label>Total Build ($)</label><input type="number" step="0.01" min="0" data-bcs-bill-total /></div>
                  <div class="bcs-field"><label>Upfront %</label><input type="number" min="0" max="100" data-bcs-bill-pct /></div>
                </div>
                <div class="bcs-field"><label>Monthly AI Fee ($/mo)</label><input type="number" step="0.01" min="0" data-bcs-bill-monthly /></div>
                <label style="display:flex;align-items:center;gap:6px;font-size:0.78rem;margin:4px 0 8px;">
                  <input type="checkbox" data-bcs-bill-auto /> Auto-invoice upfront deposit on signing
                </label>
                <button type="submit" class="btn btn-sm" style="width:100%;margin-bottom:8px;">Save Billing Terms</button>
              </form>
              <div style="display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:1px solid var(--border);">
                <button type="button" class="btn btn-sm btn-primary" data-bcs-gen-deposit>Generate Deposit Invoice Now</button>
                <button type="button" class="btn btn-sm" data-bcs-gen-monthly>Generate Monthly AI Link (30-Day Free Trial)</button>
              </div>
              <div class="hidden" data-bcs-sub-box style="margin-top:8px;padding:8px;border-radius:6px;background:rgba(16,185,129,0.1);font-size:0.76rem;">
                <strong>Monthly Subscription Link:</strong>
                <div class="bcs-mono" data-bcs-sub-url style="word-break:break-all;margin:4px 0 6px;"></div>
                <a class="btn btn-sm btn-primary" data-bcs-sub-open href="#" target="_blank" rel="noopener noreferrer">Open Checkout ↗</a>
              </div>
            </details>

            <details class="bcs-card hidden" data-bcs-revisions-card>
              <summary><span class="bcs-sum-title">Revisions <span class="bcs-sum-pill" data-bcs-revisions-count>0</span></span></summary>
              <div data-bcs-revisions-list style="font-size:0.78rem;"></div>
            </details>
          </aside>
        </div>

        <div class="bcs-modal-backdrop hidden" data-bcs-modal role="dialog" aria-modal="true">
          <div class="bcs-modal-box">
            <h3 class="bcs-modal-title" data-bcs-modal-title></h3>
            <p class="bcs-modal-msg" data-bcs-modal-msg></p>
            <div class="bcs-modal-actions">
              <button type="button" class="btn btn-sm" data-bcs-modal-cancel>Cancel</button>
              <button type="button" class="btn btn-sm btn-primary" data-bcs-modal-ok>Confirm</button>
            </div>
          </div>
        </div>
      </div>
    `;

    const q = (sel) => containerEl.querySelector(sel);
    const bannerEl = q('[data-bcs-banner]');
    function showBanner(msg, isErr = false) {
      bannerEl.textContent = msg;
      bannerEl.className = `banner ${isErr ? 'banner-err' : 'banner-ok'}`;
      bannerEl.classList.remove('hidden');
    }
    function clearBanner() {
      bannerEl.classList.add('hidden');
    }

    function confirmModal({ title, message, confirmLabel = 'Confirm', danger = false }) {
      return new Promise((resolve) => {
        const backdrop = q('[data-bcs-modal]');
        const titleEl = q('[data-bcs-modal-title]');
        const msgEl = q('[data-bcs-modal-msg]');
        const okBtn = q('[data-bcs-modal-ok]');
        const cancelBtn = q('[data-bcs-modal-cancel]');
        titleEl.textContent = title || 'Confirm';
        msgEl.textContent = message || '';
        okBtn.textContent = confirmLabel;
        okBtn.className = `btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}`;
        backdrop.classList.remove('hidden');

        const cleanup = (val) => {
          backdrop.classList.add('hidden');
          okBtn.removeEventListener('click', onOk);
          cancelBtn.removeEventListener('click', onCancel);
          backdrop.removeEventListener('click', onBackdrop);
          document.removeEventListener('keydown', onKey);
          resolve(val);
        };
        const onOk = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (ev) => {
          if (ev.target === backdrop) cleanup(false);
        };
        const onKey = (ev) => {
          if (ev.key === 'Escape') cleanup(false);
        };
        okBtn.addEventListener('click', onOk);
        cancelBtn.addEventListener('click', onCancel);
        backdrop.addEventListener('click', onBackdrop);
        document.addEventListener('keydown', onKey);
        okBtn.focus();
      });
    }

    let state = null;
    let editMode = false;
    let viewAsCustomer = false;
    let liveStubValues = {};
    let draftSigners = [];
    let activeComposerIndex = null;
    let activeComposerExcerpt = '';
    let activeLineIndex = null;
    const collapsedNotes = new Set();
    let initializedCollapsed = false;
    let lastWasMobile = window.matchMedia('(max-width: 960px)').matches;
    let stubAnchorByToken = new Map();

    function isMobileView() {
      return window.matchMedia('(max-width: 960px)').matches;
    }

    function isActingAdmin() {
      return Boolean(state?.is_admin && !viewAsCustomer);
    }

    const PEN_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="M2 2l7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg>';
    const CAL_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

    function applyStubsToHtml(html) {
      let out = html;
      const signersByKey = new Map(
        (state?.signers || []).map((s) => [String(s.signer_key || '').trim().toLowerCase(), s])
      );

      // 1. Replace {{field:signerKey:Label}} tokens
      out = out.replace(/\{\{\s*field\s*:\s*([a-z0-9_-]+)\s*:\s*([^}]+?)\s*\}\}/gi, (_m, rawKey, rawLabel) => {
        const key = rawKey.toLowerCase();
        const label = rawLabel.trim();
        const s = signersByKey.get(key);
        const val = s?.field_values?.[label];
        if (val) return `<strong>${esc(val)}</strong>`;
        return `<span class="bcs-field-box" title="Completed during signing">${esc(label)}</span>`;
      });

      // 2. Replace {{signature:signerKey}} / {{sig:signerKey}} tokens with a signature block graphic
      out = out.replace(/\{\{\s*(?:signature|sig)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi, (_m, rawKey) => {
        const key = rawKey.toLowerCase();
        const s = signersByKey.get(key);
        const signerLabel = s && s.name && !/^\[.+\]$/.test(s.name) ? s.name : key === 'brivoson' ? 'Brivoson LLC' : 'Client Signature';
        if (s && s.status === 'signed') {
          const sigVisual =
            s.signature_data && String(s.signature_data).startsWith('data:image/')
              ? `<img class="bcs-sig-img" src="${esc(s.signature_data)}" alt="Signature" />`
              : `<div class="bcs-sig-cursive">${esc(s.signed_name || signerLabel)}</div>`;
          return `<span class="bcs-sig-box signed"><span class="bcs-sig-top">✓ Electronically Signed</span>${sigVisual}<span class="bcs-sig-sub">${esc(s.signed_name || signerLabel)}</span></span>`;
        }
        return `<span class="bcs-sig-box"><span class="bcs-sig-top">${PEN_SVG} Sign Here</span><span class="bcs-sig-line"></span><span class="bcs-sig-sub">${esc(signerLabel)}</span></span>`;
      });

      // 3. Replace {{date:signerKey}} tokens with a clean date graphic
      out = out.replace(/\{\{\s*date\s*:\s*([a-z0-9_-]+)\s*\}\}/gi, (_m, rawKey) => {
        const key = rawKey.toLowerCase();
        const s = signersByKey.get(key);
        if (s && s.status === 'signed' && s.signed_at) {
          const d = new Date(String(s.signed_at).replace(' ', 'T') + 'Z');
          const fmt = Number.isNaN(d.getTime()) ? String(s.signed_at).slice(0, 10) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
          return `<span class="bcs-date-box signed">${CAL_SVG} ${esc(fmt)}</span>`;
        }
        return `<span class="bcs-date-box">${CAL_SVG} Date Signed</span>`;
      });

      // 4. Replace [BRACKETED STUBS] with live values or clickable yellow highlights
      for (const token of state?.document?.stubs || []) {
        const val = String(liveStubValues[token] || '').trim();
        const rep = val
          ? `<span class="bcs-stub-filled" data-stub-token="${esc(token)}" title="${esc(token)}">${esc(val)}</span>`
          : `<span class="bcs-stub-unfilled" data-stub-token="${esc(token)}" title="Fill in the margin">${esc(token)}</span>`;
        out = out.split(esc(token)).join(rep);
      }
      return out;
    }

    function syncInlineStubSpans(token) {
      const val = String(liveStubValues[token] || '').trim();
      containerEl.querySelectorAll(`[data-stub-token]`).forEach((sp) => {
        if (sp.dataset.stubToken !== token) return;
        sp.textContent = val || token;
        sp.className = val ? 'bcs-stub-filled' : 'bcs-stub-unfilled';
      });
    }

    function groupThreads() {
      const comments = state?.comments || [];
      const roots = comments.filter((c) => !c.parent_id);
      const repliesByParent = new Map();
      for (const c of comments) {
        if (c.parent_id) {
          const list = repliesByParent.get(c.parent_id) || [];
          list.push(c);
          repliesByParent.set(c.parent_id, list);
        }
      }
      const bySection = new Map();
      for (const r of roots) {
        const sec = Number(r.section_index || 0);
        const arr = bySection.get(sec) || [];
        arr.push({ ...r, replies: repliesByParent.get(r.id) || [] });
        bySection.set(sec, arr);
      }
      return { roots, bySection };
    }

    function positionMarginCards() {
      if (isMobileView()) return;
      const stage = q('[data-bcs-stage]');
      const rail = q('[data-bcs-margin-rail]');
      const paper = q('[data-bcs-paper]');
      if (!stage || !rail || !paper || editMode) return;
      const cards = Array.from(rail.querySelectorAll('.bcs-margin-card'));
      if (!cards.length) {
        rail.style.minHeight = '120px';
        return;
      }
      const stageRect = stage.getBoundingClientRect();
      const positioned = cards.map((card) => {
        const lineIdx = Number(card.dataset.lineIdx || 0);
        const anchor = q(`[data-bcs-paper-body] [data-bcs-line="${lineIdx}"]`);
        const anchorTop = anchor
          ? Math.max(0, Math.round(anchor.getBoundingClientRect().top - stageRect.top))
          : 0;
        return { card, anchorTop };
      });
      positioned.sort((a, b) => a.anchorTop - b.anchorTop);

      let cursorY = 0;
      for (const item of positioned) {
        const top = Math.max(item.anchorTop, cursorY);
        item.card.style.top = `${top}px`;
        cursorY = top + item.card.offsetHeight + 10;
      }
      rail.style.minHeight = `${Math.max(paper.offsetHeight, cursorY + 20)}px`;
    }

    function buildStubCardEl(token, lineIdx, mobile) {
      const val = String(liveStubValues[token] || '').trim();
      const isFilled = Boolean(val);
      const disabled = state.document.status === 'completed' || state.document.status === 'voided';
      const lbl = token.slice(1, -1);
      const card = document.createElement('div');
      card.className = `bcs-margin-card stub-card ${isFilled ? 'stub-done' : ''} ${mobile ? 'bcs-mobile-break' : ''}`;
      card.dataset.lineIdx = String(lineIdx);
      card.dataset.stubCard = token;
      card.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
          <span style="font-size:10.5px;font-weight:700;color:${isFilled ? '#047857' : '#1d4ed8'};">
            ${isFilled ? '✓ Detail Filled' : '✎ Required Detail'}
          </span>
        </div>
        <div style="font-size:11px;font-weight:600;color:#334155;margin-bottom:4px;">${esc(lbl)}</div>
        <form data-bcs-stub-inline-form="${esc(token)}" style="display:flex;gap:5px;align-items:center;">
          <input type="text" data-bcs-stub="${esc(token)}" value="${esc(liveStubValues[token] || '')}" placeholder="Enter ${esc(lbl.toLowerCase())}…" ${disabled ? 'disabled' : ''} />
          ${disabled ? '' : '<button type="submit" class="btn btn-sm btn-primary" style="font-size:10.5px;padding:4px 8px;flex-shrink:0;">Save</button>'}
        </form>
      `;
      return card;
    }

    function buildThreadCardEl(t, idx, mobile) {
      const isCollapsed = collapsedNotes.has(t.id);
      const card = document.createElement('div');
      card.className = `bcs-margin-card ${t.status === 'resolved' ? 'resolved' : ''} ${isCollapsed ? 'collapsed' : ''} ${
        activeLineIndex === idx ? 'is-active' : ''
      } ${mobile ? 'bcs-mobile-break' : ''}`;
      card.id = `bcs-note-${t.id}`;
      card.dataset.lineIdx = String(idx);
      card.dataset.noteId = String(t.id);
      const dt = t.created_at ? new Date(t.created_at + 'Z').toLocaleDateString('en-US') : '';
      const replyCount = (t.replies || []).length;

      if (isCollapsed) {
        card.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span style="font-size:11px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              ${t.status === 'resolved' ? '✓' : '💬'} ${esc(t.author_name)}: ${esc(t.body.slice(0, 38))}
            </span>
            <button type="button" class="btn btn-sm" style="font-size:10px;padding:1px 6px;" data-bcs-toggle-note="${t.id}">Expand</button>
          </div>
        `;
      } else {
        const isLocked = state.document.status === 'completed';
        const resBtn = !isLocked
          ? `<button type="button" class="btn btn-sm" style="font-size:10.5px;padding:2px 7px;" data-bcs-resolve="${t.id}" data-next-status="${
              t.status === 'resolved' ? 'open' : 'resolved'
            }">${t.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>`
          : '';
        const delBtn = !isLocked
          ? `<button type="button" class="btn btn-sm" style="font-size:10.5px;padding:2px 6px;color:#b91c1c;" data-bcs-del-note="${t.id}" title="Delete comment">✕</button>`
          : '';
        const repliesHtml = (t.replies || [])
          .map((rep) => {
            const rdt = rep.created_at ? new Date(rep.created_at + 'Z').toLocaleDateString('en-US') : '';
            const rDel = !isLocked
              ? `<button type="button" style="border:0;background:none;color:#94a3b8;cursor:pointer;font-size:11px;padding:0 3px;" data-bcs-del-note="${rep.id}" title="Delete reply">✕</button>`
              : '';
            return `<div class="bcs-margin-reply"><div style="display:flex;justify-content:space-between;gap:4px;"><span>${esc(rep.body)}</span>${rDel}</div><div style="font-size:10.5px;color:#64748b;margin-top:2px;"><strong>${esc(rep.author_name)}</strong> (${esc(rep.author_role)}) · ${esc(rdt)}</div></div>`;
          })
          .join('');
        card.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:4px;">
            <span style="font-size:10.5px;color:#64748b;"><strong>${esc(t.author_name)}</strong> · ${esc(dt)}${replyCount ? ` · ${replyCount}r` : ''}</span>
            <div style="display:flex;gap:3px;">
              ${resBtn}
              ${delBtn}
              <button type="button" class="btn btn-sm" style="font-size:10.5px;padding:1px 6px;" data-bcs-toggle-note="${t.id}" title="Collapse note">−</button>
            </div>
          </div>
          <div style="font-weight:500;">${esc(t.body)}</div>
          ${repliesHtml}
          ${
            t.status === 'open'
              ? `<form data-bcs-reply-form="${t.id}" style="margin-top:6px;">
                  <textarea rows="2" placeholder="Reply…" required></textarea>
                  <div style="display:flex;justify-content:flex-end;"><button type="submit" class="btn btn-sm btn-primary" style="font-size:10.5px;padding:2px 9px;">Reply</button></div>
                </form>`
              : ''
          }
        `;
      }
      return card;
    }

    function buildComposerCardEl(idx, mobile) {
      const comp = document.createElement('div');
      comp.className = `bcs-margin-card is-active ${mobile ? 'bcs-mobile-break' : ''}`;
      comp.dataset.lineIdx = String(idx);
      comp.innerHTML = `
        <div style="font-weight:700;font-size:11.5px;margin-bottom:4px;color:#b45309;">New Review Note</div>
        <form data-bcs-new-note="${idx}">
          <textarea rows="3" placeholder="Add a comment or requested change for this line…" required></textarea>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="btn btn-sm" data-bcs-cancel-inline style="font-size:10.5px;padding:2px 8px;">Cancel</button>
            <button type="submit" class="btn btn-sm btn-primary" style="font-size:10.5px;padding:2px 9px;">Post</button>
          </div>
        </form>
      `;
      return comp;
    }

    function renderMarginRail() {
      const rail = q('[data-bcs-margin-rail]');
      if (!rail) return;
      if (isMobileView()) {
        rail.innerHTML = '';
        return;
      }
      const { roots, bySection } = groupThreads();
      if (!initializedCollapsed && roots.length) {
        roots.forEach((r) => {
          if (r.status === 'resolved') collapsedNotes.add(r.id);
        });
        initializedCollapsed = true;
      }

      const stubsByLine = new Map();
      for (const [token, lineIdx] of stubAnchorByToken.entries()) {
        const arr = stubsByLine.get(lineIdx) || [];
        arr.push(token);
        stubsByLine.set(lineIdx, arr);
      }

      rail.innerHTML = '';
      const hasAny = roots.length > 0 || activeComposerIndex !== null || stubAnchorByToken.size > 0;
      rail.classList.toggle('bcs-margin-empty', !hasAny);
      if (!hasAny) {
        rail.innerHTML =
          '<div class="bcs-margin-hint"><strong>Review Margin</strong><br/>Click any line on the contract to add a note right beside it — just like Microsoft Word Review.</div>';
        rail.style.minHeight = '120px';
        return;
      }

      const sectionKeys = Array.from(
        new Set([
          ...bySection.keys(),
          ...stubsByLine.keys(),
          ...(activeComposerIndex !== null ? [activeComposerIndex] : []),
        ])
      ).sort((a, b) => a - b);

      for (const idx of sectionKeys) {
        for (const token of stubsByLine.get(idx) || []) {
          rail.appendChild(buildStubCardEl(token, idx, false));
        }
        for (const t of bySection.get(idx) || []) {
          rail.appendChild(buildThreadCardEl(t, idx, false));
        }
        if (activeComposerIndex === idx) {
          rail.appendChild(buildComposerCardEl(idx, false));
        }
      }

      requestAnimationFrame(positionMarginCards);
    }

    function renderPaper() {
      const bodyEl = q('[data-bcs-paper-body]');
      const cleanedMd = String(state.document.content_md || '').replace(/<!--\s*contract-signers:[\s\S]*?-->/gi, '').trim();
      const rawHtml =
        window.marked && window.DOMPurify
          ? window.DOMPurify.sanitize(window.marked.parse(cleanedMd))
          : `<p style="white-space:pre-wrap;">${esc(cleanedMd)}</p>`;
      bodyEl.innerHTML = applyStubsToHtml(rawHtml);

      const { roots, bySection } = groupThreads();
      if (!initializedCollapsed && roots.length) {
        roots.forEach((r) => {
          if (r.status === 'resolved') collapsedNotes.add(r.id);
        });
        initializedCollapsed = true;
      }

      const mobile = isMobileView();
      stubAnchorByToken = new Map();
      const allStubs = state.document.stubs || [];
      const blocks = Array.from(bodyEl.querySelectorAll('h1, h2, h3, p, li, tr'));

      blocks.forEach((el, idx) => {
        const text = (el.textContent || '').trim();
        if (!text) return;
        const threads = bySection.get(idx) || [];
        el.dataset.bcsLine = String(idx);
        el.classList.add('bcs-commentable');
        if (threads.some((t) => t.status === 'open')) el.classList.add('has-notes');
        if (activeLineIndex === idx) el.classList.add('is-active');

        // Map any bracketed stubs that first appear on this line
        const lineStubs = [];
        el.querySelectorAll('[data-stub-token]').forEach((sp) => {
          const tok = sp.dataset.stubToken;
          if (tok && !stubAnchorByToken.has(tok)) {
            stubAnchorByToken.set(tok, idx);
            lineStubs.push(tok);
          }
        });

        const trig = document.createElement('button');
        trig.type = 'button';
        trig.className = 'bcs-line-trigger';
        trig.textContent = '+ Note';
        const openAt = (ev) => {
          if (ev.target.closest('.bcs-mobile-break')) return;
          const stubHit = ev.target.closest('[data-stub-token]');
          if (stubHit) {
            ev.stopPropagation();
            const tok = stubHit.dataset.stubToken;
            const inp = Array.from(containerEl.querySelectorAll('input[data-bcs-stub]')).find((i) => i.dataset.bcsStub === tok);
            if (inp) {
              inp.focus();
              inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
            return;
          }
          ev.stopPropagation();
          activeLineIndex = idx;
          activeComposerIndex = idx;
          activeComposerExcerpt = text.replace(/\+ Note$/, '').trim().slice(0, 180);
          renderPaper();
          const ta = containerEl.querySelector(`[data-bcs-new-note="${idx}"] textarea`);
          if (ta) {
            ta.focus();
            ta.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        };
        trig.addEventListener('click', openAt);
        el.appendChild(trig);
        el.addEventListener('click', openAt);

        if (mobile) {
          const showComp = activeComposerIndex === idx;
          if (lineStubs.length || threads.length || showComp) {
            const frag = document.createDocumentFragment();
            lineStubs.forEach((tok) => frag.appendChild(buildStubCardEl(tok, idx, true)));
            threads.forEach((t) => frag.appendChild(buildThreadCardEl(t, idx, true)));
            if (showComp) frag.appendChild(buildComposerCardEl(idx, true));
            if (el.tagName === 'TR') {
              const tbl = el.closest('table');
              if (tbl && tbl.parentNode) tbl.parentNode.insertBefore(frag, tbl.nextSibling);
            } else if (el.parentNode) {
              el.parentNode.insertBefore(frag, el.nextSibling);
            }
          }
        }
      });

      // Fallback anchor any stub not matched inside blocks to line 0
      for (const tok of allStubs) {
        if (!stubAnchorByToken.has(tok)) stubAnchorByToken.set(tok, 0);
      }

      renderMarginRail();
    }

    function renderGate() {
      const { roots } = groupThreads();
      const openNotes = roots.filter((r) => r.status === 'open').length;
      const unfilled = (state.document.stubs || []).filter((t) => !String(liveStubValues[t] || '').trim());
      const canSign = openNotes === 0 && unfilled.length === 0;
      q('[data-bcs-gate]').innerHTML = `
        <div style="margin-bottom:5px;"><span class="badge ${canSign ? 'badge-live' : 'badge-pending'}">${canSign ? '✓ Ready to Sign' : 'Action Needed Before Signing'}</span></div>
        <div style="margin-bottom:3px;">${openNotes === 0 ? '✓ All line notes resolved' : `⚠ <strong>${openNotes}</strong> open line note${openNotes === 1 ? '' : 's'}`}</div>
        <div>${unfilled.length === 0 ? '✓ All bracketed details filled' : `⚠ <strong>${unfilled.length}</strong> bracketed blank${unfilled.length === 1 ? '' : 's'} left`}</div>
      `;
      const signBtn = q('[data-bcs-sign-now]');
      if (signBtn && !isActingAdmin()) {
        signBtn.disabled = !canSign;
        signBtn.title = canSign ? 'Sign this contract' : 'Resolve all review notes and fill all required details before signing';
      } else if (signBtn) {
        signBtn.disabled = false;
        signBtn.title = '';
      }
    }

    function renderSigners() {
      const card = q('[data-bcs-signers-card]');
      if (!isActingAdmin()) {
        card.classList.add('hidden');
        return;
      }
      card.classList.remove('hidden');
      const cntEl = q('[data-bcs-signers-count]');
      if (cntEl) cntEl.textContent = String(draftSigners.length);
      const isDraft = state.document.status === 'draft';
      q('[data-bcs-add-signer]').classList.toggle('hidden', !isDraft);
      q('[data-bcs-save-signers]').classList.toggle('hidden', !isDraft);
      q('[data-bcs-signers-wrap]').innerHTML = draftSigners
        .map((s, idx) =>
          isDraft
            ? `<div class="bcs-signer-box" data-signer-idx="${idx}">
                <input type="text" data-sf="name" value="${esc(s.name)}" placeholder="Full Name" />
                <input type="email" data-sf="email" value="${esc(s.email)}" placeholder="Email" />
                <input type="text" data-sf="signer_key" value="${esc(s.signer_key)}" placeholder="Key (client)" />
                <input type="text" data-sf="role_label" value="${esc(s.role_label)}" placeholder="Title / Role" />
              </div>`
            : `<div class="bcs-note-item"><strong>${esc(s.name)}</strong> <span class="muted">(${esc(s.status)})</span><div class="muted" style="font-size:0.74rem;">${esc(s.email || '—')}</div></div>`
        )
        .join('');
    }

    function renderNotesList() {
      const { roots } = groupThreads();
      const openRoots = roots.filter((r) => r.status === 'open');
      const listEl = q('[data-bcs-notes-list]');
      if (!openRoots.length) {
        listEl.innerHTML = '';
        return;
      }
      listEl.innerHTML =
        '<div class="muted" style="font-size:0.72rem;font-weight:600;margin-bottom:5px;text-transform:uppercase;letter-spacing:0.04em;">Open Review Notes</div>' +
        openRoots
          .map((c) => {
            const reps = (state.comments || []).filter((x) => x.parent_id === c.id).length;
            return `<div class="bcs-note-item" data-bcs-jump="${c.id}" style="cursor:pointer;padding:6px 8px;margin-bottom:6px;">
              <div style="font-size:0.78rem;margin-bottom:2px;">${esc(c.body.slice(0, 90))}${c.body.length > 90 ? '…' : ''}</div>
              <div class="muted" style="font-size:0.7rem;">${esc(c.author_name)}${reps ? ` · ${reps} repl${reps === 1 ? 'y' : 'ies'}` : ''} · <strong>Jump →</strong></div>
            </div>`;
          })
          .join('');
    }

    function renderInvoicesAndRevisions() {
      const invs = state.invoices || [];
      const invCard = q('[data-bcs-invoices-card]');
      if (invCard) invCard.classList.toggle('hidden', !isActingAdmin() && invs.length === 0);
      const invCnt = q('[data-bcs-invoices-count]');
      if (invCnt) invCnt.textContent = String(invs.length);
      q('[data-bcs-invoices-list]').innerHTML = invs.length
        ? invs
            .map(
              (inv) => `<div class="bcs-note-item">
                <div style="display:flex;justify-content:space-between;"><strong class="bcs-mono">${esc(inv.invoice_number || inv.stripe_invoice_id)}</strong><strong class="bcs-mono">${esc(fmtCentsUsd(inv.amount_cents))}</strong></div>
                <div class="muted" style="font-size:0.74rem;margin:3px 0 6px;">${esc(inv.description)} · ${esc(String(inv.status || '').toUpperCase())}</div>
                <div style="display:flex;gap:6px;">
                  ${inv.hosted_invoice_url ? `<a href="${esc(inv.hosted_invoice_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Pay ↗</a>` : ''}
                  ${inv.invoice_pdf ? `<a href="${esc(inv.project_slug && inv.stripe_invoice_id ? `/api/portal/projects/${encodeURIComponent(inv.project_slug)}/billing/invoices/${encodeURIComponent(inv.stripe_invoice_id)}/pdf` : inv.invoice_pdf)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>` : ''}
                </div>
              </div>`
            )
            .join('')
        : '<p class="muted" style="margin:0;font-size:0.8rem;">No Stripe invoices attached yet.</p>';

      const revCard = q('[data-bcs-revisions-card]');
      const revs = state.revisions || [];
      const revCnt = q('[data-bcs-revisions-count]');
      if (revCnt) revCnt.textContent = String(revs.length);
      if (!isActingAdmin() || !revs.length) {
        revCard.classList.add('hidden');
        return;
      }
      revCard.classList.remove('hidden');
      q('[data-bcs-revisions-list]').innerHTML = revs
        .slice(0, 8)
        .map(
          (r) => `<div style="display:flex;justify-content:space-between;align-items:center;gap:6px;padding:4px 0;border-bottom:1px solid var(--border);">
            <span><strong>v${r.version_number}</strong> · <span class="muted">${esc(r.edited_by || 'system')}</span></span>
            ${state.document.status === 'draft' ? `<button type="button" class="btn btn-sm" style="font-size:11px;padding:2px 7px;" data-bcs-restore="${r.id}">Restore</button>` : ''}
          </div>`
        )
        .join('');
    }

    function renderCertificate() {
      const certEl = q('[data-bcs-cert-sheet]');
      if (!certEl) return;
      const doc = state.document;
      const isLocked = doc.status === 'pending' || doc.status === 'completed';
      if (!isLocked) {
        certEl.classList.add('hidden');
        certEl.innerHTML = '';
        return;
      }
      certEl.classList.remove('hidden');
      const isCompleted = doc.status === 'completed';
      const signers = state.signers || [];
      const events = state.events || [];

      const signerRows = signers
        .map((s) => {
          const isSigned = s.status === 'signed';
          const badge = isSigned
            ? '<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#dcfce7;color:#065f46;font-weight:700;font-size:10.5px;">✓ SIGNED</span>'
            : `<span style="display:inline-block;padding:2px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-weight:700;font-size:10.5px;">${esc(String(s.status || 'pending').toUpperCase())}</span>`;
          const shaBlock = isSigned && s.signature_sha256
            ? `<div style="margin-top:5px;"><div class="bcs-cert-label">Signature SHA-256</div><code class="bcs-cert-hash">${esc(s.signature_sha256)}</code></div>`
            : '<div style="margin-top:4px;font-size:11px;color:#64748b;font-style:italic;">Cryptographic signature SHA-256 will be generated upon signing.</div>';
          return `<div style="padding:10px 12px;border:1px solid #cbd5e1;border-radius:6px;margin-bottom:8px;background:#ffffff;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div><strong>${esc(s.signed_name || s.name)}</strong>${s.role_label ? ` <span style="color:#64748b;">· ${esc(s.role_label)}</span>` : ''}</div>
              ${badge}
            </div>
            <div style="font-size:11px;color:#475569;margin-top:3px;">
              ${s.email ? `${esc(s.email)}` : ''}${isSigned && s.signed_at ? ` · Signed ${esc(s.signed_at)} UTC` : ''}${isSigned && s.signed_ip ? ` · IP ${esc(s.signed_ip)}` : ''}
            </div>
            ${shaBlock}
          </div>`;
        })
        .join('');

      const eventRows = events.length
        ? events
            .slice(-12)
            .map(
              (ev) => `<div style="display:flex;justify-content:space-between;gap:8px;padding:4px 0;border-bottom:1px solid #e2e8f0;font-size:11px;">
                <span><strong>${esc(String(ev.event_type || '').replace(/_/g, ' '))}</strong> · ${esc(ev.actor || 'system')}${ev.ip ? ` <span style="color:#64748b;">(${esc(ev.ip)})</span>` : ''}</span>
                <span style="color:#64748b;white-space:nowrap;">${esc(ev.created_at || '')} UTC</span>
              </div>`
            )
            .join('')
        : '<div style="font-size:11px;color:#64748b;">No audit events recorded yet.</div>';

      certEl.innerHTML = `
        <div class="bcs-paper-top-bar"></div>
        <div class="bcs-cert-body">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding-bottom:12px;border-bottom:1.5px solid #0b1120;">
            <div>
              <div style="font-size:10px;font-weight:700;letter-spacing:0.1em;color:#b45309;text-transform:uppercase;">ESIGN &amp; UETA Electronic Record</div>
              <div style="font-size:16px;font-weight:700;color:#0b1120;margin-top:2px;">Certificate of Execution &amp; Cryptographic Audit</div>
            </div>
            <div style="text-align:right;">
              <span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:10.5px;font-weight:700;background:${isCompleted ? '#dcfce7' : '#fef3c7'};color:${isCompleted ? '#065f46' : '#92400e'};">
                ${isCompleted ? '✓ FULLY EXECUTED & SEALED' : 'LOCKED · SIGNING IN PROGRESS'}
              </span>
              <div style="font-size:10.5px;color:#64748b;margin-top:4px;">${esc(doc.doc_key)}${doc.completed_at ? ` · Completed ${esc(doc.completed_at)} UTC` : doc.sent_at ? ` · Locked ${esc(doc.sent_at)} UTC` : ''}</div>
            </div>
          </div>

          <div class="bcs-cert-grid">
            <div class="bcs-cert-box">
              <div class="bcs-cert-label">Locked Contract Content SHA-256</div>
              <code class="bcs-cert-hash">${esc(doc.content_sha256 || 'Not yet hashed')}</code>
            </div>
            <div class="bcs-cert-box">
              <div class="bcs-cert-label">Final Executed PDF SHA-256</div>
              <code class="bcs-cert-hash">${esc(doc.final_pdf_sha256 || (isCompleted ? 'Unavailable' : 'Generated once all parties sign'))}</code>
            </div>
          </div>

          <div style="margin-bottom:16px;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <strong style="font-size:12.5px;color:#0b1120;">Party Signatures &amp; Cryptographic Hashes</strong>
              <a href="/verify" target="_blank" rel="noopener noreferrer" style="font-size:11px;font-weight:600;color:#2563eb;text-decoration:none;">Verify PDF Integrity ↗</a>
            </div>
            ${signerRows}
          </div>

          <div>
            <strong style="font-size:12.5px;color:#0b1120;display:block;margin-bottom:6px;">Audit Trail</strong>
            <div style="padding:8px 12px;border:1px solid #e2e8f0;border-radius:6px;background:#f8fafc;">
              ${eventRows}
            </div>
          </div>
        </div>
      `;
    }

    function syncUi() {
      const doc = state.document;
      if (!embedded) document.title = `${doc.doc_key} — ${doc.title} | Brivoson`;
      q('[data-bcs-key]').textContent = doc.doc_key;
      q('[data-bcs-title]').textContent = doc.title;
      q('[data-bcs-paper-key]').textContent = doc.doc_key;
      q('[data-bcs-paper-status]').textContent = String(doc.status || 'draft').toUpperCase();
      const st = q('[data-bcs-status]');
      st.textContent = String(doc.status || 'draft').toUpperCase();
      st.className = `badge ${doc.status === 'completed' ? 'badge-live' : 'badge-pending'}`;
      q('[data-bcs-pdf]').href = `/api/contracts/${encodeURIComponent(doc.doc_key)}/pdf`;

      const adminMode = isActingAdmin();
      const isDraft = doc.status === 'draft';
      const isPending = doc.status === 'pending';
      const isVoided = doc.status === 'voided';

      // Admin preview toggle button + banner
      const viewAsBtn = q('[data-bcs-view-as]');
      const custBanner = q('[data-bcs-customer-banner]');
      if (state.is_admin) {
        viewAsBtn.classList.remove('hidden');
        viewAsBtn.textContent = viewAsCustomer ? '← Admin View' : '👁 View as Customer';
        custBanner.classList.toggle('hidden', !viewAsCustomer);
      } else {
        viewAsBtn.classList.add('hidden');
        custBanner.classList.add('hidden');
      }

      if (!adminMode && editMode) editMode = false;

      const modeBtn = q('[data-bcs-mode]');
      modeBtn.classList.toggle('hidden', !(adminMode && isDraft));
      modeBtn.textContent = editMode ? 'Branded Preview' : 'Edit Markdown';

      const visBtn = q('[data-bcs-vis]');
      visBtn.classList.toggle('hidden', !adminMode);
      if (adminMode) visBtn.textContent = doc.client_visible ? 'Visible (Hide)' : 'Hidden (Show)';

      // Sign Contract: visible to both admins & customers on draft/pending
      q('[data-bcs-sign-now]').classList.toggle('hidden', !(isDraft || isPending));

      // Admin-only actions
      q('[data-bcs-send]').classList.toggle('hidden', !(adminMode && isDraft));
      q('[data-bcs-remind]').classList.toggle('hidden', !(adminMode && isPending));
      q('[data-bcs-reopen]').classList.toggle('hidden', !(adminMode && (isPending || isVoided)));
      q('[data-bcs-delete]').classList.toggle('hidden', !(adminMode && (isDraft || isVoided)));
      q('[data-bcs-billing-card]').classList.toggle('hidden', !adminMode);
      const fsBtn = q('[data-bcs-fullscreen]');
      if (fsBtn) fsBtn.classList.toggle('hidden', !adminMode);

      // Void / Reject: visible to admin on pending, or customer on pending
      const voidBtn = q('[data-bcs-void]');
      voidBtn.classList.toggle('hidden', !isPending);
      voidBtn.textContent = adminMode ? 'Void' : 'Reject Contract';

      if (state.is_admin) {
        q('[data-bcs-edit-title]').value = doc.title;
        q('[data-bcs-edit-task]').value = doc.source_task_key || '';
        q('[data-bcs-edit-md]').value = doc.content_md;
        q('[data-bcs-bill-total]').value = (doc.billing_total_cents / 100).toFixed(2);
        q('[data-bcs-bill-pct]').value = String(doc.billing_deposit_pct ?? 50);
        q('[data-bcs-bill-monthly]').value = (doc.billing_monthly_cents / 100).toFixed(2);
        q('[data-bcs-bill-auto]').checked = Boolean(doc.billing_auto_invoice);
      }

      q('[data-bcs-stage]').classList.toggle('hidden', editMode);
      q('[data-bcs-editor]').classList.toggle('hidden', !editMode);

      renderGate();
      renderPaper();
      renderCertificate();
      renderNotesList();
      renderSigners();
      renderInvoicesAndRevisions();
    }

    async function load() {
      state = await api(`/api/contracts/${encodeURIComponent(docKey)}`);
      liveStubValues = { ...(state.document?.stub_values || {}) };
      draftSigners = (state.signers || []).map((s) => ({ ...s }));
      syncUi();
    }

    load().catch((err) => showBanner(err.message, true));

    if (onBack) {
      q('[data-bcs-back]')?.addEventListener('click', onBack);
    }

    q('[data-bcs-delete]')?.addEventListener('click', async () => {
      const ok = await confirmModal({
        title: 'Delete Draft Contract',
        message: `Permanently delete draft ${docKey}? This cannot be undone.`,
        confirmLabel: 'Delete Draft',
        danger: true,
      });
      if (!ok) return;
      clearBanner();
      try {
        await api(`/api/portal/admin/documents/${encodeURIComponent(docKey)}`, { method: 'DELETE' });
        if (onDeleted) onDeleted();
        else window.location.href = '/portal/admin/documents';
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-view-as]')?.addEventListener('click', () => {
      viewAsCustomer = !viewAsCustomer;
      syncUi();
    });
    q('[data-bcs-exit-customer]')?.addEventListener('click', () => {
      viewAsCustomer = false;
      syncUi();
    });

    q('[data-bcs-void]')?.addEventListener('click', async () => {
      const adminMode = isActingAdmin();
      const ok = await confirmModal({
        title: adminMode ? 'Void Contract' : 'Reject Contract',
        message: adminMode
          ? 'Void this pending contract? All signing links will be invalidated. You can reopen it as a draft afterward.'
          : 'Reject and void this contract? Brivoson will be notified so they can revise and reopen it for you.',
        confirmLabel: adminMode ? 'Void Contract' : 'Reject Contract',
        danger: true,
      });
      if (!ok) return;
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/void`, { method: 'POST', body: JSON.stringify({}) });
        showBanner(adminMode ? 'Contract voided. Click "Reopen Draft" whenever you want to edit it again.' : 'Contract rejected and voided. Brivoson has been notified.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-reopen]')?.addEventListener('click', async () => {
      const ok = await confirmModal({
        title: 'Reopen Contract for Editing',
        message: 'Unlock this contract back to Draft so you can edit it? Any existing signing links or partial signatures will be cleared.',
        confirmLabel: 'Reopen Draft',
      });
      if (!ok) return;
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/reopen`, { method: 'POST', body: JSON.stringify({}) });
        showBanner('Contract reopened as an editable Draft.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-mode]').addEventListener('click', () => {
      editMode = !editMode;
      syncUi();
    });
    q('[data-bcs-cancel-edit]').addEventListener('click', () => {
      editMode = false;
      syncUi();
    });

    containerEl.querySelectorAll('[data-bcs-insert]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ta = q('[data-bcs-edit-md]');
        const tok = btn.dataset.bcsInsert;
        const start = ta.selectionStart ?? ta.value.length;
        ta.value = ta.value.slice(0, start) + tok + ta.value.slice(ta.selectionEnd ?? start);
        ta.focus();
      });
    });

    q('[data-bcs-save-md]').addEventListener('click', async () => {
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: q('[data-bcs-edit-title]').value.trim(),
            source_task_key: q('[data-bcs-edit-task]').value.trim(),
            content_md: q('[data-bcs-edit-md]').value,
          }),
        });
        editMode = false;
        showBanner('Saved contract Markdown.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-vis]').addEventListener('click', async () => {
      clearBanner();
      try {
        const nextVis = !state.document.client_visible;
        await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
          method: 'PATCH',
          body: JSON.stringify({ client_visible: nextVis }),
        });
        showBanner(nextVis ? 'Contract is now visible to customer.' : 'Contract is now hidden from customer.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-sign-now]').addEventListener('click', async () => {
      clearBanner();
      try {
        const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/sign-url`, {
          method: 'POST',
          body: JSON.stringify({ as_customer: !isActingAdmin() }),
        });
        if (res.signing_path) window.open(res.signing_path, '_blank', 'noopener,noreferrer');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-send]').addEventListener('click', async () => {
      clearBanner();
      try {
        await api(`/api/portal/admin/documents/${state.document.id}/send`, { method: 'POST' });
        showBanner('Signing links sent!');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-remind]').addEventListener('click', async () => {
      clearBanner();
      try {
        await api(`/api/portal/admin/documents/${state.document.id}/remind`, { method: 'POST' });
        showBanner('Reminder emails sent to pending signers.');
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-add-signer]').addEventListener('click', () => {
      draftSigners.push({ name: '', email: '', signer_key: `signer-${draftSigners.length + 1}`, role_label: '' });
      renderSigners();
    });

    q('[data-bcs-signers-wrap]').addEventListener('input', (e) => {
      const box = e.target.closest('[data-signer-idx]');
      const field = e.target.dataset.sf;
      if (!box || !field) return;
      draftSigners[Number(box.dataset.signerIdx)][field] = e.target.value;
    });

    q('[data-bcs-save-signers]').addEventListener('click', async () => {
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
          method: 'PATCH',
          body: JSON.stringify({ signers: draftSigners }),
        });
        showBanner('Saved signers.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    const toggleToolsBtn = q('[data-bcs-toggle-tools]');
    toggleToolsBtn?.addEventListener('click', () => {
      const bodyWrap = q('[data-bcs-body]');
      const hidden = bodyWrap.classList.toggle('bcs-tools-hidden');
      toggleToolsBtn.textContent = hidden ? 'Show Tools' : 'Hide Tools';
      requestAnimationFrame(positionMarginCards);
    });
    window.addEventListener('resize', () => {
      const nowMobile = isMobileView();
      if (nowMobile !== lastWasMobile) {
        lastWasMobile = nowMobile;
        if (state) renderPaper();
      } else {
        requestAnimationFrame(positionMarginCards);
      }
    });

    const stageEl = q('[data-bcs-stage]');
    stageEl.addEventListener('input', (e) => {
      const inp = e.target.closest('input[data-bcs-stub]');
      if (!inp) return;
      const tok = inp.dataset.bcsStub;
      liveStubValues[tok] = inp.value;
      syncInlineStubSpans(tok);
      const card = inp.closest('.bcs-margin-card.stub-card');
      if (card) card.classList.toggle('stub-done', Boolean(inp.value.trim()));
      renderGate();
    });

    stageEl.addEventListener('click', async (e) => {
      if (e.target.closest('[data-bcs-cancel-inline]')) {
        e.stopPropagation();
        activeComposerIndex = null;
        renderPaper();
        return;
      }
      const toggleBtn = e.target.closest('[data-bcs-toggle-note]');
      if (toggleBtn) {
        e.stopPropagation();
        const id = Number(toggleBtn.dataset.bcsToggleNote);
        if (collapsedNotes.has(id)) collapsedNotes.delete(id);
        else collapsedNotes.add(id);
        if (isMobileView()) renderPaper();
        else renderMarginRail();
        return;
      }
      const delBtn = e.target.closest('[data-bcs-del-note]');
      if (delBtn) {
        e.stopPropagation();
        const id = Number(delBtn.dataset.bcsDelNote);
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}/comments/${id}`, { method: 'DELETE' });
          collapsedNotes.delete(id);
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
        return;
      }
      const resBtn = e.target.closest('[data-bcs-resolve]');
      if (resBtn) {
        e.stopPropagation();
        const id = Number(resBtn.dataset.bcsResolve);
        const nextSt = resBtn.dataset.nextStatus;
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}/comments/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: nextSt }),
          });
          if (nextSt === 'resolved') collapsedNotes.add(id);
          else collapsedNotes.delete(id);
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
        return;
      }
      const card = e.target.closest('.bcs-margin-card[data-line-idx]');
      if (card && !e.target.closest('form, button, textarea, input')) {
        const lineIdx = Number(card.dataset.lineIdx);
        const noteId = Number(card.dataset.noteId || 0);
        if (noteId && collapsedNotes.has(noteId)) {
          collapsedNotes.delete(noteId);
          if (isMobileView()) renderPaper();
          else renderMarginRail();
        }
        activeLineIndex = lineIdx;
        containerEl.querySelectorAll('.bcs-commentable.is-active, .bcs-margin-card.is-active').forEach((n) => n.classList.remove('is-active'));
        card.classList.add('is-active');
        const anchor = q(`[data-bcs-paper-body] [data-bcs-line="${lineIdx}"]`);
        if (anchor) {
          anchor.classList.add('is-active');
          anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }
    });

    stageEl.addEventListener('submit', async (e) => {
      const stubForm = e.target.closest('[data-bcs-stub-inline-form]');
      if (stubForm) {
        e.preventDefault();
        clearBanner();
        let confirmReset = false;
        if (state.document.status === 'pending') {
          const ok = await confirmModal({
            title: 'Void Existing Signatures & Update Contract?',
            message:
              'Changing this detail will void the current pending contract, clear any signatures already collected, and require all parties to re-sign the updated contract. Do you wish to void and save this change now?',
            confirmLabel: 'Void & Save Change',
            danger: true,
          });
          if (!ok) return;
          confirmReset = true;
        }
        try {
          const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/stubs`, {
            method: 'PATCH',
            body: JSON.stringify({ stub_values: liveStubValues, confirm_reset: confirmReset }),
          });
          showBanner(
            res.reset_to_draft
              ? 'Saved updated detail. Previous signatures were cleared — all parties will need to re-sign.'
              : 'Saved required detail — preview & PDF updated!'
          );
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
        return;
      }
      const newForm = e.target.closest('[data-bcs-new-note]');
      if (newForm) {
        e.preventDefault();
        clearBanner();
        const body = newForm.querySelector('textarea').value.trim();
        if (!body) return;
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}/comments`, {
            method: 'POST',
            body: JSON.stringify({ section_index: Number(newForm.dataset.bcsNewNote), line_excerpt: activeComposerExcerpt, body }),
          });
          activeComposerIndex = null;
          showBanner('Added review note in margin.');
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
        return;
      }
      const repForm = e.target.closest('[data-bcs-reply-form]');
      if (repForm) {
        e.preventDefault();
        clearBanner();
        const body = repForm.querySelector('textarea').value.trim();
        if (!body) return;
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}/comments`, {
            method: 'POST',
            body: JSON.stringify({ parent_id: Number(repForm.dataset.bcsReplyForm), body }),
          });
          showBanner('Posted reply.');
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
      }
    });

    q('[data-bcs-notes-list]').addEventListener('click', (e) => {
      const item = e.target.closest('[data-bcs-jump]');
      if (!item) return;
      const noteId = Number(item.dataset.bcsJump);
      if (collapsedNotes.has(noteId)) collapsedNotes.delete(noteId);
      if (editMode) {
        editMode = false;
        syncUi();
      } else {
        renderMarginRail();
      }
      requestAnimationFrame(() => {
        const target = document.getElementById(`bcs-note-${noteId}`);
        if (target) {
          activeLineIndex = Number(target.dataset.lineIdx || 0);
          containerEl.querySelectorAll('.bcs-commentable.is-active, .bcs-margin-card.is-active').forEach((n) => n.classList.remove('is-active'));
          target.classList.add('is-active');
          const anchor = q(`[data-bcs-paper-body] [data-bcs-line="${activeLineIndex}"]`);
          if (anchor) anchor.classList.add('is-active');
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });

    q('[data-bcs-revisions-list]').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-bcs-restore]');
      if (!btn) return;
      clearBanner();
      try {
        await api(`/api/portal/admin/documents/${state.document.id}/revisions/${btn.dataset.bcsRestore}/restore`, { method: 'POST' });
        showBanner('Restored revision.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-billing-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            billing_total_cents: Math.round(Number(q('[data-bcs-bill-total]').value || 0) * 100),
            billing_deposit_pct: Number(q('[data-bcs-bill-pct]').value || 50),
            billing_monthly_cents: Math.round(Number(q('[data-bcs-bill-monthly]').value || 0) * 100),
            billing_auto_invoice: q('[data-bcs-bill-auto]').checked,
          }),
        });
        showBanner('Saved billing terms.');
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-gen-deposit]').addEventListener('click', async () => {
      clearBanner();
      try {
        const totalUsd = Number(q('[data-bcs-bill-total]').value || 0);
        const pct = Number(q('[data-bcs-bill-pct]').value || 50);
        const depUsd = Number(((totalUsd * pct) / 100).toFixed(2));
        if (depUsd <= 0) return showBanner('Set Total Build ($) > 0 for a deposit invoice.', true);
        const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/invoices`, {
          method: 'POST',
          body: JSON.stringify({ billing_kind: 'deposit', amount_usd: depUsd }),
        });
        showBanner(`Generated & attached Stripe invoice ${res.invoice?.invoice_number || ''}.`);
        await load();
      } catch (err) {
        showBanner(err.message, true);
      }
    });

    q('[data-bcs-gen-monthly]').addEventListener('click', async () => {
      clearBanner();
      try {
        const monthlyUsd = Number(q('[data-bcs-bill-monthly]').value || 0);
        if (monthlyUsd <= 0) return showBanner('Set Monthly AI Fee ($/mo) > 0 first.', true);
        const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/subscription`, {
          method: 'POST',
          body: JSON.stringify({ amount_usd: monthlyUsd, trial_days: 30, plan_name: 'Monthly AI Assistants Starter Plan' }),
        });
        q('[data-bcs-sub-url]').textContent = res.url;
        q('[data-bcs-sub-open]').href = res.url;
        q('[data-bcs-sub-box]').classList.remove('hidden');
        showBanner(`Created $${monthlyUsd.toFixed(2)}/mo checkout link (30-day free trial)!`);
      } catch (err) {
        showBanner(err.message, true);
      }
    });
  }

  global.BrivosonContractStudio = { mount };
})(window);

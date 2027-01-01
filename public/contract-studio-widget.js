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
        grid-template-columns: minmax(0, 1fr) 365px;
        min-height: 0;
      }
      @media (max-width: 1120px) {
        .bcs-body { grid-template-columns: 1fr; }
        .bcs-sidebar { border-left: 0 !important; border-top: 1px solid var(--border); }
      }
      .bcs-canvas {
        background: #1e293b;
        padding: 24px 18px 64px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 16px;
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
      .bcs-paper-sheet {
        width: 100%;
        max-width: 816px;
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
      .bcs-commentable.has-notes { background: rgba(245, 158, 11, 0.13); border-left: 3px solid #d97706; padding-left: 8px; }
      .bcs-line-trigger {
        display: none; position: absolute; right: -50px; top: 0;
        font-family: 'Plus Jakarta Sans', sans-serif; font-size: 11px; font-weight: 600;
        padding: 2px 7px; border-radius: 999px; border: 1px solid #d97706;
        background: #fffbeb; color: #b45309; cursor: pointer; white-space: nowrap;
      }
      .bcs-commentable:hover .bcs-line-trigger { display: inline-block; }
      .bcs-inline-thread {
        margin: 6px 0 12px 12px; padding: 10px 12px; border-radius: 8px;
        border: 1px solid #f59e0b; border-left: 4px solid #d97706;
        background: #fffbeb; color: #1e293b;
        font-family: 'Plus Jakarta Sans', Helvetica, Arial, sans-serif; font-size: 12.5px; line-height: 1.45;
      }
      .bcs-inline-thread.resolved { border-color: #cbd5e1; border-left-color: #10b981; background: #f8fafc; opacity: 0.85; }
      .bcs-inline-reply { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: #ffffff; border: 1px solid #e2e8f0; }
      .bcs-inline-thread textarea { width: 100%; margin: 6px 0; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; background: #ffffff; color: #0f172a; font-family: inherit; font-size: 12.5px; }
      .bcs-stub-unfilled { display: inline-block; padding: 0 4px; border-radius: 4px; background: #fef3c7; border: 1px dashed #d97706; color: #92400e; font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 12.5px; }
      .bcs-stub-filled { background: rgba(16, 185, 129, 0.14); border-bottom: 1.5px solid #059669; padding: 0 2px; border-radius: 2px; }
      .bcs-sidebar {
        border-left: 1px solid var(--border); background: var(--surface);
        padding: 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 14px;
      }
      .bcs-card { border: 1px solid var(--border); border-radius: 10px; padding: 12px; }
      .bcs-card h3 { margin: 0 0 8px; font-size: 0.88rem; }
      .bcs-note-item { border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; font-size: 0.82rem; }
      .bcs-note-item.resolved { opacity: 0.6; }
      .bcs-excerpt { font-size: 0.75rem; font-style: italic; padding: 4px 6px; border-left: 2px solid #d97706; background: rgba(217, 119, 6, 0.08); margin-bottom: 5px; border-radius: 3px; }
      .bcs-field { margin-bottom: 8px; }
      .bcs-field label { display: block; font-size: 0.75rem; font-weight: 600; margin-bottom: 3px; }
      .bcs-field input { width: 100%; font-size: 0.82rem; padding: 6px 8px; }
      .bcs-signer-box { border: 1px solid var(--border); border-radius: 8px; padding: 8px; margin-bottom: 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
      .bcs-signer-box input { font-size: 0.78rem; padding: 5px 7px; width: 100%; }
      .bcs-mono { font-family: 'JetBrains Mono', monospace; font-size: 0.78rem; }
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
            <button type="button" class="btn btn-sm hidden" data-bcs-mode>Edit Markdown</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-vis></button>
            <button type="button" class="btn btn-sm btn-primary hidden" data-bcs-sign-now>✍ Sign Contract</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-send>Send Links</button>
            <button type="button" class="btn btn-sm hidden" data-bcs-remind>Send Reminder</button>
            <a class="btn btn-sm" data-bcs-pdf href="#" target="_blank" rel="noopener noreferrer">PDF ↗</a>
            <button type="button" class="btn btn-sm btn-danger hidden" data-bcs-delete>Delete</button>
            ${embedded ? `<a class="btn btn-sm" href="/contracts/${encodeURIComponent(docKey)}" target="_blank" rel="noopener noreferrer">Full Screen ↗</a>` : ''}
          </div>
        </header>

        <div class="banner hidden" data-bcs-banner style="margin:0;border-radius:0;"></div>

        <div class="bcs-body">
          <main class="bcs-canvas">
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
            <div class="bcs-card">
              <h3>Signing Readiness</h3>
              <div data-bcs-gate style="font-size:0.82rem;">Checking…</div>
            </div>

            <div class="bcs-card hidden" data-bcs-stubs-card>
              <h3>Fill Required Details</h3>
              <p class="muted" style="margin:0 0 8px;font-size:0.76rem;">Complete all bracketed items below. Preview updates live as you type.</p>
              <form data-bcs-stubs-form>
                <div data-bcs-stubs-wrap></div>
                <button type="submit" class="btn btn-sm btn-primary" data-bcs-save-stubs style="width:100%;margin-top:6px;">Save Details</button>
              </form>
            </div>

            <div class="bcs-card">
              <h3>Line Notes (<span data-bcs-open-count>0</span> open)</h3>
              <p class="muted" style="margin:0 0 8px;font-size:0.76rem;">Click any line on the contract to add or reply right next to that line.</p>
              <div data-bcs-notes-list></div>
            </div>

            <div class="bcs-card hidden" data-bcs-signers-card>
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                <h3 style="margin:0;">Signers</h3>
                <button type="button" class="btn btn-sm hidden" data-bcs-add-signer>+ Add</button>
              </div>
              <div data-bcs-signers-wrap></div>
              <button type="button" class="btn btn-sm hidden" data-bcs-save-signers style="width:100%;">Save Signers</button>
            </div>

            <div class="bcs-card">
              <h3>Attached Invoices</h3>
              <div data-bcs-invoices-list></div>
            </div>

            <div class="bcs-card hidden" data-bcs-billing-card>
              <h3>Contract Invoicing (Stripe)</h3>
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
            </div>

            <div class="bcs-card hidden" data-bcs-revisions-card>
              <h3>Revisions</h3>
              <div data-bcs-revisions-list style="font-size:0.78rem;"></div>
            </div>
          </aside>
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

    let state = null;
    let editMode = false;
    let liveStubValues = {};
    let draftSigners = [];
    let activeComposerIndex = null;
    let activeComposerExcerpt = '';

    function applyStubsToHtml(html) {
      let out = html;
      for (const token of state?.document?.stubs || []) {
        const val = String(liveStubValues[token] || '').trim();
        const rep = val
          ? `<span class="bcs-stub-filled" title="${esc(token)}">${esc(val)}</span>`
          : `<span class="bcs-stub-unfilled" title="Fill in right sidebar">${esc(token)}</span>`;
        out = out.split(esc(token)).join(rep);
      }
      return out;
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

    function buildInlineThreadEl(idx, threads, showComposer) {
      const wrap = document.createElement('div');
      wrap.className = 'bcs-inline-wrap';
      for (const t of threads) {
        const box = document.createElement('div');
        box.className = `bcs-inline-thread ${t.status === 'resolved' ? 'resolved' : ''}`;
        box.id = `bcs-note-${t.id}`;
        const dt = t.created_at ? new Date(t.created_at + 'Z').toLocaleDateString('en-US') : '';
        const resBtn = state.is_admin
          ? `<button type="button" class="btn btn-sm" style="font-size:11px;padding:2px 8px;" data-bcs-resolve="${t.id}" data-next-status="${
              t.status === 'resolved' ? 'open' : 'resolved'
            }">${t.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>`
          : '';
        const repliesHtml = (t.replies || [])
          .map((rep) => {
            const rdt = rep.created_at ? new Date(rep.created_at + 'Z').toLocaleDateString('en-US') : '';
            return `<div class="bcs-inline-reply"><div>${esc(rep.body)}</div><div style="font-size:11px;color:#64748b;margin-top:2px;"><strong>${esc(rep.author_name)}</strong> (${esc(rep.author_role)}) · ${esc(rdt)}</div></div>`;
          })
          .join('');
        box.innerHTML = `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
            <span style="font-size:11px;color:#64748b;"><strong>${esc(t.author_name)}</strong> (${esc(t.author_role)}) · ${esc(dt)} ${t.status === 'resolved' ? '· ✓ Resolved' : '· Open'}</span>
            ${resBtn}
          </div>
          <div style="font-weight:500;">${esc(t.body)}</div>
          ${repliesHtml}
          ${
            t.status === 'open'
              ? `<form data-bcs-reply-form="${t.id}" style="margin-top:8px;">
                  <textarea rows="2" placeholder="Write a reply to this note…" required></textarea>
                  <div style="display:flex;justify-content:flex-end;"><button type="submit" class="btn btn-sm btn-primary" style="font-size:11px;padding:3px 10px;">Reply</button></div>
                </form>`
              : ''
          }
        `;
        wrap.appendChild(box);
      }
      if (showComposer) {
        const comp = document.createElement('div');
        comp.className = 'bcs-inline-thread';
        comp.innerHTML = `
          <div style="font-weight:700;font-size:12px;margin-bottom:4px;color:#b45309;">Add Note on This Line</div>
          <form data-bcs-new-note="${idx}">
            <textarea rows="2" placeholder="Explain what you'd like changed or clarified on this line…" required></textarea>
            <div style="display:flex;justify-content:flex-end;gap:6px;">
              <button type="button" class="btn btn-sm" data-bcs-cancel-inline style="font-size:11px;padding:3px 10px;">Cancel</button>
              <button type="submit" class="btn btn-sm btn-primary" style="font-size:11px;padding:3px 10px;">Post Note</button>
            </div>
          </form>
        `;
        wrap.appendChild(comp);
      }
      return wrap;
    }

    function renderPaper() {
      const bodyEl = q('[data-bcs-paper-body]');
      const cleanedMd = String(state.document.content_md || '').replace(/<!--\s*contract-signers:[\s\S]*?-->/gi, '').trim();
      const rawHtml =
        window.marked && window.DOMPurify
          ? window.DOMPurify.sanitize(window.marked.parse(cleanedMd))
          : `<p style="white-space:pre-wrap;">${esc(cleanedMd)}</p>`;
      bodyEl.innerHTML = applyStubsToHtml(rawHtml);

      const { bySection } = groupThreads();
      const blocks = Array.from(bodyEl.querySelectorAll('h1, h2, h3, p, li, tr'));
      blocks.forEach((el, idx) => {
        const text = (el.textContent || '').trim();
        if (!text) return;
        const threads = bySection.get(idx) || [];
        el.classList.add('bcs-commentable');
        if (threads.some((t) => t.status === 'open')) el.classList.add('has-notes');

        const trig = document.createElement('button');
        trig.type = 'button';
        trig.className = 'bcs-line-trigger';
        trig.textContent = '+ Note';
        const openAt = (ev) => {
          if (ev.target.closest('.bcs-inline-wrap')) return;
          ev.stopPropagation();
          activeComposerIndex = idx;
          activeComposerExcerpt = text.replace(/\+ Note$/, '').trim().slice(0, 180);
          renderPaper();
          const ta = bodyEl.querySelector(`[data-bcs-new-note="${idx}"] textarea`);
          if (ta) ta.focus();
        };
        trig.addEventListener('click', openAt);
        el.appendChild(trig);
        el.addEventListener('click', openAt);

        const showComp = activeComposerIndex === idx;
        if (threads.length > 0 || showComp) {
          const inlineEl = buildInlineThreadEl(idx, threads, showComp);
          if (el.tagName === 'TR') {
            const tbl = el.closest('table');
            if (tbl && tbl.parentNode) tbl.parentNode.insertBefore(inlineEl, tbl.nextSibling);
          } else if (el.parentNode) {
            el.parentNode.insertBefore(inlineEl, el.nextSibling);
          }
        }
      });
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
    }

    function renderStubs() {
      const stubs = state.document.stubs || [];
      const card = q('[data-bcs-stubs-card]');
      if (!stubs.length) {
        card.classList.add('hidden');
        return;
      }
      card.classList.remove('hidden');
      const disabled = state.document.status === 'completed' || state.document.status === 'voided';
      q('[data-bcs-stubs-wrap]').innerHTML = stubs
        .map((t, i) => {
          const lbl = t.slice(1, -1);
          return `<div class="bcs-field"><label for="bcs-stub-${i}">${esc(lbl)}</label><input type="text" id="bcs-stub-${i}" data-bcs-stub="${esc(t)}" value="${esc(liveStubValues[t] || '')}" placeholder="Enter ${esc(lbl.toLowerCase())}…" ${disabled ? 'disabled' : ''} /></div>`;
        })
        .join('');
      q('[data-bcs-save-stubs]').classList.toggle('hidden', disabled);
    }

    function renderSigners() {
      const card = q('[data-bcs-signers-card]');
      if (!state.is_admin) {
        card.classList.add('hidden');
        return;
      }
      card.classList.remove('hidden');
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
      q('[data-bcs-open-count]').textContent = String(roots.filter((r) => r.status === 'open').length);
      const listEl = q('[data-bcs-notes-list]');
      if (!roots.length) {
        listEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.8rem;">No line notes yet.</p>';
        return;
      }
      listEl.innerHTML = roots
        .map((c) => {
          const reps = (state.comments || []).filter((x) => x.parent_id === c.id).length;
          return `<div class="bcs-note-item ${c.status === 'resolved' ? 'resolved' : ''}" data-bcs-jump="${c.id}" style="cursor:pointer;">
            ${c.line_excerpt ? `<div class="bcs-excerpt">"${esc(c.line_excerpt.slice(0, 85))}"</div>` : ''}
            <div style="margin-bottom:3px;">${esc(c.body)}</div>
            <div class="muted" style="font-size:0.72rem;">${esc(c.author_name)} · ${c.status === 'resolved' ? '✓ Resolved' : 'Open'}${reps ? ` · ${reps} repl${reps === 1 ? 'y' : 'ies'}` : ''} · <strong>Jump ↓</strong></div>
          </div>`;
        })
        .join('');
    }

    function renderInvoicesAndRevisions() {
      const invs = state.invoices || [];
      q('[data-bcs-invoices-list]').innerHTML = invs.length
        ? invs
            .map(
              (inv) => `<div class="bcs-note-item">
                <div style="display:flex;justify-content:space-between;"><strong class="bcs-mono">${esc(inv.invoice_number || inv.stripe_invoice_id)}</strong><strong class="bcs-mono">${esc(fmtCentsUsd(inv.amount_cents))}</strong></div>
                <div class="muted" style="font-size:0.74rem;margin:3px 0 6px;">${esc(inv.description)} · ${esc(String(inv.status || '').toUpperCase())}</div>
                <div style="display:flex;gap:6px;">
                  ${inv.hosted_invoice_url ? `<a href="${esc(inv.hosted_invoice_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Pay ↗</a>` : ''}
                  ${inv.invoice_pdf ? `<a href="${esc(inv.invoice_pdf)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>` : ''}
                </div>
              </div>`
            )
            .join('')
        : '<p class="muted" style="margin:0;font-size:0.8rem;">No Stripe invoices attached yet.</p>';

      const revCard = q('[data-bcs-revisions-card]');
      const revs = state.revisions || [];
      if (!state.is_admin || !revs.length) {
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

      if (state.is_admin) {
        const isDraft = doc.status === 'draft';
        const isPending = doc.status === 'pending';
        const modeBtn = q('[data-bcs-mode]');
        modeBtn.classList.toggle('hidden', !isDraft);
        modeBtn.textContent = editMode ? 'Branded Preview' : 'Edit Markdown';

        const visBtn = q('[data-bcs-vis]');
        visBtn.classList.remove('hidden');
        visBtn.textContent = doc.client_visible ? 'Visible (Hide)' : 'Hidden (Show)';

        q('[data-bcs-sign-now]').classList.toggle('hidden', !(isDraft || isPending));
        q('[data-bcs-send]').classList.toggle('hidden', !isDraft);
        q('[data-bcs-remind]').classList.toggle('hidden', !isPending);
        q('[data-bcs-delete]').classList.toggle('hidden', !isDraft);
        q('[data-bcs-billing-card]').classList.remove('hidden');

        q('[data-bcs-edit-title]').value = doc.title;
        q('[data-bcs-edit-task]').value = doc.source_task_key || '';
        q('[data-bcs-edit-md]').value = doc.content_md;
        q('[data-bcs-bill-total]').value = (doc.billing_total_cents / 100).toFixed(2);
        q('[data-bcs-bill-pct]').value = String(doc.billing_deposit_pct ?? 50);
        q('[data-bcs-bill-monthly]').value = (doc.billing_monthly_cents / 100).toFixed(2);
        q('[data-bcs-bill-auto]').checked = Boolean(doc.billing_auto_invoice);
      }

      q('[data-bcs-paper]').classList.toggle('hidden', editMode);
      q('[data-bcs-editor]').classList.toggle('hidden', !editMode);

      renderStubs();
      renderGate();
      renderPaper();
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
      const ok = window.brivosonDialog
        ? await window.brivosonDialog.confirm({
            title: 'Delete Draft Contract',
            message: `Permanently delete draft ${docKey}? This cannot be undone.`,
            confirmLabel: 'Delete Draft',
            danger: true,
          })
        : window.confirm(`Permanently delete draft ${docKey}?`);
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
        const res = await api(`/api/portal/admin/documents/${state.document.id}/sign-now`, { method: 'POST' });
        if (res.signing_path) window.open(res.signing_path, '_blank', 'noopener,noreferrer');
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

    q('[data-bcs-stubs-wrap]').addEventListener('input', (e) => {
      const inp = e.target.closest('[data-bcs-stub]');
      if (!inp) return;
      liveStubValues[inp.dataset.bcsStub] = inp.value;
      renderGate();
      renderPaper();
    });

    q('[data-bcs-stubs-form]').addEventListener('submit', async (e) => {
      e.preventDefault();
      clearBanner();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/stubs`, {
          method: 'PATCH',
          body: JSON.stringify({ stub_values: liveStubValues }),
        });
        showBanner('Saved bracketed details — preview & PDF updated!');
        await load();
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

    const paperBody = q('[data-bcs-paper-body]');
    paperBody.addEventListener('click', async (e) => {
      if (e.target.closest('[data-bcs-cancel-inline]')) {
        e.stopPropagation();
        activeComposerIndex = null;
        renderPaper();
        return;
      }
      const resBtn = e.target.closest('[data-bcs-resolve]');
      if (resBtn) {
        e.stopPropagation();
        try {
          await api(`/api/contracts/${encodeURIComponent(docKey)}/comments/${resBtn.dataset.bcsResolve}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: resBtn.dataset.nextStatus }),
          });
          await load();
        } catch (err) {
          showBanner(err.message, true);
        }
      }
    });

    paperBody.addEventListener('submit', async (e) => {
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
          showBanner('Added note next to line.');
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
      if (editMode) {
        editMode = false;
        syncUi();
      }
      const target = document.getElementById(`bcs-note-${item.dataset.bcsJump}`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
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

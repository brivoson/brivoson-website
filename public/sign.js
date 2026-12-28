'use strict';

(async function () {
  const root = document.getElementById('sign-root');
  const token = decodeURIComponent(location.pathname.replace(/^\/sign\//, '').replace(/\/+$/, ''));

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  if (!token) {
    root.innerHTML = '<div class="banner banner-err">Invalid signing link.</div>';
    return;
  }

  let state = null;
  let mode = 'draw'; // 'draw' | 'type'
  let hasDrawn = false;
  let selectedFont = '"Dancing Script", Georgia, serif';
  const fieldValues = {};
  const stampedSigIndexes = new Set();
  let guideCursor = 0;

  async function load() {
    try {
      const res = await fetch(`/api/sign/${encodeURIComponent(token)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Unable to load document (${res.status})`);
      state = data;
      Object.assign(fieldValues, data.signer?.field_values || {});
      render();
    } catch (err) {
      root.innerHTML = `<section class="card"><div class="banner banner-err" style="margin:0;">${esc(err.message)}</div></section>`;
    }
  }

  function viewerPdfUrl(pdfUrl, title, docKey) {
    const fname = `${(title || docKey || 'document').replace(/[^a-zA-Z0-9._ -]+/g, '').trim() || docKey}.pdf`;
    return `/view?src=${encodeURIComponent(pdfUrl)}&name=${encodeURIComponent(fname)}`;
  }

  function renderMarkdown(md, signers, myKey, canEdit) {
    const byKey = new Map(signers.map((s) => [String(s.signer_key || '').toLowerCase(), s]));
    const myKeyLower = String(myKey || '').toLowerCase();
    let mySigIdx = 0;

    let replaced = String(md || '').replace(/<!--\s*contract-signers\s*:[\s\S]*?-->\s*/gi, '');

    // Replace {{field:key:Label}} hooks
    replaced = replaced.replace(
      /\{\{\s*field\s*:\s*([a-z0-9_-]+)\s*:\s*([^}]+?)\s*\}\}/gi,
      (_full, rawKey, rawLabel) => {
        const key = rawKey.toLowerCase();
        const label = rawLabel.trim();
        const s = byKey.get(key);
        const existingVal = s?.field_values?.[label] || (key === myKeyLower ? fieldValues[label] : '') || '';
        if (key === myKeyLower && canEdit) {
          return `<input type="text" class="sig-field-input${existingVal ? ' filled' : ''}" data-guide-step="field" data-field-label="${esc(label)}" placeholder="${esc(label)}" value="${esc(existingVal)}" aria-label="${esc(label)}" />`;
        }
        if (existingVal) {
          return `<strong>${esc(existingVal)}</strong>`;
        }
        return `<span class="sig-field-other">[${esc(label)} — ${esc(s ? s.name : rawKey)}]</span>`;
      }
    );

    // Replace {{signature:key}} and {{date:key}} hooks
    replaced = replaced.replace(
      /\{\{\s*(signature|sig|date)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi,
      (_full, kind, rawKey) => {
        const key = rawKey.toLowerCase();
        const s = byKey.get(key);
        const label = s ? s.name : rawKey;
        if (kind.toLowerCase() === 'date') {
          if (s && s.status === 'signed' && s.signed_at) return `\`${String(s.signed_at).slice(0, 10)}\``;
          if (key === myKeyLower && canEdit) return `\`${new Date().toISOString().slice(0, 10)}\``;
          return `\`[Date: ${label}]\``;
        }
        if (s && s.status === 'signed') {
          const signedLabel = s.signed_name || s.name;
          const dateStr = s.signed_at ? String(s.signed_at).slice(0, 10) : '';
          if (s.has_signature_image) {
            const imgUrl = `/api/sign/${encodeURIComponent(token)}/signature/${encodeURIComponent(key)}`;
            return `<span class="sig-stamp"><img src="${esc(imgUrl)}" alt="Signature of ${esc(signedLabel)}" class="sig-stamp-img" /><span class="sig-stamp-cap">Digitally signed by ${esc(signedLabel)}${dateStr ? ` (${esc(dateStr)})` : ''}</span></span>`;
          }
          return `<span class="sig-pill signed">✓ Signed: ${esc(signedLabel)}</span>`;
        }
        const isMine = key === myKeyLower;
        if (isMine && canEdit) {
          const idx = mySigIdx++;
          const isStamped = stampedSigIndexes.has(idx);
          return `<button type="button" class="sig-pill ${isStamped ? 'signed' : 'mine'}" data-guide-step="sig" data-sig-slot="${idx}">${isStamped ? '✓ Ready to Sign' : `✍ Click to Sign (#${idx + 1})`}</button>`;
        }
        return `<span class="sig-pill">Pending: ${esc(label)}</span>`;
      }
    );

    if (window.marked && window.DOMPurify) {
      const html = window.marked.parse(replaced, { breaks: true, gfm: true });
      const clean = window.DOMPurify.sanitize(html, {
        ADD_TAGS: ['input', 'button'],
        ADD_ATTR: ['class', 'type', 'placeholder', 'value', 'aria-label', 'data-guide-step', 'data-field-label', 'data-sig-slot'],
        FORBID_ATTR: ['style'],
        FORBID_TAGS: ['style', 'form'],
      });
      return `<div class="md-body">${clean}</div>`;
    }
    return `<pre>${esc(replaced)}</pre>`;
  }

  function updateGuideBar() {
    const bar = document.getElementById('sign-guide-bar');
    const statusEl = document.getElementById('guide-status');
    const nextBtn = document.getElementById('guide-next-btn');
    if (!bar || !statusEl || !nextBtn) return;

    const steps = Array.from(document.querySelectorAll('[data-guide-step]'));
    const incomplete = steps.filter((el) => {
      if (el.dataset.guideStep === 'field') return !String(el.value || '').trim();
      if (el.dataset.guideStep === 'sig') return !stampedSigIndexes.has(Number(el.dataset.sigSlot));
      return false;
    });

    const total = steps.length;
    const done = total - incomplete.length;

    if (total === 0) {
      statusEl.innerHTML = 'Review the document below, then apply your signature at the bottom.';
      nextBtn.textContent = 'Jump to Signature ↓';
      bar.classList.remove('ready');
    } else if (incomplete.length > 0) {
      statusEl.innerHTML = `<strong>${done} of ${total}</strong> required field${total === 1 ? '' : 's'} completed`;
      nextBtn.textContent = `Next Required Field (${done + 1} of ${total}) →`;
      bar.classList.remove('ready');
    } else {
      statusEl.innerHTML = `<strong>All ${total} field${total === 1 ? '' : 's'} completed!</strong> Ready to finalize your signature below.`;
      nextBtn.textContent = 'Finish & Submit ↓';
      bar.classList.add('ready');
    }
  }

  function focusElementWithPulse(el) {
    if (!el) return;
    document.querySelectorAll('.sig-target-pulse').forEach((n) => n.classList.remove('sig-target-pulse'));
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('sig-target-pulse');
    if (el.tagName === 'INPUT') el.focus();
    setTimeout(() => el.classList.remove('sig-target-pulse'), 1800);
  }

  function render() {
    const { document: doc, signer, signers } = state;
    document.title = `Sign: ${doc.title} — Brivoson`;
    const sub = document.getElementById('sign-sub');
    if (sub) sub.textContent = `${doc.doc_key} · SHA-256 ${(doc.content_sha256 || '').slice(0, 12)}…`;

    const canEdit = signer.status !== 'signed' && signer.status !== 'declined' && doc.status === 'pending';
    const pdfApiUrl = `/api/sign/${encodeURIComponent(token)}/pdf`;
    const pdfViewUrl = viewerPdfUrl(pdfApiUrl, doc.title, doc.doc_key);
    const taskHref = doc.source_task_key ? `/portal/admin/tasks/${encodeURIComponent(doc.source_task_key)}` : '';

    const chipsHtml = signers
      .map(
        (s) =>
          `<span class="signer-chip${s.status === 'signed' ? ' signed' : ''}">${s.status === 'signed' ? '✓ ' : '○ '}${esc(s.name)} (${esc(s.status)})</span>`
      )
      .join('');

    const guideBarHtml = canEdit
      ? `<div id="sign-guide-bar" class="guide-bar">
          <div id="guide-status" style="font-size:0.88rem;">Loading required fields…</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
            <a class="btn btn-sm" href="${esc(pdfViewUrl)}" target="_blank" rel="noopener noreferrer">View PDF</a>
            ${taskHref ? `<a class="btn btn-sm" href="${esc(taskHref)}">← Task ${esc(doc.source_task_key)}</a>` : ''}
            <button type="button" class="btn btn-sm btn-primary" id="guide-next-btn">Next Required Field →</button>
          </div>
        </div>`
      : '';

    let actionPanel = '';
    if (signer.status === 'signed' || doc.status === 'completed') {
      actionPanel = `
        <section class="card">
          <div class="banner banner-ok" style="margin:0 0 14px;">
            ${
              doc.status === 'completed'
                ? `<strong>All parties have signed!</strong> This document is complete, locked, and attached as a PDF${doc.source_task_key ? ` to task <strong>${esc(doc.source_task_key)}</strong>` : ''}.`
                : `<strong>Thank you, ${esc(signer.signed_name || signer.name)}!</strong> Your signature was recorded on ${esc(signer.signed_at)} UTC and the locked PDF has been attached${doc.source_task_key ? ` to task <strong>${esc(doc.source_task_key)}</strong>` : ''}. Waiting on remaining signer(s).`
            }
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <a class="btn btn-primary" href="${esc(pdfViewUrl)}" target="_blank" rel="noopener noreferrer">${doc.status === 'completed' ? 'View Signed PDF' : 'View PDF'}</a>
            ${taskHref ? `<a class="btn" href="${esc(taskHref)}">← Back to Task ${esc(doc.source_task_key)}</a>` : ''}
          </div>
        </section>`;
    } else if (signer.status === 'declined') {
      actionPanel = `<section class="card"><div class="banner banner-err" style="margin:0;">You declined to sign this document.</div></section>`;
    } else {
      actionPanel = `
        <section class="card" id="sign-action-card">
          <h2 style="margin:0 0 4px;">Apply Your Electronic Signature</h2>
          <p class="muted" style="margin:0 0 14px;font-size:0.86rem;">Signing as <strong>${esc(signer.name)}</strong> (${esc(signer.email)})</p>
          <div id="sign-err" class="banner banner-err hidden"></div>

          <div class="field">
            <label for="sig-name-in">Full Legal Name</label>
            <input id="sig-name-in" type="text" value="${esc(signer.name)}" required />
          </div>

          <div class="sign-tabs">
            <button type="button" class="sign-tab${mode === 'draw' ? ' active' : ''}" data-mode="draw">Draw Signature</button>
            <button type="button" class="sign-tab${mode === 'type' ? ' active' : ''}" data-mode="type">Type Signature</button>
          </div>

          <div id="draw-pane" class="${mode === 'draw' ? '' : 'hidden'}">
            <div class="sig-pad-wrap">
              <canvas id="sig-draw-canvas" class="sig-pad-canvas"></canvas>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
              <span class="muted" style="font-size:0.78rem;">Sign inside the box using your mouse, trackpad, or finger.</span>
              <button type="button" class="btn btn-sm" id="sig-clear-btn">Clear</button>
            </div>
          </div>

          <div id="type-pane" class="${mode === 'type' ? '' : 'hidden'}">
            <div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-sm" data-font='"Dancing Script", Georgia, serif'>Script</button>
              <button type="button" class="btn btn-sm" data-font='"Caveat", Georgia, serif'>Handwritten</button>
              <button type="button" class="btn btn-sm" data-font='Georgia, "Times New Roman", serif'>Classic Serif</button>
            </div>
            <canvas id="sig-type-canvas" class="type-preview-canvas"></canvas>
          </div>

          <label class="consent-box">
            <input type="checkbox" id="sig-consent" />
            <span>I agree to use electronic records and signatures under the U.S. ESIGN Act and Texas UETA. I intend this signature to be legally binding and applied to all of my signature blocks in <strong>${esc(doc.title)}</strong>.</span>
          </label>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="btn btn-danger" id="sig-decline-btn">Reject Contract</button>
              <button type="button" class="btn" id="sig-changes-btn">Need changes?</button>
            </div>
            <button type="button" class="btn btn-primary" id="sig-submit-btn">Sign &amp; Submit Document</button>
          </div>
        </section>

        <!-- Reject & Void Contract Modal -->
        <div id="reject-modal" class="modal-backdrop hidden">
          <div class="modal-box" style="max-width:520px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
              <h2 style="margin:0;font-size:1.1rem;">Reject Contract</h2>
              <button type="button" class="btn btn-sm" id="rm-close">✕</button>
            </div>
            <p class="muted" style="margin:0 0 12px;font-size:0.86rem;">
              Rejecting will void this contract and send your comment as a message to our team so a revised version can be prepared.
            </p>
            <div id="rm-err" class="banner banner-err hidden"></div>
            <div class="field">
              <label for="rm-reason">Reason / Comment</label>
              <textarea id="rm-reason" rows="4" placeholder="Let us know why you are rejecting or what needs to be changed…"></textarea>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
              <button type="button" class="btn" id="rm-cancel">Cancel</button>
              <button type="button" class="btn btn-danger" id="rm-submit">Reject &amp; Void Contract</button>
            </div>
          </div>
        </div>

        <!-- Request Changes / Edit Mode Modal -->
        <div id="changes-modal" class="modal-backdrop hidden">
          <div class="modal-box" style="max-width:680px;max-height:88vh;display:flex;flex-direction:column;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
              <h2 style="margin:0;font-size:1.1rem;">Request Changes Before Signing</h2>
              <button type="button" class="btn btn-sm" id="cm-close">✕</button>
            </div>
            <p class="muted" style="margin:0 0 12px;font-size:0.85rem;">
              Describe what you would like updated. Our team will be notified immediately.
            </p>
            <div id="cm-err" class="banner banner-err hidden"></div>
            <div class="field">
              <label for="cm-msg">Your Message / Requested Changes</label>
              <textarea id="cm-msg" rows="4" placeholder="e.g. Please update the effective date or clarify section 4.2…"></textarea>
            </div>
            ${
              doc.allow_signer_edits && !doc.any_signed
                ? `<label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;margin-bottom:10px;cursor:pointer;">
                    <input type="checkbox" id="cm-edit-toggle" style="width:auto;" />
                    <strong>Edit Mode:</strong> Propose direct edits to the contract text (creates a new draft revision for review)
                  </label>
                  <div id="cm-edit-wrap" class="field hidden">
                    <label for="cm-md">Proposed Contract Text</label>
                    <textarea id="cm-md" rows="10" style="font-family:'JetBrains Mono',monospace;font-size:0.82rem;">${esc(doc.content_md)}</textarea>
                  </div>`
                : ''
            }
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
              <button type="button" class="btn" id="cm-cancel">Cancel</button>
              <button type="button" class="btn btn-primary" id="cm-submit">Send Change Request</button>
            </div>
          </div>
        </div>`;
    }

    const shortHash = (doc.content_sha256 || '').slice(0, 12) || 'PENDING';
    root.innerHTML = `
      <div style="margin-bottom:14px;">
        <h1 style="margin:0 0 8px;">${esc(doc.title)}</h1>
        <div class="signer-chips">${chipsHtml}</div>
      </div>
      ${guideBarHtml}
      <div class="sign-paper-stack" id="sign-doc-article">
        <article class="sign-paper-sheet">
          <div class="paper-top-bar"></div>
          <div class="paper-letterhead">
            <div class="paper-brand">
              <img src="/favicon.svg" alt="Brivoson LLC" width="32" height="32" />
              <div>
                <div class="paper-brand-name">BRIVOSON LLC</div>
                <div class="paper-brand-sub">TEXAS LIMITED LIABILITY COMPANY &bull; BRIVOSON.COM</div>
              </div>
            </div>
            <div class="paper-meta">
              <div>DOCUMENT ${esc(doc.doc_key)}</div>
              <div class="paper-meta-status${doc.status === 'completed' ? ' completed' : ''}">STATUS: ${esc(String(doc.status || 'pending').toUpperCase())}</div>
            </div>
          </div>
          <div class="paper-body">
            ${renderMarkdown(doc.content_md, signers, signer.signer_key, canEdit)}
          </div>
          <div class="paper-footer">
            <span>Brivoson LLC &bull; brivoson.com &nbsp;|&nbsp; Envelope: ${esc(doc.doc_key)} &nbsp;|&nbsp; Hash: ${esc(shortHash)}</span>
            <span class="paper-page-num">Page 1 of 1</span>
          </div>
        </article>
      </div>
      ${actionPanel}
    `;

    paginatePaperSheets(doc, shortHash);

    if (canEdit) {
      initGuidedFields();
      initSignaturePad();
      updateGuideBar();
    }
  }

  function paginatePaperSheets(doc, shortHash) {
    const stack = document.getElementById('sign-doc-article');
    if (!stack) return;
    const firstSheet = stack.querySelector('.sign-paper-sheet');
    const sourceMd = firstSheet?.querySelector('.paper-body .md-body');
    if (!firstSheet || !sourceMd) return;

    const blocks = Array.from(sourceMd.children);
    if (blocks.length <= 1) return;

    // Measure each block's rendered height (including vertical margins) in place before splitting.
    const measured = blocks.map((el) => {
      const cs = getComputedStyle(el);
      const h = el.getBoundingClientRect().height + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      const text = (el.textContent || '').trim();
      const tag = el.tagName.toUpperCase();
      const isStandalone =
        tag === 'H2' &&
        /^(EXHIBIT\b|SCHEDULE\b|APPENDIX\b|ATTACHMENT\b|COMPANY RESOLUTION\b|INITIAL RESOLUTION|LLC MEMBERSHIP CERTIFICATE|MEMBERSHIP CERTIFICATE)/i.test(
          text
        );
      const isCertSub = tag === 'H3' && /^Certificate\s+No\./i.test(text);
      const isHeading = /^H[1-6]$/.test(tag);
      return { el, h, isStandalone, isCertSub, isHeading };
    });

    // Exact US Letter 792pt (1056px @ 96 DPI) body height budgets matching lib/documentPdf.js
    const PAGE1_BUDGET = 865;
    const NEXT_BUDGET = 910;

    const pages = [[]];
    let usedH = 0;

    for (let i = 0; i < measured.length; i++) {
      const item = measured[i];
      const budget = pages.length === 1 ? PAGE1_BUDGET : NEXT_BUDGET;
      const curPage = pages[pages.length - 1];
      const nextH = measured[i + 1] ? measured[i + 1].h : 0;

      const forceBreak = curPage.length > 0 && item.isStandalone;
      const certBreak = curPage.length > 0 && item.isCertSub && usedH + 280 > budget;
      const headingOrphanBreak = curPage.length > 0 && item.isHeading && usedH + item.h + Math.min(nextH, 140) > budget;
      const overflowBreak = curPage.length > 0 && usedH + item.h > budget;

      if (forceBreak || certBreak || headingOrphanBreak || overflowBreak) {
        pages.push([]);
        usedH = 0;
      }
      pages[pages.length - 1].push(item.el);
      usedH += item.h;
    }

    const total = pages.length;

    // Page 1 reuses the existing sheet (with Brivoson executive letterhead)
    sourceMd.innerHTML = '';
    pages[0].forEach((el) => sourceMd.appendChild(el));
    const p1Num = firstSheet.querySelector('.paper-page-num');
    if (p1Num) p1Num.textContent = `Page 1 of ${total}`;

    // Pages 2..N get clean running headers and footers
    for (let p = 1; p < total; p++) {
      const sheet = document.createElement('article');
      sheet.className = 'sign-paper-sheet';
      sheet.innerHTML = `
        <div class="paper-running-head">
          <span class="paper-running-brand">BRIVOSON LLC</span>
          <span>${esc(doc.doc_key)} &bull; ${esc(doc.title || '')}</span>
        </div>
        <div class="paper-body"><div class="md-body"></div></div>
        <div class="paper-footer">
          <span>Brivoson LLC &bull; brivoson.com &nbsp;|&nbsp; Envelope: ${esc(doc.doc_key)} &nbsp;|&nbsp; Hash: ${esc(shortHash)}</span>
          <span class="paper-page-num">Page ${p + 1} of ${total}</span>
        </div>
      `;
      const bodyMd = sheet.querySelector('.md-body');
      pages[p].forEach((el) => bodyMd.appendChild(el));
      stack.appendChild(sheet);
    }
  }

  function initGuidedFields() {
    const article = document.getElementById('sign-doc-article');
    if (article) {
      article.addEventListener('input', (e) => {
        const inp = e.target.closest('input[data-field-label]');
        if (!inp) return;
        const label = inp.dataset.fieldLabel;
        fieldValues[label] = inp.value;
        inp.classList.toggle('filled', Boolean(inp.value.trim()));
        updateGuideBar();
      });

      article.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-sig-slot]');
        if (!btn) return;
        const slot = Number(btn.dataset.sigSlot);
        stampedSigIndexes.add(slot);
        btn.classList.remove('mine');
        btn.classList.add('signed');
        btn.textContent = `✓ Ready to Sign (#${slot + 1})`;
        updateGuideBar();
        // Auto-advance to the next incomplete field or signature block
        const nextBtn = document.getElementById('guide-next-btn');
        if (nextBtn) setTimeout(() => nextBtn.click(), 220);
      });
    }

    document.getElementById('guide-next-btn')?.addEventListener('click', () => {
      const steps = Array.from(document.querySelectorAll('[data-guide-step]'));
      const incomplete = steps.filter((el) => {
        if (el.dataset.guideStep === 'field') return !String(el.value || '').trim();
        if (el.dataset.guideStep === 'sig') return !stampedSigIndexes.has(Number(el.dataset.sigSlot));
        return false;
      });
      if (incomplete.length > 0) {
        const target = incomplete[guideCursor % incomplete.length];
        guideCursor++;
        focusElementWithPulse(target);
      } else {
        const actionCard = document.getElementById('sign-action-card');
        focusElementWithPulse(actionCard);
      }
    });
  }

  function initSignaturePad() {
    const drawCanvas = document.getElementById('sig-draw-canvas');
    const typeCanvas = document.getElementById('sig-type-canvas');
    const nameInput = document.getElementById('sig-name-in');
    const errBox = document.getElementById('sign-err');

    function showErr(msg) {
      if (!errBox) return;
      errBox.textContent = msg;
      errBox.classList.toggle('hidden', !msg);
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = drawCanvas.getBoundingClientRect();
    const w = Math.max(rect.width || 540, 300);
    const h = 150;
    drawCanvas.width = w * dpr;
    drawCanvas.height = h * dpr;
    const ctx = drawCanvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#111827';

    let drawing = false;
    function getPos(e) {
      const r = drawCanvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }
    drawCanvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      hasDrawn = true;
      drawCanvas.setPointerCapture(e.pointerId);
      const p = getPos(e);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    });
    drawCanvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = getPos(e);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });
    drawCanvas.addEventListener('pointerup', () => {
      drawing = false;
    });
    drawCanvas.addEventListener('pointercancel', () => {
      drawing = false;
    });

    document.getElementById('sig-clear-btn').addEventListener('click', () => {
      ctx.clearRect(0, 0, w, h);
      hasDrawn = false;
    });

    function renderTypedCanvas() {
      const tw = 560;
      const th = 110;
      typeCanvas.width = tw * dpr;
      typeCanvas.height = th * dpr;
      const tctx = typeCanvas.getContext('2d');
      tctx.scale(dpr, dpr);
      tctx.clearRect(0, 0, tw, th);
      const text = (nameInput.value || '').trim() || 'Your Signature';
      tctx.fillStyle = '#111827';
      tctx.font = `italic 44px ${selectedFont}`;
      tctx.textBaseline = 'middle';
      tctx.fillText(text, 18, th / 2 + 4, tw - 36);
    }

    nameInput.addEventListener('input', renderTypedCanvas);
    renderTypedCanvas();

    document.querySelectorAll('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        mode = btn.dataset.mode;
        document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
        document.getElementById('draw-pane').classList.toggle('hidden', mode !== 'draw');
        document.getElementById('type-pane').classList.toggle('hidden', mode !== 'type');
        if (mode === 'type') renderTypedCanvas();
      });
    });

    document.querySelectorAll('[data-font]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedFont = btn.dataset.font;
        renderTypedCanvas();
      });
    });

    const rmModal = document.getElementById('reject-modal');
    const closeRm = () => rmModal?.classList.add('hidden');
    document.getElementById('sig-decline-btn')?.addEventListener('click', () => {
      rmModal?.classList.remove('hidden');
      document.getElementById('rm-reason')?.focus();
    });
    document.getElementById('rm-close')?.addEventListener('click', closeRm);
    document.getElementById('rm-cancel')?.addEventListener('click', closeRm);
    document.getElementById('rm-submit')?.addEventListener('click', async () => {
      const rmErr = document.getElementById('rm-err');
      const reason = (document.getElementById('rm-reason')?.value || '').trim();
      const btn = document.getElementById('rm-submit');
      btn.disabled = true;
      btn.textContent = 'Rejecting…';
      rmErr?.classList.add('hidden');
      try {
        const res = await fetch(`/api/sign/${encodeURIComponent(token)}/decline`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to reject contract');
        closeRm();
        root.innerHTML = `<section class="card">
          <div class="banner banner-err" style="margin:0 0 12px;">
            <strong>Contract Rejected &amp; Voided.</strong> Your comment has been sent to the team.
          </div>
          ${reason ? `<p class="muted" style="margin:0;white-space:pre-wrap;">${esc(reason)}</p>` : ''}
        </section>`;
      } catch (err) {
        if (rmErr) {
          rmErr.textContent = err.message;
          rmErr.classList.remove('hidden');
        }
        btn.disabled = false;
        btn.textContent = 'Reject & Void Contract';
      }
    });

    const cmModal = document.getElementById('changes-modal');
    const closeCm = () => cmModal?.classList.add('hidden');
    document.getElementById('sig-changes-btn')?.addEventListener('click', () => {
      cmModal?.classList.remove('hidden');
      document.getElementById('cm-msg')?.focus();
    });
    document.getElementById('cm-close')?.addEventListener('click', closeCm);
    document.getElementById('cm-cancel')?.addEventListener('click', closeCm);
    document.getElementById('cm-edit-toggle')?.addEventListener('change', (e) => {
      document.getElementById('cm-edit-wrap')?.classList.toggle('hidden', !e.target.checked);
    });
    document.getElementById('cm-submit')?.addEventListener('click', async () => {
      const cmErr = document.getElementById('cm-err');
      const msg = (document.getElementById('cm-msg')?.value || '').trim();
      const editToggle = document.getElementById('cm-edit-toggle');
      const proposed = editToggle && editToggle.checked ? document.getElementById('cm-md')?.value : undefined;
      if (!msg && proposed === undefined) {
        if (cmErr) {
          cmErr.textContent = 'Please enter a message describing your requested changes.';
          cmErr.classList.remove('hidden');
        }
        return;
      }
      const btn = document.getElementById('cm-submit');
      btn.disabled = true;
      btn.textContent = 'Sending…';
      try {
        const res = await fetch(`/api/sign/${encodeURIComponent(token)}/request-changes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: msg, proposed_content_md: proposed }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to send request');
        closeCm();
        root.innerHTML = `<section class="card"><div class="banner banner-ok" style="margin:0;">
          <strong>Change request sent!</strong> ${
            data.returned_to_draft
              ? `Your proposed edits were saved as <strong>v${data.version_number}</strong> and the sender has been notified to review and re-send.`
              : 'The sender has been notified and will review your comments.'
          }
        </div></section>`;
      } catch (err) {
        if (cmErr) {
          cmErr.textContent = err.message;
          cmErr.classList.remove('hidden');
        }
        btn.disabled = false;
        btn.textContent = 'Send Change Request';
      }
    });

    document.getElementById('sig-submit-btn').addEventListener('click', async () => {
      showErr('');
      // Validate any required inline fields for this signer
      const emptyField = Array.from(document.querySelectorAll('input[data-field-label]')).find(
        (el) => !String(el.value || '').trim()
      );
      if (emptyField) {
        focusElementWithPulse(emptyField);
        return showErr(`Please fill in "${emptyField.dataset.fieldLabel}" before submitting.`);
      }

      const signedName = nameInput.value.trim();
      const consent = document.getElementById('sig-consent').checked;
      if (!signedName) return showErr('Please enter your full legal name.');
      if (!consent) return showErr('Please check the electronic signature consent box to continue.');
      if (mode === 'draw' && !hasDrawn) return showErr('Please draw your signature (or switch to Type Signature).');

      if (mode === 'type') renderTypedCanvas();
      const dataUrl = (mode === 'draw' ? drawCanvas : typeCanvas).toDataURL('image/png');

      const submitBtn = document.getElementById('sig-submit-btn');
      submitBtn.disabled = true;
      submitBtn.textContent = 'Submitting…';
      try {
        const res = await fetch(`/api/sign/${encodeURIComponent(token)}/submit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            signed_name: signedName,
            signature_type: mode,
            signature_data_url: dataUrl,
            consent_accepted: true,
            field_values: fieldValues,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to submit signature');
        await load();
      } catch (err) {
        showErr(err.message);
        submitBtn.disabled = false;
        submitBtn.textContent = 'Sign & Submit Document';
      }
    });
  }

  await load();
})();

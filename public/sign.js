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

  async function load() {
    try {
      const res = await fetch(`/api/sign/${encodeURIComponent(token)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Unable to load document (${res.status})`);
      state = data;
      render();
    } catch (err) {
      root.innerHTML = `<section class="card"><div class="banner banner-err" style="margin:0;">${esc(err.message)}</div></section>`;
    }
  }

  function renderMarkdown(md, signers, myKey) {
    const byKey = new Map(signers.map((s) => [String(s.signer_key || '').toLowerCase(), s]));
    const replaced = String(md || '').replace(
      /\{\{\s*(signature|sig|date)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi,
      (_full, kind, rawKey) => {
        const key = rawKey.toLowerCase();
        const s = byKey.get(key);
        const label = s ? s.name : rawKey;
        if (kind.toLowerCase() === 'date') {
          if (s && s.status === 'signed' && s.signed_at) return `\`${String(s.signed_at).slice(0, 10)}\``;
          return `\`[Date: ${label}]\``;
        }
        if (s && s.status === 'signed') {
          return `<span class="sig-pill signed">✓ Signed: ${esc(s.signed_name || s.name)}</span>`;
        }
        const isMine = key === String(myKey || '').toLowerCase();
        return `<span class="sig-pill${isMine ? ' mine' : ''}">${isMine ? '✍ Your Signature Here' : `Pending: ${esc(label)}`}</span>`;
      }
    );
    if (window.marked && window.DOMPurify) {
      const html = window.marked.parse(replaced, { breaks: true, gfm: true });
      const clean = window.DOMPurify.sanitize(html, {
        ADD_ATTR: ['class'],
        FORBID_ATTR: ['style'],
        FORBID_TAGS: ['style', 'form'],
      });
      return `<div class="md-body">${clean}</div>`;
    }
    return `<pre>${esc(replaced)}</pre>`;
  }

  function render() {
    const { document: doc, signer, signers } = state;
    document.title = `Sign: ${doc.title} — Brivoson`;
    const sub = document.getElementById('sign-sub');
    if (sub) sub.textContent = `${doc.doc_key} · SHA-256 ${(doc.content_sha256 || '').slice(0, 12)}…`;

    const pdfUrl = `/api/sign/${encodeURIComponent(token)}/pdf`;
    const chipsHtml = signers
      .map(
        (s) =>
          `<span class="signer-chip${s.status === 'signed' ? ' signed' : ''}">${s.status === 'signed' ? '✓ ' : '○ '}${esc(s.name)} (${esc(s.status)})</span>`
      )
      .join('');

    let actionPanel = '';
    if (signer.status === 'signed' || doc.status === 'completed') {
      actionPanel = `
        <section class="card">
          <div class="banner banner-ok" style="margin:0 0 14px;">
            ${
              doc.status === 'completed'
                ? `<strong>All parties have signed!</strong> This document is complete and locked.`
                : `<strong>Thank you, ${esc(signer.signed_name || signer.name)}!</strong> Your signature was recorded on ${esc(signer.signed_at)} UTC. Waiting on remaining signer(s).`
            }
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <a class="btn btn-primary" href="${esc(pdfUrl)}" target="_blank" rel="noopener noreferrer">${doc.status === 'completed' ? 'View / Print Signed PDF' : 'Preview PDF'}</a>
            <a class="btn" href="${esc(pdfUrl)}?download=1">Download PDF</a>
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
            <button type="button" class="btn btn-danger" id="sig-decline-btn">Decline</button>
            <button type="button" class="btn btn-primary" id="sig-submit-btn">Sign &amp; Submit Document</button>
          </div>
        </section>`;
    }

    root.innerHTML = `
      <div style="margin-bottom:14px;">
        <h1 style="margin:0 0 8px;">${esc(doc.title)}</h1>
        <div class="signer-chips">${chipsHtml}</div>
      </div>
      <article class="card sign-doc-card">
        ${renderMarkdown(doc.content_md, signers, signer.signer_key)}
      </article>
      ${actionPanel}
    `;

    if (signer.status !== 'signed' && signer.status !== 'declined' && doc.status === 'pending') {
      initSignaturePad();
    }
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

    // HiDPI setup for draw canvas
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

    document.getElementById('sig-decline-btn').addEventListener('click', async () => {
      const reason = prompt('Optional reason for declining:', '');
      if (reason === null) return;
      try {
        const res = await fetch(`/api/sign/${encodeURIComponent(token)}/decline`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Failed to decline');
        await load();
      } catch (err) {
        showErr(err.message);
      }
    });

    document.getElementById('sig-submit-btn').addEventListener('click', async () => {
      showErr('');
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

'use strict';

(async function () {
  const params = new URLSearchParams(location.search);
  const rawSrc = (params.get('src') || '').trim();
  const rawName = (params.get('name') || '').trim();

  const titleEl = document.getElementById('viewer-title');
  const badgeEl = document.getElementById('viewer-badge');
  const dlBtn = document.getElementById('viewer-download-btn');
  const printBtn = document.getElementById('viewer-print-btn');
  const mainEl = document.getElementById('viewer-main');

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showError(msg) {
    titleEl.textContent = 'Unable to open file';
    mainEl.innerHTML = `<div class="viewer-doc-wrap"><section class="card"><div class="banner banner-err" style="margin:0;">${esc(msg)}</div></section></div>`;
  }

  // Only permit same-origin Brivoson API file URLs.
  const ALLOWED_SRC_RE = /^\/api\/(portal\/admin\/wiki\/files\/\d+|portal\/admin\/tasks\/attachments\/\d+|portal\/admin\/documents\/[A-Za-z0-9_-]+\/pdf|sign\/[A-Za-z0-9_-]+\/pdf)$/;
  if (!ALLOWED_SRC_RE.test(rawSrc)) {
    showError('Invalid or unsupported file source URL.');
    return;
  }

  const downloadUrl = `${rawSrc}${rawSrc.includes('?') ? '&' : '?'}download=1`;
  let guessedName = rawName || (rawSrc.endsWith('/pdf') ? 'document.pdf' : 'file');
  let ext = (guessedName.includes('.') ? guessedName.split('.').pop() : '').toLowerCase();

  titleEl.textContent = guessedName;
  document.title = `${guessedName} — Brivoson`;
  dlBtn.href = downloadUrl;
  dlBtn.setAttribute('download', guessedName);
  dlBtn.classList.remove('hidden');

  const PDF_EXTS = new Set(['pdf']);
  const IMG_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
  const VIDEO_EXTS = new Set(['mp4', 'mov', 'webm']);
  const TEXT_EXTS = new Set(['md', 'txt', 'log', 'json', 'csv']);

  // If no known extension was in the label, inspect Content-Type & Content-Disposition via HEAD.
  let detectedMime = '';
  if (!rawSrc.endsWith('/pdf') && !PDF_EXTS.has(ext) && !IMG_EXTS.has(ext) && !VIDEO_EXTS.has(ext) && !TEXT_EXTS.has(ext)) {
    try {
      const headRes = await fetch(rawSrc, { method: 'HEAD' });
      if (headRes.status === 401) {
        location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
        return;
      }
      detectedMime = (headRes.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const disp = headRes.headers.get('content-disposition') || '';
      const fnStar = disp.match(/filename\*=UTF-8''([^;]+)/i);
      const fnPlain = disp.match(/filename="([^"]+)"/i);
      const serverName = fnStar ? decodeURIComponent(fnStar[1]) : fnPlain ? fnPlain[1] : '';
      if (serverName) {
        if (!rawName || rawName.length <= 6) {
          guessedName = serverName;
          titleEl.textContent = guessedName;
          document.title = `${guessedName} — Brivoson`;
          dlBtn.setAttribute('download', guessedName);
        }
        const serverExt = (serverName.includes('.') ? serverName.split('.').pop() : '').toLowerCase();
        if (serverExt) ext = serverExt;
      }
    } catch {
      // fall through
    }
  }

  if (ext && ext.length <= 6) {
    badgeEl.textContent = ext.toUpperCase();
    badgeEl.classList.remove('hidden');
  }

  function renderMarkdown(md) {
    const stripped = String(md || '').replace(/<!--\s*contract-signers:[\s\S]*?-->\s*/gi, '');
    const withPills = stripped
      .replace(/\{\{\s*(signature|sig)\s*:\s*([a-z0-9_-]+)\s*\}\}/gi, (_f, _k, key) => `<span class="sig-pill">✍ Signature: ${esc(key)}</span>`)
      .replace(/\{\{\s*date\s*:\s*([a-z0-9_-]+)\s*\}\}/gi, (_f, key) => `\`[Date: ${esc(key)}]\``)
      .replace(/\{\{\s*field\s*:\s*([a-z0-9_-]+)\s*:\s*([^}]+?)\s*\}\}/gi, (_f, key, label) => `<span class="field-pill">[${esc(label.trim())} — ${esc(key)}]</span>`);
    if (window.marked && window.DOMPurify) {
      const html = window.marked.parse(withPills, { breaks: true, gfm: true });
      const clean = window.DOMPurify.sanitize(html, {
        ADD_ATTR: ['class'],
        FORBID_ATTR: ['style'],
        FORBID_TAGS: ['style', 'form'],
      });
      return `<div class="md-body">${clean}</div>`;
    }
    return `<pre class="viewer-code">${esc(stripped)}</pre>`;
  }

  if (rawSrc.endsWith('/pdf') || PDF_EXTS.has(ext) || detectedMime === 'application/pdf') {
    badgeEl.textContent = 'PDF';
    badgeEl.classList.remove('hidden');
    mainEl.innerHTML = `<iframe class="viewer-pdf-frame" src="${esc(rawSrc)}" title="${esc(guessedName)}"></iframe>`;
    return;
  }

  if (IMG_EXTS.has(ext) || detectedMime.startsWith('image/')) {
    mainEl.innerHTML = `<div class="viewer-media-wrap"><img src="${esc(rawSrc)}" alt="${esc(guessedName)}" /></div>`;
    return;
  }

  if (VIDEO_EXTS.has(ext) || detectedMime.startsWith('video/')) {
    mainEl.innerHTML = `<div class="viewer-media-wrap"><video src="${esc(rawSrc)}" controls></video></div>`;
    return;
  }

  if (TEXT_EXTS.has(ext) || detectedMime.startsWith('text/') || detectedMime === 'application/json') {
    try {
      const res = await fetch(rawSrc);
      if (!res.ok) {
        if (res.status === 401) {
          location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
          return;
        }
        throw new Error(`Failed to load file (${res.status})`);
      }
      const text = await res.text();
      printBtn.classList.remove('hidden');
      printBtn.addEventListener('click', () => window.print());

      if (ext === 'md') {
        mainEl.innerHTML = `<div class="viewer-doc-wrap"><article class="card viewer-doc-card">${renderMarkdown(text)}</article></div>`;
      } else {
        mainEl.innerHTML = `<div class="viewer-doc-wrap"><section class="card viewer-doc-card"><pre class="viewer-code">${esc(text)}</pre></section></div>`;
      }
    } catch (err) {
      showError(err.message);
    }
    return;
  }

  // Fallback for non-previewable binary files (e.g. .docx, .xlsx, .zip)
  mainEl.innerHTML = `
    <div class="viewer-doc-wrap">
      <section class="card" style="text-align:center;padding:36px 24px;">
        <h2 style="margin:0 0 8px;">${esc(guessedName)}</h2>
        <p class="muted" style="margin:0 0 18px;">This file type cannot be previewed directly in the browser.</p>
        <a class="btn btn-primary" href="${esc(downloadUrl)}" download="${esc(guessedName)}">Download File</a>
      </section>
    </div>`;
})();

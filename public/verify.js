'use strict';

(function () {
  const drop = document.getElementById('verify-drop');
  const fileInput = document.getElementById('verify-file-input');
  const resultEl = document.getElementById('verify-result');

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function sha256File(file) {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  async function verifyFile(file) {
    if (!file) return;
    resultEl.classList.remove('hidden');
    resultEl.innerHTML = '<p class="muted" style="margin:0;">Computing SHA-256 fingerprint locally…</p>';
    try {
      const hash = await sha256File(file);
      const res = await fetch('/api/verify-pdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha256: hash }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Verification failed (${res.status})`);

      if (!data.verified) {
        resultEl.innerHTML = `
          <div class="banner banner-err" style="margin:0;">
            <strong>No Matching Record Found</strong><br />
            The SHA-256 fingerprint of <strong>${esc(file.name)}</strong> does not match any finalized or signed PDF issued by Brivoson. The file may have been modified after signing or was not issued by Brivoson.
            <div class="mono" style="font-size:0.75rem;margin-top:8px;word-break:break-all;">SHA-256: ${esc(hash)}</div>
          </div>`;
        return;
      }

      const d = data.document;
      const signersHtml = (d.signers || [])
        .map((s) => `<li><strong>${esc(s.name)}</strong> — ${esc(s.status)}${s.signed_at ? ` (${esc(s.signed_at)} UTC)` : ''}</li>`)
        .join('');

      resultEl.innerHTML = `
        <div class="banner banner-ok" style="margin:0;">
          <strong>✓ Authentic Brivoson Document — Untampered</strong>
          <div class="verify-kv">
            <span class="muted">Document ID</span><strong class="mono">${esc(d.doc_key)}</strong>
            <span class="muted">Title</span><strong>${esc(d.title)}</strong>
            <span class="muted">Status</span><strong style="text-transform:uppercase;">${esc(d.status)}</strong>
            ${d.completed_at ? `<span class="muted">Completed</span><span>${esc(d.completed_at)} UTC</span>` : ''}
            <span class="muted">PDF SHA-256</span><span class="mono" style="font-size:0.76rem;word-break:break-all;">${esc(hash)}</span>
          </div>
          ${signersHtml ? `<div style="margin-top:10px;"><strong>Signers:</strong><ul style="margin:4px 0 0 18px;">${signersHtml}</ul></div>` : ''}
        </div>`;
    } catch (err) {
      resultEl.innerHTML = `<div class="banner banner-err" style="margin:0;">${esc(err.message)}</div>`;
    }
  }

  drop.addEventListener('click', () => fileInput.click());
  drop.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) verifyFile(fileInput.files[0]);
    fileInput.value = '';
  });
  drop.addEventListener('dragover', (e) => {
    e.preventDefault();
    drop.classList.add('drag');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('drag');
    const file = e.dataTransfer?.files?.[0];
    if (file) verifyFile(file);
  });
})();

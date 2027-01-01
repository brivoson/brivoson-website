'use strict';

(async function () {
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

  const parts = window.location.pathname.replace(/\/+$/, '').split('/');
  const docKey = decodeURIComponent(parts[parts.length - 1] || '');
  if (!docKey) return;

  const bannerEl = document.getElementById('studio-banner');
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
  let activeLineIndex = 0;
  let activeLineExcerpt = '';

  function renderMarkdownPreview() {
    const doc = state.document;
    const bodyEl = document.getElementById('paper-body');
    const cleanedMd = String(doc.content_md || '').replace(/<!--\s*contract-signers:[\s\S]*?-->/gi, '').trim();
    const rawHtml =
      window.marked && window.DOMPurify
        ? window.DOMPurify.sanitize(window.marked.parse(cleanedMd))
        : `<p style="white-space:pre-wrap;">${esc(cleanedMd)}</p>`;
    bodyEl.innerHTML = rawHtml;

    const openByIdx = new Set(
      (state.comments || []).filter((c) => c.status === 'open').map((c) => Number(c.section_index))
    );

    const blocks = bodyEl.querySelectorAll('h1, h2, h3, p, li, tr');
    blocks.forEach((el, idx) => {
      const text = (el.textContent || '').trim();
      if (!text) return;
      el.classList.add('commentable-block');
      if (openByIdx.has(idx)) el.classList.add('has-notes');
      el.dataset.sectionIndex = String(idx);

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'line-note-trigger';
      trigger.textContent = '+ Note';
      trigger.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openLineComposer(idx, text);
      });
      el.appendChild(trigger);

      el.addEventListener('click', () => {
        openLineComposer(idx, text);
      });
    });
  }

  function openLineComposer(idx, text) {
    activeLineIndex = idx;
    activeLineExcerpt = text.replace(/\+ Note$/, '').trim().slice(0, 180);
    document.getElementById('composer-excerpt').textContent = `"${activeLineExcerpt}"`;
    document.getElementById('line-comment-composer').classList.remove('hidden');
    document.getElementById('comment-body-input').focus();
  }

  function renderComments() {
    const listEl = document.getElementById('comments-list');
    const comments = state.comments || [];
    if (!comments.length) {
      listEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.82rem;">No line notes yet. Click any line on the contract to add one.</p>';
      return;
    }
    listEl.innerHTML = comments
      .map((c) => {
        const dt = c.created_at ? new Date(c.created_at + 'Z').toLocaleDateString('en-US') : '';
        const resolveBtn = state.is_admin
          ? `<button type="button" class="btn btn-sm" style="font-size:0.72rem;padding:2px 6px;" data-resolve-comment="${c.id}" data-next-status="${
              c.status === 'resolved' ? 'open' : 'resolved'
            }">${c.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>`
          : '';
        return `<div class="note-item ${c.status === 'resolved' ? 'resolved' : ''}">
          ${c.line_excerpt ? `<div class="note-excerpt">"${esc(c.line_excerpt)}"</div>` : ''}
          <div style="margin-bottom:4px;">${esc(c.body)}</div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
            <span class="muted" style="font-size:0.74rem;">${esc(c.author_name)} · ${esc(dt)} ${c.status === 'resolved' ? '· Resolved' : ''}</span>
            ${resolveBtn}
          </div>
        </div>`;
      })
      .join('');
  }

  function renderInvoices() {
    const listEl = document.getElementById('attached-invoices-list');
    const invs = state.invoices || [];
    if (!invs.length) {
      listEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.82rem;">No Stripe invoices attached to this contract yet.</p>';
      return;
    }
    listEl.innerHTML = invs
      .map((inv) => {
        const payLink = inv.hosted_invoice_url
          ? `<a href="${esc(inv.hosted_invoice_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Pay ↗</a>`
          : '';
        const pdfLink = inv.invoice_pdf
          ? `<a href="${esc(inv.invoice_pdf)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>`
          : '';
        return `<div class="note-item">
          <div style="display:flex;justify-content:space-between;gap:6px;">
            <strong class="mono">${esc(inv.invoice_number || inv.stripe_invoice_id)}</strong>
            <strong class="mono">${esc(fmtCentsUsd(inv.amount_cents))}</strong>
          </div>
          <div class="muted" style="font-size:0.78rem;margin:3px 0 6px;">${esc(inv.description)} · ${esc(String(inv.status || '').toUpperCase())}</div>
          <div style="display:flex;gap:6px;">${payLink}${pdfLink}</div>
        </div>`;
      })
      .join('');
  }

  function syncUi() {
    const doc = state.document;
    document.title = `${doc.doc_key} — ${doc.title} | Brivoson`;
    document.getElementById('studio-key').textContent = doc.doc_key;
    document.getElementById('studio-title').textContent = doc.title;
    document.getElementById('paper-doc-key').textContent = doc.doc_key;
    document.getElementById('paper-doc-status').textContent = String(doc.status || 'draft').toUpperCase();
    const badge = document.getElementById('studio-status-badge');
    badge.textContent = String(doc.status || 'draft').toUpperCase();
    badge.className = `badge ${doc.status === 'completed' ? 'badge-live' : 'badge-pending'}`;
    document.getElementById('download-pdf-btn').href = `/api/contracts/${encodeURIComponent(doc.doc_key)}/pdf`;

    const modeBtn = document.getElementById('toggle-mode-btn');
    const visBtn = document.getElementById('toggle-vis-btn');
    const adminDocsLink = document.getElementById('admin-docs-link');
    const adminBillCard = document.getElementById('admin-billing-card');

    if (state.is_admin) {
      if (doc.status === 'draft') {
        modeBtn.classList.remove('hidden');
        modeBtn.textContent = editMode ? 'Branded Preview' : 'Edit Markdown';
      } else {
        modeBtn.classList.add('hidden');
      }
      visBtn.classList.remove('hidden');
      visBtn.textContent = doc.client_visible ? 'Visible to Client (Hide)' : 'Hidden from Client (Show)';
      adminDocsLink.classList.remove('hidden');
      adminDocsLink.href = `/portal/admin/documents/${encodeURIComponent(doc.doc_key)}`;
      adminBillCard.classList.remove('hidden');

      document.getElementById('edit-title-input').value = doc.title;
      document.getElementById('edit-md-textarea').value = doc.content_md;
      document.getElementById('bill-total-usd').value = (doc.billing_total_cents / 100).toFixed(2);
      document.getElementById('bill-deposit-pct').value = String(doc.billing_deposit_pct ?? 50);
      document.getElementById('bill-monthly-usd').value = (doc.billing_monthly_cents / 100).toFixed(2);
      document.getElementById('bill-auto-invoice').checked = Boolean(doc.billing_auto_invoice);
    }

    document.getElementById('paper-preview-sheet').classList.toggle('hidden', editMode);
    document.getElementById('markdown-editor-panel').classList.toggle('hidden', !editMode);

    renderMarkdownPreview();
    renderComments();
    renderInvoices();
  }

  async function loadContract() {
    state = await api(`/api/contracts/${encodeURIComponent(docKey)}`);
    syncUi();
  }

  try {
    await loadContract();
  } catch (err) {
    showBanner(err.message, true);
    return;
  }

  document.getElementById('toggle-mode-btn').addEventListener('click', () => {
    editMode = !editMode;
    syncUi();
  });
  document.getElementById('cancel-edit-btn').addEventListener('click', () => {
    editMode = false;
    syncUi();
  });

  document.getElementById('save-md-btn').addEventListener('click', async () => {
    clearBanner();
    const btn = document.getElementById('save-md-btn');
    btn.disabled = true;
    try {
      await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: document.getElementById('edit-title-input').value.trim(),
          content_md: document.getElementById('edit-md-textarea').value,
        }),
      });
      editMode = false;
      showBanner('Saved contract Markdown and updated branded preview.');
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('toggle-vis-btn').addEventListener('click', async () => {
    clearBanner();
    try {
      const nextVis = !state.document.client_visible;
      await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
        method: 'PATCH',
        body: JSON.stringify({ client_visible: nextVis }),
      });
      showBanner(nextVis ? 'Contract is now visible to the customer.' : 'Contract is now hidden from the customer.');
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  document.getElementById('composer-cancel-btn').addEventListener('click', () => {
    document.getElementById('line-comment-composer').classList.add('hidden');
  });

  document.getElementById('comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    const body = document.getElementById('comment-body-input').value.trim();
    if (!body) return;
    try {
      await api(`/api/contracts/${encodeURIComponent(docKey)}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          section_index: activeLineIndex,
          line_excerpt: activeLineExcerpt,
          body,
        }),
      });
      document.getElementById('comment-body-input').value = '';
      document.getElementById('line-comment-composer').classList.add('hidden');
      showBanner('Added line note to contract.');
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  document.getElementById('comments-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-resolve-comment]');
    if (!btn) return;
    try {
      await api(`/api/contracts/${encodeURIComponent(docKey)}/comments/${btn.dataset.resolveComment}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: btn.dataset.nextStatus }),
      });
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  document.getElementById('billing-terms-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    try {
      await api(`/api/contracts/${encodeURIComponent(docKey)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          billing_total_cents: Math.round(Number(document.getElementById('bill-total-usd').value || 0) * 100),
          billing_deposit_pct: Number(document.getElementById('bill-deposit-pct').value || 50),
          billing_monthly_cents: Math.round(Number(document.getElementById('bill-monthly-usd').value || 0) * 100),
          billing_auto_invoice: document.getElementById('bill-auto-invoice').checked,
        }),
      });
      showBanner('Saved contract billing terms.');
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    }
  });

  document.getElementById('gen-deposit-inv-btn').addEventListener('click', async () => {
    clearBanner();
    const btn = document.getElementById('gen-deposit-inv-btn');
    btn.disabled = true;
    try {
      const totalUsd = Number(document.getElementById('bill-total-usd').value || 0);
      const pct = Number(document.getElementById('bill-deposit-pct').value || 50);
      const depUsd = Number(((totalUsd * pct) / 100).toFixed(2));
      if (depUsd <= 0) {
        showBanner('Set a Total Build ($) greater than 0 to generate a deposit invoice (for $0 courtesy builds, use the Monthly Link button below).', true);
        return;
      }
      const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/invoices`, {
        method: 'POST',
        body: JSON.stringify({ billing_kind: 'deposit', amount_usd: depUsd }),
      });
      showBanner(`Generated & attached Stripe invoice ${res.invoice?.invoice_number || ''} (${fmtCentsUsd(res.invoice?.amount_cents)}).`);
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('gen-monthly-sub-btn').addEventListener('click', async () => {
    clearBanner();
    const btn = document.getElementById('gen-monthly-sub-btn');
    btn.disabled = true;
    try {
      const monthlyUsd = Number(document.getElementById('bill-monthly-usd').value || 0);
      if (monthlyUsd <= 0) {
        showBanner('Set a Monthly Fee ($/mo) greater than 0 first.', true);
        return;
      }
      const res = await api(`/api/contracts/${encodeURIComponent(docKey)}/subscription`, {
        method: 'POST',
        body: JSON.stringify({ amount_usd: monthlyUsd, trial_days: 30, plan_name: 'Monthly AI & Hosting Starter Plan' }),
      });
      document.getElementById('sub-checkout-url').textContent = res.url;
      document.getElementById('sub-checkout-open').href = res.url;
      document.getElementById('sub-checkout-box').classList.remove('hidden');
      showBanner(`Created $${monthlyUsd.toFixed(2)}/mo Stripe checkout link with 30-day free trial!`);
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });
})();

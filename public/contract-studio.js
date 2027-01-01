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
  let liveStubValues = {};
  let activeComposerIndex = null;
  let activeComposerExcerpt = '';

  function applyStubsToHtml(html) {
    let out = html;
    const stubs = state?.document?.stubs || [];
    for (const token of stubs) {
      const val = String(liveStubValues[token] || '').trim();
      const replacement = val
        ? `<span class="stub-filled-highlight" title="${esc(token)}">${esc(val)}</span>`
        : `<span class="stub-unfilled-highlight" title="Fill in right sidebar">${esc(token)}</span>`;
      out = out.split(esc(token)).join(replacement);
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
    return { roots, bySection, repliesByParent };
  }

  function buildInlineThreadElement(idx, threads, showComposer) {
    const wrap = document.createElement('div');
    wrap.className = 'inline-thread-wrap';
    wrap.dataset.inlineSection = String(idx);

    for (const t of threads) {
      const box = document.createElement('div');
      box.className = `inline-thread-box ${t.status === 'resolved' ? 'resolved-thread' : ''}`;
      box.id = `inline-note-${t.id}`;
      const dt = t.created_at ? new Date(t.created_at + 'Z').toLocaleDateString('en-US') : '';
      const resolveBtn = state.is_admin
        ? `<button type="button" class="btn btn-sm" style="font-size:11px;padding:2px 8px;" data-resolve-comment="${t.id}" data-next-status="${
            t.status === 'resolved' ? 'open' : 'resolved'
          }">${t.status === 'resolved' ? 'Reopen' : 'Resolve'}</button>`
        : '';

      const repliesHtml = (t.replies || [])
        .map((rep) => {
          const rdt = rep.created_at ? new Date(rep.created_at + 'Z').toLocaleDateString('en-US') : '';
          return `<div class="inline-reply-item">
            <div>${esc(rep.body)}</div>
            <div style="font-size:11px;color:#64748b;margin-top:2px;"><strong>${esc(rep.author_name)}</strong> (${esc(rep.author_role)}) · ${esc(rdt)}</div>
          </div>`;
        })
        .join('');

      box.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
          <span style="font-size:11px;color:#64748b;"><strong>${esc(t.author_name)}</strong> (${esc(t.author_role)}) · ${esc(dt)} ${
            t.status === 'resolved' ? '· ✓ Resolved' : '· Open'
          }</span>
          ${resolveBtn}
        </div>
        <div style="font-weight:500;">${esc(t.body)}</div>
        ${repliesHtml}
        ${
          t.status === 'open'
            ? `<form data-reply-form="${t.id}" style="margin-top:8px;">
                <textarea rows="2" placeholder="Write a reply to this note…" required></textarea>
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                  <button type="submit" class="btn btn-sm btn-primary" style="font-size:11px;padding:3px 10px;">Reply</button>
                </div>
              </form>`
            : ''
        }
      `;
      wrap.appendChild(box);
    }

    if (showComposer) {
      const comp = document.createElement('div');
      comp.className = 'inline-thread-box';
      comp.innerHTML = `
        <div style="font-weight:700;font-size:12px;margin-bottom:4px;color:#b45309;">Add Note on This Line</div>
        <form data-new-note-form="${idx}">
          <textarea rows="2" placeholder="Explain what you'd like changed or clarified on this line…" required></textarea>
          <div style="display:flex;justify-content:flex-end;gap:6px;">
            <button type="button" class="btn btn-sm" data-cancel-inline-composer="1" style="font-size:11px;padding:3px 10px;">Cancel</button>
            <button type="submit" class="btn btn-sm btn-primary" style="font-size:11px;padding:3px 10px;">Post Note</button>
          </div>
        </form>
      `;
      wrap.appendChild(comp);
    }

    return wrap;
  }

  function renderMarkdownPreview() {
    const doc = state.document;
    const bodyEl = document.getElementById('paper-body');
    const cleanedMd = String(doc.content_md || '').replace(/<!--\s*contract-signers:[\s\S]*?-->/gi, '').trim();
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
      const hasOpen = threads.some((t) => t.status === 'open');
      el.classList.add('commentable-block');
      if (hasOpen) el.classList.add('has-notes');
      el.dataset.sectionIndex = String(idx);

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'line-note-trigger';
      trigger.textContent = '+ Note';
      trigger.addEventListener('click', (ev) => {
        ev.stopPropagation();
        activeComposerIndex = idx;
        activeComposerExcerpt = text.replace(/\+ Note$/, '').trim().slice(0, 180);
        renderMarkdownPreview();
        const ta = bodyEl.querySelector(`[data-new-note-form="${idx}"] textarea`);
        if (ta) ta.focus();
      });
      el.appendChild(trigger);

      el.addEventListener('click', (ev) => {
        if (ev.target.closest('.inline-thread-wrap')) return;
        activeComposerIndex = idx;
        activeComposerExcerpt = text.replace(/\+ Note$/, '').trim().slice(0, 180);
        renderMarkdownPreview();
        const ta = bodyEl.querySelector(`[data-new-note-form="${idx}"] textarea`);
        if (ta) ta.focus();
      });

      const showComposer = activeComposerIndex === idx;
      if (threads.length > 0 || showComposer) {
        const inlineEl = buildInlineThreadElement(idx, threads, showComposer);
        // For table rows, insert cleanly after the parent table so table layout stays valid; otherwise right after the block!
        if (el.tagName === 'TR') {
          const tbl = el.closest('table');
          if (tbl && tbl.parentNode) tbl.parentNode.insertBefore(inlineEl, tbl.nextSibling);
        } else if (el.parentNode) {
          el.parentNode.insertBefore(inlineEl, el.nextSibling);
        }
      }
    });
  }

  function renderStubsCard() {
    const stubs = state?.document?.stubs || [];
    const card = document.getElementById('stubs-card');
    const wrap = document.getElementById('stubs-inputs-wrap');
    if (!stubs.length) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const disabled = state.document.status === 'completed' || state.document.status === 'voided';
    wrap.innerHTML = stubs
      .map((token, i) => {
        const label = token.slice(1, -1);
        const val = liveStubValues[token] || '';
        return `<div class="field-mini">
          <label for="stub-in-${i}">${esc(label)}</label>
          <input type="text" id="stub-in-${i}" data-stub-token="${esc(token)}" value="${esc(val)}" placeholder="Enter ${esc(label.toLowerCase())}…" ${
            disabled ? 'disabled' : ''
          } />
        </div>`;
      })
      .join('');
    document.getElementById('save-stubs-btn').classList.toggle('hidden', disabled);
  }

  function renderSigningGate() {
    const el = document.getElementById('signing-gate-body');
    const { roots } = groupThreads();
    const openNotes = roots.filter((r) => r.status === 'open').length;
    const stubs = state?.document?.stubs || [];
    const unfilled = stubs.filter((t) => !String(liveStubValues[t] || '').trim());
    const canSign = openNotes === 0 && unfilled.length === 0;

    el.innerHTML = `
      <div style="margin-bottom:6px;">
        <span class="badge ${canSign ? 'badge-live' : 'badge-pending'}">${
          canSign ? '✓ Ready to Sign' : 'Action Needed Before Signing'
        }</span>
      </div>
      <div style="margin-bottom:4px;">${
        openNotes === 0
          ? '✓ All line notes resolved'
          : `⚠ <strong>${openNotes}</strong> open line note${openNotes === 1 ? '' : 's'} must be resolved`
      }</div>
      <div>${
        unfilled.length === 0
          ? '✓ All bracketed details completed'
          : `⚠ <strong>${unfilled.length}</strong> bracketed blank${unfilled.length === 1 ? '' : 's'} remaining`
      }</div>
    `;
  }

  function renderCommentsSidebar() {
    const listEl = document.getElementById('comments-list');
    const { roots } = groupThreads();
    const openCount = roots.filter((r) => r.status === 'open').length;
    document.getElementById('open-notes-count').textContent = String(openCount);

    if (!roots.length) {
      listEl.innerHTML = '<p class="muted" style="margin:0;font-size:0.82rem;">No line notes yet. Click any line on the contract to add one.</p>';
      return;
    }
    listEl.innerHTML = roots
      .map((c) => {
        const replyCount = (state.comments || []).filter((x) => x.parent_id === c.id).length;
        return `<div class="note-item ${c.status === 'resolved' ? 'resolved' : ''}" data-jump-note="${c.id}" style="cursor:pointer;">
          ${c.line_excerpt ? `<div class="note-excerpt">"${esc(c.line_excerpt.slice(0, 90))}"</div>` : ''}
          <div style="margin-bottom:4px;">${esc(c.body)}</div>
          <div class="muted" style="font-size:0.74rem;">${esc(c.author_name)} · ${
            c.status === 'resolved' ? '✓ Resolved' : 'Open'
          }${replyCount ? ` · ${replyCount} repl${replyCount === 1 ? 'y' : 'ies'}` : ''} · <strong>Jump to line ↓</strong></div>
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

    renderStubsCard();
    renderSigningGate();
    renderMarkdownPreview();
    renderCommentsSidebar();
    renderInvoices();
  }

  async function loadContract() {
    state = await api(`/api/contracts/${encodeURIComponent(docKey)}`);
    liveStubValues = { ...(state.document?.stub_values || {}) };
    syncUi();
  }

  try {
    await loadContract();
  } catch (err) {
    showBanner(err.message, true);
    return;
  }

  // Live preview update as user types into any bracketed stub box
  document.getElementById('stubs-inputs-wrap').addEventListener('input', (e) => {
    const inp = e.target.closest('[data-stub-token]');
    if (!inp) return;
    liveStubValues[inp.dataset.stubToken] = inp.value;
    renderSigningGate();
    renderMarkdownPreview();
  });

  document.getElementById('stubs-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearBanner();
    const btn = document.getElementById('save-stubs-btn');
    btn.disabled = true;
    try {
      await api(`/api/contracts/${encodeURIComponent(docKey)}/stubs`, {
        method: 'PATCH',
        body: JSON.stringify({ stub_values: liveStubValues }),
      });
      showBanner('Saved bracketed contract details — preview & PDF updated!');
      await loadContract();
    } catch (err) {
      showBanner(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  // Inline note posting, replying, resolving & canceling right inside the contract paper
  const paperBody = document.getElementById('paper-body');
  paperBody.addEventListener('click', async (e) => {
    const cancelBtn = e.target.closest('[data-cancel-inline-composer]');
    if (cancelBtn) {
      e.stopPropagation();
      activeComposerIndex = null;
      renderMarkdownPreview();
      return;
    }
    const resBtn = e.target.closest('[data-resolve-comment]');
    if (resBtn) {
      e.stopPropagation();
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/comments/${resBtn.dataset.resolveComment}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: resBtn.dataset.nextStatus }),
        });
        await loadContract();
      } catch (err) {
        showBanner(err.message, true);
      }
    }
  });

  paperBody.addEventListener('submit', async (e) => {
    const newForm = e.target.closest('[data-new-note-form]');
    if (newForm) {
      e.preventDefault();
      clearBanner();
      const idx = Number(newForm.dataset.newNoteForm);
      const body = newForm.querySelector('textarea').value.trim();
      if (!body) return;
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/comments`, {
          method: 'POST',
          body: JSON.stringify({
            section_index: idx,
            line_excerpt: activeComposerExcerpt,
            body,
          }),
        });
        activeComposerIndex = null;
        showBanner('Added note right next to the selected line.');
        await loadContract();
      } catch (err) {
        showBanner(err.message, true);
      }
      return;
    }

    const replyForm = e.target.closest('[data-reply-form]');
    if (replyForm) {
      e.preventDefault();
      clearBanner();
      const parentId = Number(replyForm.dataset.replyForm);
      const body = replyForm.querySelector('textarea').value.trim();
      if (!body) return;
      try {
        await api(`/api/contracts/${encodeURIComponent(docKey)}/comments`, {
          method: 'POST',
          body: JSON.stringify({ parent_id: parentId, body }),
        });
        showBanner('Posted reply.');
        await loadContract();
      } catch (err) {
        showBanner(err.message, true);
      }
    }
  });

  // Clicking any note in the sidebar jumps straight to that inline note on the contract!
  document.getElementById('comments-list').addEventListener('click', (e) => {
    const item = e.target.closest('[data-jump-note]');
    if (!item) return;
    if (editMode) {
      editMode = false;
      syncUi();
    }
    const target = document.getElementById(`inline-note-${item.dataset.jumpNote}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });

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
        body: JSON.stringify({ amount_usd: monthlyUsd, trial_days: 30, plan_name: 'Monthly AI Assistants Starter Plan' }),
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

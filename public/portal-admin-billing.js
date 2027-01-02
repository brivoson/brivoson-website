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

  const msgEl = document.getElementById('billing-msg');
  function showMsg(text, isError = false) {
    msgEl.textContent = text;
    msgEl.className = `banner ${isError ? 'banner-err' : 'banner-ok'}`;
    msgEl.classList.remove('hidden');
  }
  function clearMsg() {
    msgEl.classList.add('hidden');
  }

  let projects = [];
  let selectedSlug = '';

  try {
    const session = await api('/api/auth/me');
    if (window.initAdminShell) window.initAdminShell(session.user);
    projects = await api('/api/portal/projects');
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  const projSel = document.getElementById('billing-project-select');
  const qs = new URLSearchParams(window.location.search);
  const requestedSlug = qs.get('project') || '';

  if (!projects.length) {
    projSel.innerHTML = '<option value="">No client projects yet</option>';
    return;
  }

  selectedSlug = projects.some((p) => p.slug === requestedSlug) ? requestedSlug : projects[0].slug;
  projSel.innerHTML = projects
    .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`)
    .join('');
  projSel.value = selectedSlug;

  function syncLinks() {
    const back = document.getElementById('back-to-client-portal');
    if (back) back.href = `/portal/${encodeURIComponent(selectedSlug)}`;
    const nextUrl = `/portal/admin/billing?project=${encodeURIComponent(selectedSlug)}`;
    if (window.location.pathname + window.location.search !== nextUrl) {
      history.replaceState(null, '', nextUrl);
    }
  }

  async function loadSummary() {
    if (!selectedSlug) return;
    syncLinks();
    document.getElementById('sub-link-result').classList.add('hidden');
    document.getElementById('inv-link-result').classList.add('hidden');

    const subsBody = document.querySelector('#admin-subs-table tbody');
    const invBody = document.querySelector('#admin-invoices-table tbody');
    const badge = document.getElementById('stripe-mode-badge');
    const pill = document.getElementById('stripe-customer-pill');
    const linkForm = document.getElementById('link-customer-form');

    try {
      const data = await api(`/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/summary`);
      badge.textContent = !data.configured ? 'Not Configured' : data.mode === 'test' ? 'Stripe Test' : 'Stripe Live';
      badge.className = `badge ${data.configured ? 'badge-live' : 'badge-pending'}`;
      pill.textContent = data.stripe_customer_id ? `Customer: ${data.stripe_customer_id}` : 'No Stripe Customer linked yet';
      linkForm.classList.toggle('hidden', !data.configured || Boolean(data.stripe_customer_id));

      const subs = Array.isArray(data.subscriptions) ? data.subscriptions : [];
      subsBody.innerHTML = subs.length
        ? subs
            .map((s) => {
              const renew = s.current_period_end ? new Date(s.current_period_end).toLocaleDateString('en-US') : '—';
              const stClass = s.status === 'active' || s.status === 'trialing' ? 'badge-live' : 'badge-pending';
              return `<tr>
                <td><strong>${esc(s.plan_name)}</strong></td>
                <td class="mono"><strong>${esc(fmtCentsUsd(s.amount_cents))}/${esc(s.interval || 'mo')}</strong></td>
                <td><span class="badge ${stClass}">${esc(String(s.status || '').toUpperCase())}</span></td>
                <td class="muted">${esc(renew)}</td>
              </tr>`;
            })
            .join('')
        : '<tr><td colspan="4" class="muted">No active monthly subscriptions yet for this client.</td></tr>';

      const invs = Array.isArray(data.invoices) ? data.invoices : [];
      invBody.innerHTML = invs.length
        ? invs
            .map((inv) => {
              const dt = inv.created ? new Date(inv.created).toLocaleDateString('en-US') : '—';
              const st = String(inv.status || 'draft');
              const stClass = st === 'paid' ? 'badge-live' : st === 'open' ? 'badge-pending' : '';
              const amt = fmtCentsUsd(st === 'paid' ? inv.amount_paid : inv.total || inv.amount_due);
              const payBtn =
                st === 'open' && inv.hosted_invoice_url
                  ? `<a href="${esc(inv.hosted_invoice_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-primary">Pay Invoice ↗</a>`
                  : '';
              const pdfUrl = inv.id
                ? `/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/invoices/${encodeURIComponent(inv.id)}/pdf`
                : inv.invoice_pdf;
              const pdfBtn = inv.invoice_pdf
                ? `<a href="${esc(pdfUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">PDF ↗</a>`
                : '';
              return `<tr>
                <td class="mono">${esc(inv.number)}</td>
                <td>${esc(inv.description)}</td>
                <td class="muted">${esc(dt)}</td>
                <td><span class="badge ${stClass}">${esc(st.toUpperCase())}</span></td>
                <td class="mono"><strong>${esc(amt)}</strong></td>
                <td style="text-align:right;white-space:nowrap;display:flex;gap:6px;justify-content:flex-end;">${payBtn}${pdfBtn}</td>
              </tr>`;
            })
            .join('')
        : '<tr><td colspan="6" class="muted">No invoices yet for this client.</td></tr>';
    } catch (err) {
      showMsg(err.message, true);
    }
  }

  projSel.addEventListener('change', () => {
    selectedSlug = projSel.value;
    clearMsg();
    loadSummary();
  });

  document.getElementById('refresh-billing-btn').addEventListener('click', loadSummary);

  document.getElementById('open-stripe-portal-btn').addEventListener('click', async () => {
    clearMsg();
    try {
      const res = await api(`/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/portal-session`, {
        method: 'POST',
      });
      if (res.url) window.open(res.url, '_blank', 'noopener,noreferrer');
      else showMsg(res.message || 'Stripe Billing Portal unavailable.', true);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.getElementById('link-customer-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const btn = document.getElementById('link-customer-submit');
    btn.disabled = true;
    try {
      const email = document.getElementById('link-customer-email').value.trim();
      const res = await api(`/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/customer`, {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      showMsg(`Linked Stripe Customer ${res.stripe_customer_id}.`);
      await loadSummary();
    } catch (err) {
      showMsg(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('subscription-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const btn = document.getElementById('sub-submit-btn');
    btn.disabled = true;
    try {
      const plan_name = document.getElementById('sub-plan-name').value.trim();
      const amount_usd = Number(document.getElementById('sub-amount-usd').value);
      const email = document.getElementById('sub-client-email').value.trim();
      const res = await api(`/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/subscriptions/checkout`, {
        method: 'POST',
        body: JSON.stringify({ plan_name, amount_usd, email }),
      });
      document.getElementById('sub-link-url').textContent = res.url;
      document.getElementById('open-sub-link-btn').href = res.url;
      document.getElementById('sub-link-result').classList.remove('hidden');
      showMsg(`Generated monthly subscription checkout link ($${amount_usd.toFixed(2)}/mo).`);
      await loadSummary();
      document.getElementById('sub-link-result').classList.remove('hidden');
    } catch (err) {
      showMsg(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('copy-sub-link-btn').addEventListener('click', async () => {
    const url = document.getElementById('sub-link-url').textContent;
    if (url) {
      await navigator.clipboard.writeText(url);
      showMsg('Copied monthly subscription checkout link to clipboard.');
    }
  });

  document.getElementById('invoice-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const btn = document.getElementById('inv-submit-btn');
    btn.disabled = true;
    try {
      const description = document.getElementById('inv-description').value.trim();
      const amount_usd = Number(document.getElementById('inv-amount-usd').value);
      const days_until_due = Number(document.getElementById('inv-due-days').value) || 15;
      const email = document.getElementById('inv-client-email').value.trim();
      const res = await api(`/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/invoices`, {
        method: 'POST',
        body: JSON.stringify({ description, amount_usd, days_until_due, email }),
      });
      const inv = res.invoice || {};
      document.getElementById('inv-result-heading').textContent = `Invoice ${inv.number || ''} (${fmtCentsUsd(inv.total)}) Created`;
      document.getElementById('inv-link-url').textContent = inv.hosted_invoice_url || '';
      document.getElementById('open-inv-link-btn').href = inv.hosted_invoice_url || '#';
      const createdPdfUrl = inv.id
        ? `/api/portal/projects/${encodeURIComponent(selectedSlug)}/billing/invoices/${encodeURIComponent(inv.id)}/pdf`
        : inv.invoice_pdf || '#';
      document.getElementById('open-inv-pdf-btn').href = createdPdfUrl;
      showMsg(`Created and finalized invoice ${inv.number || ''}.`);
      await loadSummary();
      document.getElementById('inv-link-result').classList.remove('hidden');
    } catch (err) {
      showMsg(err.message, true);
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('copy-inv-link-btn').addEventListener('click', async () => {
    const url = document.getElementById('inv-link-url').textContent;
    if (url) {
      await navigator.clipboard.writeText(url);
      showMsg('Copied Pay Invoice link to clipboard.');
    }
  });

  await loadSummary();
})();

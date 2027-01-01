'use strict';

(async function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(n) {
    return Number(n || 0).toLocaleString('en-US');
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

  const msgEl = document.getElementById('cb-msg');
  function showMsg(text, isError = false) {
    msgEl.textContent = text;
    msgEl.className = `banner ${isError ? 'banner-err' : 'banner-ok'}`;
    msgEl.classList.remove('hidden');
  }

  let meta = null;
  let accounts = [];
  let bots = [];
  let selectedSlug = '';

  try {
    const session = await api('/api/auth/me');
    if (window.initAdminShell) window.initAdminShell(session.user);
    meta = await api('/api/portal/admin/chatbots/meta');
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  function getSelectedAccount() {
    return accounts.find((a) => a.project_slug === selectedSlug) || null;
  }

  function statusPill(status) {
    const s = String(status || 'active');
    if (s === 'active') return '<span class="pill pill-on">Active</span>';
    if (s === 'past_due') return '<span class="pill pill-warn">Past Due</span>';
    if (s === 'paused') return '<span class="pill pill-off">Paused</span>';
    return '<span class="pill pill-danger">Suspended</span>';
  }

  function expiryBadge(expiresAt) {
    if (!expiresAt) return '';
    const exp = Date.parse(expiresAt);
    if (Number.isNaN(exp)) return `<span class="pill">Exp: ${esc(expiresAt)}</span>`;
    const days = Math.ceil((exp - Date.now()) / 86400000);
    if (days < 0) return `<span class="pill pill-danger">Expired ${esc(expiresAt)}</span>`;
    if (days <= 30) return `<span class="pill pill-warn">Expires in ${days}d</span>`;
    return `<span class="pill">Exp ${esc(expiresAt)}</span>`;
  }

  function populateDropdowns() {
    const projSel = document.getElementById('bm-project');
    projSel.innerHTML = (meta.projects || [])
      .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`)
      .join('');

    const providerOptions = (meta.providers || [])
      .map((p) => `<option value="${p.id}">${esc(p.label)} (${esc(p.provider)})</option>`)
      .join('');

    document.getElementById('bm-provider').innerHTML =
      '<option value="">— Inherit Customer Account Default Key —</option>' + providerOptions;
    document.getElementById('am-provider').innerHTML =
      '<option value="">— None —</option>' + providerOptions;

    const modelSel = document.getElementById('bm-model-select');
    if (modelSel) {
      const models = meta.models || [];
      modelSel.innerHTML =
        models
          .map((m) => {
            const caps = [m.supports_tools ? 'Tools' : '', m.supports_vision ? 'Vision' : ''].filter(Boolean).join('+');
            return `<option value="${esc(m.model_id)}">${esc(m.label)} ($${m.input_per_m}/$${m.output_per_m} · ${caps})</option>`;
          })
          .join('') + '<option value="__custom__">Custom model ID…</option>';
    }
  }

  function renderCustomerSelector() {
    const sel = document.getElementById('customer-select');
    const emptyEl = document.getElementById('no-accounts-empty');
    const detailEl = document.getElementById('account-detail');
    const actionsEl = document.getElementById('account-actions');

    if (!accounts.length) {
      selectedSlug = '';
      sel.innerHTML = '<option value="">— No customer accounts yet —</option>';
      emptyEl.classList.remove('hidden');
      detailEl.classList.add('hidden');
      actionsEl.classList.add('hidden');
      return;
    }

    emptyEl.classList.add('hidden');
    if (!selectedSlug || !accounts.some((a) => a.project_slug === selectedSlug)) {
      selectedSlug = accounts[0].project_slug;
    }

    sel.innerHTML = accounts
      .map((a) => {
        const label = `${a.project_name} — ${String(a.tier || 'pro').toUpperCase()} · ${a.billing_status} (${fmtNum(a.total_credits_remaining)} cr left)`;
        return `<option value="${esc(a.project_slug)}"${a.project_slug === selectedSlug ? ' selected' : ''}>${esc(label)}</option>`;
      })
      .join('');

    renderSelectedAccountCard();
  }

  function renderSelectedAccountCard() {
    const acc = getSelectedAccount();
    const detailEl = document.getElementById('account-detail');
    const actionsEl = document.getElementById('account-actions');
    if (!acc) {
      detailEl.classList.add('hidden');
      actionsEl.classList.add('hidden');
      return;
    }

    detailEl.classList.remove('hidden');
    actionsEl.classList.remove('hidden');

    document.getElementById('acc-tier-status').innerHTML =
      `${esc(String(acc.tier || 'pro').toUpperCase())} ${statusPill(acc.billing_status)}`;
    document.getElementById('acc-markup-policy').textContent =
      `${acc.markup_multiplier}× markup · ${String(acc.overage_policy || '').replace(/_/g, ' ')}`;

    const allowance = Number(acc.monthly_credit_allowance || 0);
    const used = Number(acc.monthly_credits_used || 0);
    document.getElementById('acc-monthly-credits').textContent =
      allowance > 0 ? `${fmtNum(used)} / ${fmtNum(allowance)} cr` : `${fmtNum(used)} cr (∞)`;

    const pct = allowance > 0 ? Math.min(100, Math.round((used / allowance) * 100)) : 0;
    const fill = document.getElementById('acc-progress-fill');
    fill.style.width = `${pct}%`;
    fill.className = `progress-fill${pct >= 95 ? ' danger' : pct >= 75 ? ' warn' : ''}`;

    document.getElementById('acc-topup-credits').textContent = `${fmtNum(acc.topup_credits_balance)} cr`;
    document.getElementById('acc-default-key').textContent = acc.default_provider_label
      ? `${acc.default_provider_label} (${acc.default_provider_type})`
      : 'None assigned';
    document.getElementById('acc-domain').textContent = acc.project_domain || acc.project_slug;
    document.getElementById('acc-notes-input').value = acc.notes || '';

    const toggleBtn = document.getElementById('toggle-status-btn');
    if (acc.billing_status === 'active') {
      toggleBtn.textContent = 'Pause Account';
      toggleBtn.dataset.nextStatus = 'paused';
    } else {
      toggleBtn.textContent = 'Activate Account';
      toggleBtn.dataset.nextStatus = 'active';
    }
  }

  function renderProviders() {
    const tbody = document.querySelector('#providers-table tbody');
    if (!meta.providers.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">No LLM provider keys added yet. Click "+ Add LLM Key" above.</td></tr>';
      return;
    }
    tbody.innerHTML = meta.providers
      .map((p) => {
        const metaBadges = [
          p.spend_limit_usd != null ? `<span class="pill">$${fmtNum(p.spend_limit_usd)} limit</span>` : '',
          expiryBadge(p.expires_at),
        ]
          .filter(Boolean)
          .join(' ');
        const notesHtml = p.notes ? `<div class="key-notes muted" style="margin-top:4px;">${esc(p.notes)}</div>` : '';
        return `<tr>
          <td><strong>${esc(p.label)}</strong></td>
          <td><span class="pill">${esc(p.provider)}</span></td>
          <td class="mono muted">${esc(p.key_hint)}</td>
          <td>${metaBadges || (!p.notes ? '<span class="muted">—</span>' : '')}${notesHtml}</td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn btn-sm" data-edit-provider="${p.id}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-provider="${p.id}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }

  function renderBots() {
    const acc = getSelectedAccount();
    document.getElementById('bots-heading').textContent = acc
      ? `Chatbots — ${acc.project_name}`
      : 'Configured Chatbots';
    document.getElementById('bots-subhead').textContent = acc
      ? `Showing ${bots.length} chatbot${bots.length === 1 ? '' : 's'} for ${acc.project_name}`
      : 'Create or select a customer account above';

    const tbody = document.querySelector('#bots-table tbody');
    if (!acc) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">Select or create a customer account above to manage chatbots.</td></tr>';
      return;
    }
    if (!bots.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No chatbots configured for ${esc(acc.project_name)} yet. Click "+ New Chatbot" above.</td></tr>`;
      return;
    }
    tbody.innerHTML = bots
      .map((b) => {
        const enabledSkills = Object.entries(b.skills || {})
          .filter(([, v]) => v.enabled)
          .map(([k]) => `<span class="pill">${esc(k)}</span>`)
          .join(' ');
        const keyDisplay = b.provider_label
          ? esc(b.provider_label)
          : b.account_provider_label
            ? `${esc(b.account_provider_label)} (account default)`
            : 'No key assigned';
        return `<tr>
          <td>
            <strong>${esc(b.name)}</strong>
            <div class="muted" style="font-size:0.78rem;"><span class="mono">${esc(b.slug)}</span></div>
          </td>
          <td>
            <div class="mono">${esc(b.model_id)}</div>
            <div class="muted" style="font-size:0.76rem;">${keyDisplay}</div>
          </td>
          <td>${enabledSkills || '<span class="muted">None</span>'}</td>
          <td>
            <div class="mono">${fmtNum(b.month_credits_used)} cr</div>
            <div class="muted" style="font-size:0.75rem;">${b.month_messages_used} / ${b.monthly_message_limit || '∞'} msgs</div>
          </td>
          <td><span class="pill ${b.enabled ? 'pill-on' : 'pill-off'}">${b.enabled ? 'Active' : 'Disabled'}</span></td>
          <td style="text-align:right;white-space:nowrap;">
            <button type="button" class="btn btn-sm" data-skills-bot="${b.id}">Skills</button>
            <button type="button" class="btn btn-sm" data-edit-bot="${b.id}">Edit</button>
            <button type="button" class="btn btn-sm btn-danger" data-del-bot="${b.id}">Delete</button>
          </td>
        </tr>`;
      })
      .join('');
  }

  async function loadFilteredBots() {
    if (!selectedSlug) {
      bots = [];
      renderBots();
      return;
    }
    bots = await api(`/api/portal/admin/chatbots?project=${encodeURIComponent(selectedSlug)}`);
    renderBots();
  }

  async function loadWidgetTokens() {
    const tbody = document.querySelector('#widget-tokens-table tbody');
    const heading = document.getElementById('widget-tokens-heading');
    const acc = getSelectedAccount();
    if (!tbody) return;
    if (!acc || !selectedSlug) {
      if (heading) heading.textContent = 'Website Widget API Tokens';
      tbody.innerHTML = '<tr><td colspan="5" class="muted">Select a customer account above.</td></tr>';
      return;
    }
    if (heading) heading.textContent = `Website Widget API Tokens — ${acc.project_name}`;
    try {
      const list = await api(`/api/portal/admin/chatbots/accounts/${encodeURIComponent(selectedSlug)}/tokens`);
      if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="5" class="muted">No active widget tokens for ${esc(acc.project_name)} yet. Click "+ Create Widget Token" or "Provision to Staging" above.</td></tr>`;
        return;
      }
      tbody.innerHTML = list
        .map(
          (t) => `<tr>
            <td><strong>${esc(t.name)}</strong></td>
            <td class="mono muted">${esc(t.token_prefix)}…</td>
            <td class="muted">${t.last_used_at ? esc(t.last_used_at) : 'Never'}</td>
            <td><span class="pill pill-on">${esc(t.status)}</span></td>
            <td style="text-align:right;">
              <button type="button" class="btn btn-sm btn-danger" data-revoke-widget-token="${t.id}">Revoke</button>
            </td>
          </tr>`
        )
        .join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="5" class="muted">${esc(err.message)}</td></tr>`;
    }
  }

  const wtReveal = document.getElementById('widget-token-reveal');
  const wtSnippet = document.getElementById('widget-token-snippet');
  if (document.getElementById('widget-token-reveal-dismiss')) {
    document.getElementById('widget-token-reveal-dismiss').addEventListener('click', () => {
      wtSnippet.textContent = '';
      wtReveal.classList.add('hidden');
    });
  }
  if (document.getElementById('create-widget-token-btn')) {
    document.getElementById('create-widget-token-btn').addEventListener('click', async () => {
      const acc = getSelectedAccount();
      if (!acc) return showMsg('Select a customer account first.', true);
      try {
        const created = await api(
          `/api/portal/admin/chatbots/accounts/${encodeURIComponent(acc.project_slug)}/tokens`,
          { method: 'POST', body: JSON.stringify({}) }
        );
        wtSnippet.textContent = created.env_snippet || `BRIVOSON_CHATBOT_TOKEN=${created.token}`;
        wtReveal.classList.remove('hidden');
        await loadWidgetTokens();
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }
  if (document.getElementById('provision-staging-btn')) {
    document.getElementById('provision-staging-btn').addEventListener('click', async () => {
      const acc = getSelectedAccount();
      if (!acc) return showMsg('Select a customer account first.', true);
      if (!confirm(`Generate a fresh chat:widget token for ${acc.project_name}, write it to ${acc.project_slug}-staging .env.local over localhost, and restart ${acc.project_slug}-staging?`)) {
        return;
      }
      try {
        const res = await api(
          `/api/portal/admin/chatbots/accounts/${encodeURIComponent(acc.project_slug)}/provision`,
          { method: 'POST', body: JSON.stringify({ env: 'staging' }) }
        );
        showMsg(
          `Provisioned ${res.bot_slug} to ${res.target} (${res.env_file}, token ${res.token_prefix}…, restarted=${res.restarted}).`
        );
        await loadWidgetTokens();
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }
  const wtTable = document.querySelector('#widget-tokens-table tbody');
  if (wtTable) {
    wtTable.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-revoke-widget-token]');
      if (!btn || !selectedSlug) return;
      const tokenId = Number(btn.dataset.revokeWidgetToken);
      if (!confirm('Revoke this widget API token? Any site using it will immediately stop receiving chatbot replies.')) return;
      try {
        await api(
          `/api/portal/admin/chatbots/accounts/${encodeURIComponent(selectedSlug)}/tokens/${tokenId}`,
          { method: 'DELETE' }
        );
        showMsg('Widget token revoked.');
        await loadWidgetTokens();
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }

  async function reloadAll(keepSlug) {
    if (keepSlug) selectedSlug = keepSlug;
    meta = await api('/api/portal/admin/chatbots/meta');
    accounts = meta.accounts || [];
    populateDropdowns();
    renderProviders();
    renderCustomerSelector();
    await Promise.all([loadFilteredBots(), loadWidgetTokens()]);
  }

  // Customer dropdown change
  document.getElementById('customer-select').addEventListener('change', async (e) => {
    selectedSlug = e.target.value;
    renderSelectedAccountCard();
    await Promise.all([loadFilteredBots(), loadWidgetTokens()]);
  });

  // Save inline customer notes
  document.getElementById('save-acc-notes-btn').addEventListener('click', async () => {
    const acc = getSelectedAccount();
    if (!acc) return;
    try {
      await api(`/api/portal/admin/chatbots/accounts/${encodeURIComponent(acc.project_slug)}`, {
        method: 'PATCH',
        body: JSON.stringify({ notes: document.getElementById('acc-notes-input').value }),
      });
      showMsg(`Saved chatbot notes for ${acc.project_name}.`);
      await reloadAll(acc.project_slug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Quick Pause / Activate toggle
  document.getElementById('toggle-status-btn').addEventListener('click', async (e) => {
    const acc = getSelectedAccount();
    if (!acc) return;
    const nextStatus = e.currentTarget.dataset.nextStatus || 'paused';
    try {
      await api(`/api/portal/admin/chatbots/accounts/${encodeURIComponent(acc.project_slug)}`, {
        method: 'PATCH',
        body: JSON.stringify({ billing_status: nextStatus }),
      });
      showMsg(`${acc.project_name} account is now ${nextStatus}.`);
      await reloadAll(acc.project_slug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Customer Account modal
  const am = document.getElementById('account-modal');
  document.getElementById('am-tier').addEventListener('change', (e) => {
    if (document.getElementById('am-mode').value !== 'create') return;
    const preset = (meta.tierPresets || {})[e.target.value];
    if (preset != null) document.getElementById('am-allowance').value = String(preset);
  });

  document.getElementById('new-account-btn').addEventListener('click', () => {
    const existing = new Set(accounts.map((a) => a.project_slug));
    const available = (meta.projects || []).filter((p) => !existing.has(p.slug));
    if (!available.length) {
      showMsg('Every project already has a chatbot account. Add a new project in Portal Admin first.', true);
      return;
    }
    document.getElementById('am-heading').textContent = 'New Customer Chatbot Account';
    document.getElementById('am-mode').value = 'create';
    document.getElementById('account-form').reset();
    const sel = document.getElementById('am-project');
    sel.disabled = false;
    sel.innerHTML = available.map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`).join('');
    document.getElementById('am-tier').value = 'pro';
    document.getElementById('am-allowance').value = '10000';
    document.getElementById('am-markup').value = '5';
    document.getElementById('am-fallback').value = 'google/gemini-2.5-flash-lite';
    if (meta.providers && meta.providers.length === 1) {
      document.getElementById('am-provider').value = String(meta.providers[0].id);
    }
    am.classList.remove('hidden');
  });

  document.getElementById('edit-account-btn').addEventListener('click', () => {
    const acc = getSelectedAccount();
    if (!acc) return;
    document.getElementById('am-heading').textContent = `Edit Account — ${acc.project_name}`;
    document.getElementById('am-mode').value = 'edit';
    const sel = document.getElementById('am-project');
    sel.innerHTML = `<option value="${esc(acc.project_slug)}">${esc(acc.project_name)} (${esc(acc.project_slug)})</option>`;
    sel.value = acc.project_slug;
    sel.disabled = true;
    document.getElementById('am-tier').value = acc.tier || 'pro';
    document.getElementById('am-status').value = acc.billing_status || 'active';
    document.getElementById('am-provider').value = acc.default_provider_secret_id ? String(acc.default_provider_secret_id) : '';
    document.getElementById('am-allowance').value = String(acc.monthly_credit_allowance ?? 10000);
    document.getElementById('am-markup').value = String(acc.markup_multiplier ?? 5);
    document.getElementById('am-overage').value = acc.overage_policy || 'use_topup_then_stop';
    document.getElementById('am-fallback').value = acc.fallback_model_id || 'google/gemini-2.5-flash-lite';
    document.getElementById('am-notes').value = acc.notes || '';
    am.classList.remove('hidden');
  });

  document.getElementById('am-close').addEventListener('click', () => am.classList.add('hidden'));
  document.getElementById('am-cancel').addEventListener('click', () => am.classList.add('hidden'));
  document.getElementById('account-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = document.getElementById('am-mode').value;
    const slug = document.getElementById('am-project').value;
    const payload = {
      project_slug: slug,
      tier: document.getElementById('am-tier').value,
      billing_status: document.getElementById('am-status').value,
      default_provider_secret_id: document.getElementById('am-provider').value || null,
      monthly_credit_allowance: Number(document.getElementById('am-allowance').value || 0),
      markup_multiplier: Number(document.getElementById('am-markup').value || 5),
      overage_policy: document.getElementById('am-overage').value,
      fallback_model_id: document.getElementById('am-fallback').value.trim(),
      notes: document.getElementById('am-notes').value,
    };
    try {
      if (mode === 'edit') {
        await api(`/api/portal/admin/chatbots/accounts/${encodeURIComponent(slug)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showMsg('Customer chatbot account updated.');
      } else {
        await api('/api/portal/admin/chatbots/accounts', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showMsg('Customer chatbot account created.');
      }
      am.classList.add('hidden');
      await reloadAll(slug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Adjust Credits modal
  const cm = document.getElementById('credits-modal');
  document.getElementById('cm-action').addEventListener('change', (e) => {
    document.getElementById('cm-delta-wrap').classList.toggle('hidden', e.target.value === 'monthly_reset');
  });
  document.getElementById('adjust-credits-btn').addEventListener('click', () => {
    const acc = getSelectedAccount();
    if (!acc) return;
    document.getElementById('cm-heading').textContent = `Adjust Credits — ${acc.project_name}`;
    document.getElementById('credits-form').reset();
    document.getElementById('cm-delta-wrap').classList.remove('hidden');
    cm.classList.remove('hidden');
  });
  document.getElementById('cm-close').addEventListener('click', () => cm.classList.add('hidden'));
  document.getElementById('cm-cancel').addEventListener('click', () => cm.classList.add('hidden'));
  document.getElementById('credits-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const acc = getSelectedAccount();
    if (!acc) return;
    const action = document.getElementById('cm-action').value;
    try {
      await api(`/api/portal/admin/chatbots/accounts/${encodeURIComponent(acc.project_slug)}/credits`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          bucket: 'topup',
          delta_credits: Number(document.getElementById('cm-delta').value || 0),
          note: document.getElementById('cm-note').value.trim(),
        }),
      });
      cm.classList.add('hidden');
      showMsg('Credits updated.');
      await reloadAll(acc.project_slug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Provider modal (create + edit)
  const pm = document.getElementById('provider-modal');
  document.getElementById('new-provider-btn').addEventListener('click', () => {
    document.getElementById('pm-heading').textContent = 'Add LLM Provider Key';
    document.getElementById('pm-id').value = '';
    document.getElementById('provider-form').reset();
    document.getElementById('pm-provider').disabled = false;
    document.getElementById('pm-key').required = true;
    document.getElementById('pm-key').placeholder = 'sk-...';
    pm.classList.remove('hidden');
  });
  document.getElementById('pm-close').addEventListener('click', () => pm.classList.add('hidden'));
  document.getElementById('pm-cancel').addEventListener('click', () => pm.classList.add('hidden'));
  document.getElementById('provider-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('pm-id').value.trim();
    const limitRaw = document.getElementById('pm-limit').value.trim();
    const payload = {
      label: document.getElementById('pm-label').value.trim(),
      provider: document.getElementById('pm-provider').value,
      notes: document.getElementById('pm-notes').value.trim(),
      expires_at: document.getElementById('pm-expires').value.trim(),
      spend_limit_usd: limitRaw === '' ? null : Number(limitRaw),
    };
    const keyVal = document.getElementById('pm-key').value.trim();
    if (keyVal) payload.api_key = keyVal;
    try {
      if (id) {
        await api(`/api/portal/admin/chatbots/providers/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        showMsg('Encrypted LLM provider key updated.');
      } else {
        await api('/api/portal/admin/chatbots/providers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showMsg('Encrypted LLM provider key saved.');
      }
      pm.classList.add('hidden');
      await reloadAll(selectedSlug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.querySelector('#providers-table tbody').addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-provider]');
    if (editBtn) {
      const p = (meta.providers || []).find((x) => x.id === Number(editBtn.dataset.editProvider));
      if (!p) return;
      document.getElementById('pm-heading').textContent = `Edit Key — ${p.label}`;
      document.getElementById('pm-id').value = String(p.id);
      document.getElementById('pm-label').value = p.label || '';
      document.getElementById('pm-provider').value = p.provider || 'openrouter';
      document.getElementById('pm-provider').disabled = true;
      document.getElementById('pm-key').value = '';
      document.getElementById('pm-key').required = false;
      document.getElementById('pm-key').placeholder = 'Leave blank to keep existing key';
      document.getElementById('pm-limit').value = p.spend_limit_usd != null ? String(p.spend_limit_usd) : '';
      document.getElementById('pm-expires').value = p.expires_at || '';
      document.getElementById('pm-notes').value = p.notes || '';
      pm.classList.remove('hidden');
      return;
    }
    const delBtn = e.target.closest('[data-del-provider]');
    if (!delBtn) return;
    if (!confirm('Delete this encrypted provider key?')) return;
    try {
      await api(`/api/portal/admin/chatbots/providers/${delBtn.dataset.delProvider}`, { method: 'DELETE' });
      showMsg('Provider key deleted.');
      await reloadAll(selectedSlug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Bot modal
  const bm = document.getElementById('bot-modal');
  const bmModelSel = document.getElementById('bm-model-select');
  const bmModelInput = document.getElementById('bm-model');

  function syncModelPicker(modelId) {
    if (!bmModelSel || !bmModelInput) return;
    const target = String(modelId || 'qwen/qwen3.7-flash').trim();
    const hasOption = Array.from(bmModelSel.options).some((o) => o.value === target);
    if (hasOption) {
      bmModelSel.value = target;
      bmModelInput.value = target;
      bmModelInput.classList.add('hidden');
    } else {
      bmModelSel.value = '__custom__';
      bmModelInput.value = target;
      bmModelInput.classList.remove('hidden');
    }
  }

  if (bmModelSel) {
    bmModelSel.addEventListener('change', () => {
      if (bmModelSel.value === '__custom__') {
        bmModelInput.classList.remove('hidden');
        bmModelInput.focus();
      } else {
        bmModelInput.value = bmModelSel.value;
        bmModelInput.classList.add('hidden');
      }
    });
  }

  document.getElementById('new-bot-btn').addEventListener('click', () => {
    document.getElementById('bm-heading').textContent = 'New Customer Chatbot';
    document.getElementById('bm-id').value = '';
    document.getElementById('bot-form').reset();
    document.getElementById('bm-project').disabled = false;
    if (selectedSlug) document.getElementById('bm-project').value = selectedSlug;
    syncModelPicker('qwen/qwen3.7-flash');
    bm.classList.remove('hidden');
  });
  document.getElementById('bm-close').addEventListener('click', () => bm.classList.add('hidden'));
  document.getElementById('bm-cancel').addEventListener('click', () => bm.classList.add('hidden'));

  document.getElementById('bot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('bm-id').value.trim();
    const projSlug = document.getElementById('bm-project').value;
    const payload = {
      project_slug: projSlug,
      name: document.getElementById('bm-name').value.trim(),
      provider_secret_id: document.getElementById('bm-provider').value || null,
      model_id: document.getElementById('bm-model').value.trim(),
      monthly_message_limit: Number(document.getElementById('bm-limit').value || 0),
      include_project_wiki: document.getElementById('bm-wiki').checked,
      enabled: document.getElementById('bm-enabled').checked,
      system_prompt: document.getElementById('bm-prompt').value,
    };
    try {
      if (id) {
        await api(`/api/portal/admin/chatbots/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
        showMsg('Chatbot updated.');
      } else {
        await api('/api/portal/admin/chatbots', { method: 'POST', body: JSON.stringify(payload) });
        showMsg('Chatbot created.');
      }
      bm.classList.add('hidden');
      await reloadAll(projSlug);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Skills modal
  const sm = document.getElementById('skills-modal');
  document.getElementById('sm-close').addEventListener('click', () => sm.classList.add('hidden'));

  function openSkillsModal(bot) {
    document.getElementById('sm-heading').textContent = `Skills — ${bot.name}`;
    const body = document.getElementById('sm-body');
    body.innerHTML = (meta.skillCatalog || [])
      .map((skill) => {
        const current = (bot.skills && bot.skills[skill.key]) || { enabled: false, config: {}, external_secret_id: null };
        const matchingExt = (meta.externalSecrets || []).filter((s) => s.service === skill.key);
        const linkedId = current.external_secret_id ? String(current.external_secret_id) : '';
        const extPickerHtml =
          skill.key === 'tekmetric'
            ? `<div class="field" style="margin-bottom:10px;">
                <label>Linked External Service Key (<a href="/portal/admin/tokens" target="_blank" rel="noopener">manage on API Keys</a>)</label>
                <select data-external-secret-select>
                  <option value="">— Manual inline credentials below —</option>
                  ${matchingExt
                    .map(
                      (s) =>
                        `<option value="${s.id}"${linkedId === String(s.id) ? ' selected' : ''}>${esc(s.name)} (${esc(s.environment)}, ${esc(s.secret_hint)})</option>`
                    )
                    .join('')}
                </select>
                <span class="muted" style="font-size:0.76rem;display:block;margin-top:3px;">
                  When linked, rotating the key on the API Keys page updates this chatbot automatically.
                </span>
              </div>`
            : '';
        const fieldsHtml = (skill.fields || [])
          .map((f) => {
            const savedVal = (current.config && current.config[f.key]) || '';
            const valAttr = f.secret ? '' : `value="${esc(savedVal || f.defaultValue || '')}"`;
            const ph = f.secret && savedVal === 'configured' ? 'Already saved (leave blank to keep)' : f.placeholder || '';
            return `<div class="field" style="margin-bottom:8px;">
              <label>${esc(f.label)}</label>
              <input type="${f.secret ? 'password' : 'text'}" data-field="${esc(f.key)}" ${valAttr} placeholder="${esc(ph)}" />
            </div>`;
          })
          .join('');
        return `<form class="skill-card" data-skill-form="${esc(skill.key)}" data-bot-id="${bot.id}">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
            <strong>${esc(skill.name)}</strong>
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-size:0.84rem;">
              <input type="checkbox" data-skill-enabled ${current.enabled ? 'checked' : ''} style="width:auto;" /> Enabled
            </label>
          </div>
          <p class="muted" style="margin:0 0 10px;font-size:0.82rem;">${esc(skill.description)}</p>
          ${extPickerHtml}
          <div data-inline-fields class="${linkedId ? 'hidden' : ''}">${fieldsHtml}</div>
          <div style="text-align:right;margin-top:8px;">
            <button type="submit" class="btn btn-sm btn-primary">Save ${esc(skill.name)}</button>
          </div>
        </form>`;
      })
      .join('');
    body.querySelectorAll('[data-external-secret-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const card = sel.closest('[data-skill-form]');
        const inlineWrap = card && card.querySelector('[data-inline-fields]');
        if (inlineWrap) inlineWrap.classList.toggle('hidden', Boolean(sel.value));
      });
    });
    sm.classList.remove('hidden');
  }

  document.getElementById('sm-body').addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-skill-form]');
    if (!form) return;
    e.preventDefault();
    const botId = form.dataset.botId;
    const skillKey = form.dataset.skillForm;
    const enabled = form.querySelector('[data-skill-enabled]').checked;
    const extSel = form.querySelector('[data-external-secret-select]');
    const external_secret_id = extSel ? (extSel.value ? Number(extSel.value) : null) : undefined;
    const config = {};
    form.querySelectorAll('[data-field]').forEach((input) => {
      config[input.dataset.field] = input.value;
    });
    try {
      await api(`/api/portal/admin/chatbots/${botId}/skills/${encodeURIComponent(skillKey)}`, {
        method: 'PUT',
        body: JSON.stringify({ enabled, config, external_secret_id }),
      });
      showMsg(`Saved "${skillKey}" skill configuration.`);
      await reloadAll(selectedSlug);
      sm.classList.add('hidden');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.querySelector('#bots-table tbody').addEventListener('click', async (e) => {
    const skillsBtn = e.target.closest('[data-skills-bot]');
    if (skillsBtn) {
      const bot = bots.find((x) => x.id === Number(skillsBtn.dataset.skillsBot));
      if (bot) openSkillsModal(bot);
      return;
    }
    const editBtn = e.target.closest('[data-edit-bot]');
    if (editBtn) {
      const bot = bots.find((x) => x.id === Number(editBtn.dataset.editBot));
      if (!bot) return;
      document.getElementById('bm-heading').textContent = `Edit ${bot.name}`;
      document.getElementById('bm-id').value = String(bot.id);
      document.getElementById('bm-project').value = bot.project_slug;
      document.getElementById('bm-project').disabled = true;
      document.getElementById('bm-name').value = bot.name;
      document.getElementById('bm-provider').value = bot.provider_secret_id ? String(bot.provider_secret_id) : '';
      syncModelPicker(bot.model_id);
      document.getElementById('bm-limit').value = String(bot.monthly_message_limit || 0);
      document.getElementById('bm-wiki').checked = Boolean(bot.include_project_wiki);
      document.getElementById('bm-enabled').checked = Boolean(bot.enabled);
      document.getElementById('bm-prompt').value = bot.system_prompt || '';
      bm.classList.remove('hidden');
      return;
    }
    const delBtn = e.target.closest('[data-del-bot]');
    if (delBtn) {
      if (!confirm('Delete this chatbot and its conversation history?')) return;
      try {
        await api(`/api/portal/admin/chatbots/${delBtn.dataset.delBot}`, { method: 'DELETE' });
        showMsg('Chatbot deleted.');
        await reloadAll(selectedSlug);
      } catch (err) {
        showMsg(err.message, true);
      }
    }
  });

  const syncModelsBtn = document.getElementById('sync-models-btn');
  if (syncModelsBtn) {
    syncModelsBtn.addEventListener('click', async () => {
      syncModelsBtn.disabled = true;
      syncModelsBtn.textContent = 'Syncing…';
      try {
        const res = await api('/api/portal/admin/chatbots/models/sync', { method: 'POST' });
        const retiredNote = res.retired && res.retired.length ? ` Retired: ${res.retired.join(', ')}.` : '';
        const botWarn =
          res.botsWithRetiredModels && res.botsWithRetiredModels.length
            ? ` WARNING: ${res.botsWithRetiredModels.map((b) => `${b.slug} (${b.model_id})`).join(', ')} use retired models!`
            : '';
        showMsg(`Synced ${res.updated} models from OpenRouter.${retiredNote}${botWarn}`, Boolean(botWarn));
        await reloadAll(selectedSlug);
      } catch (err) {
        showMsg(err.message, true);
      } finally {
        syncModelsBtn.disabled = false;
        syncModelsBtn.textContent = 'Sync Models';
      }
    });
  }

  // --- AI Usage & Cost Monitor Widget ---
  function fmtUsd(v) {
    const n = Number(v || 0);
    if (n === 0) return '$0.0000';
    if (n < 0.01) return `$${n.toFixed(5)}`;
    if (n < 1) return `$${n.toFixed(4)}`;
    return `$${n.toFixed(2)}`;
  }

  function populateUsageProjectFilter() {
    const sel = document.getElementById('usage-project-filter');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML =
      '<option value="">All Customers</option>' +
      (meta.projects || [])
        .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`)
        .join('');
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  async function loadUsageWidget() {
    const rangeSel = document.getElementById('usage-range-select');
    const projSel = document.getElementById('usage-project-filter');
    if (!rangeSel) return;
    const range = rangeSel.value || 'month';
    const proj = projSel ? projSel.value : '';
    const qs = new URLSearchParams({ range });
    if (proj) qs.set('project', proj);

    try {
      const data = await api(`/api/portal/admin/chatbots/usage?${qs.toString()}`);
      const s = data.summary || {};
      document.getElementById('usage-cost-usd').textContent = fmtUsd(s.provider_cost_usd);
      document.getElementById('usage-credits-total').textContent = `${fmtNum(s.credits_charged)} credits billed`;
      document.getElementById('usage-prompt-tokens').textContent = fmtNum(s.prompt_tokens);
      document.getElementById('usage-completion-tokens').textContent = fmtNum(s.completion_tokens);
      document.getElementById('usage-turns-total').textContent = fmtNum(s.total_turns);

      const capsEl = document.getElementById('usage-provider-caps');
      const provs = data.providers || [];
      capsEl.innerHTML = provs
        .map((p) => {
          const cap = p.spend_limit_usd != null ? Number(p.spend_limit_usd) : null;
          const pct = p.pct_of_cap != null ? p.pct_of_cap : 0;
          const barClass = pct >= 95 ? 'danger' : pct >= 75 ? 'warn' : '';
          const statusBadge = p.is_cap_reached
            ? '<span class="pill pill-danger">CAP REACHED</span>'
            : cap
              ? `<span class="pill pill-on">${pct.toFixed(1)}% of $${cap.toFixed(2)} cap</span>`
              : '<span class="pill pill-off">No hard cap</span>';
          return `<div class="acct-stat" style="padding:10px 12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <strong style="font-size:0.86rem;">${esc(p.label)}</strong>
              <div style="display:flex;align-items:center;gap:6px;">
                ${statusBadge}
                <button type="button" class="btn btn-sm" data-edit-cap="${p.id}" data-cap-label="${esc(p.label)}" data-cap-val="${cap != null ? cap : ''}">Edit Cap</button>
              </div>
            </div>
            <div class="mono muted" style="font-size:0.78rem;margin-top:4px;">
              MTD: <strong>${fmtUsd(p.mtd_spend_usd)}</strong>${cap ? ` / $${cap.toFixed(2)}` : ''} · ${fmtNum(p.mtd_turns)} turns · ${fmtNum(p.mtd_tokens)} tokens
            </div>
            ${cap ? `<div class="progress-track"><div class="progress-fill ${barClass}" style="width:${Math.min(100, pct)}%;"></div></div>` : ''}
          </div>`;
        })
        .join('');

      const botBody = document.querySelector('#usage-by-bot-table tbody');
      const byBot = data.byBot || [];
      botBody.innerHTML = byBot.length
        ? byBot
            .map(
              (b) => `<tr>
                <td>
                  <strong>${esc(b.bot_name)}</strong>
                  <div class="mono muted" style="font-size:0.74rem;">${esc(b.bot_slug)} · ${esc(b.configured_model_id)}</div>
                </td>
                <td class="mono">${fmtNum(b.turns)}</td>
                <td class="mono">${fmtNum(b.prompt_tokens)} / ${fmtNum(b.completion_tokens)}</td>
                <td class="mono"><strong>${fmtUsd(b.provider_cost_usd)}</strong></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="4" class="muted">No chatbots found.</td></tr>';

      const modelBody = document.querySelector('#usage-by-model-table tbody');
      const byModel = data.byModel || [];
      modelBody.innerHTML = byModel.length
        ? byModel
            .map(
              (m) => `<tr>
                <td class="mono"><strong>${esc(m.model_id)}</strong></td>
                <td class="mono">${fmtNum(m.turns)}</td>
                <td class="mono">${fmtNum(m.prompt_tokens)} / ${fmtNum(m.completion_tokens)}</td>
                <td class="mono"><strong>${fmtUsd(m.provider_cost_usd)}</strong></td>
              </tr>`
            )
            .join('')
        : '<tr><td colspan="4" class="muted">No model usage in this timeframe yet.</td></tr>';
    } catch (err) {
      showMsg(`Usage monitor error: ${err.message}`, true);
    }
  }

  const usageRangeEl = document.getElementById('usage-range-select');
  const usageProjEl = document.getElementById('usage-project-filter');
  const usageRefreshEl = document.getElementById('usage-refresh-btn');
  if (usageRangeEl) usageRangeEl.addEventListener('change', loadUsageWidget);
  if (usageProjEl) usageProjEl.addEventListener('change', loadUsageWidget);
  if (usageRefreshEl) usageRefreshEl.addEventListener('click', loadUsageWidget);

  const capsContainer = document.getElementById('usage-provider-caps');
  if (capsContainer) {
    capsContainer.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-edit-cap]');
      if (!btn) return;
      const id = btn.dataset.editCap;
      const label = btn.dataset.capLabel || 'Provider';
      const cur = btn.dataset.capVal || '';
      const raw = prompt(`Set monthly hard spend cap (USD) for "${label}" (leave blank to remove cap):`, cur);
      if (raw === null) return;
      const trimmed = raw.trim();
      const val = trimmed === '' ? null : Number(trimmed);
      if (val !== null && (!Number.isFinite(val) || val < 0)) {
        return showMsg('Please enter a valid non-negative USD amount.', true);
      }
      try {
        await api(`/api/portal/admin/chatbots/providers/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ spend_limit_usd: val }),
        });
        showMsg(val != null ? `Updated "${label}" monthly hard cap to $${val.toFixed(2)}.` : `Removed monthly hard cap for "${label}".`);
        await reloadAll(selectedSlug);
        await loadUsageWidget();
      } catch (err) {
        showMsg(err.message, true);
      }
    });
  }

  await reloadAll();
  populateUsageProjectFilter();
  await loadUsageWidget();
})();

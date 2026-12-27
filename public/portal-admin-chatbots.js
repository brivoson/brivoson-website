'use strict';

(async function () {
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
  let bots = [];

  try {
    const session = await api('/api/auth/me');
    if (window.initAdminShell) window.initAdminShell(session.user);
    meta = await api('/api/portal/admin/chatbots/meta');
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  function populateDropdowns() {
    const projSel = document.getElementById('bm-project');
    projSel.innerHTML = (meta.projects || [])
      .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`)
      .join('');

    const provSel = document.getElementById('bm-provider');
    provSel.innerHTML =
      '<option value="">— Select key —</option>' +
      (meta.providers || [])
        .map((p) => `<option value="${p.id}">${esc(p.label)} (${esc(p.provider)})</option>`)
        .join('');
  }

  function renderProviders() {
    const tbody = document.querySelector('#providers-table tbody');
    if (!meta.providers.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">No LLM provider keys added yet. Click "+ Add LLM Key" above.</td></tr>';
      return;
    }
    tbody.innerHTML = meta.providers
      .map(
        (p) => `<tr>
          <td><strong>${esc(p.label)}</strong></td>
          <td><span class="pill">${esc(p.provider)}</span></td>
          <td class="mono muted">${esc(p.key_hint)}</td>
          <td style="text-align:right;">
            <button type="button" class="btn btn-sm btn-danger" data-del-provider="${p.id}">Delete</button>
          </td>
        </tr>`
      )
      .join('');
  }

  function renderBots() {
    const tbody = document.querySelector('#bots-table tbody');
    if (!bots.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No customer chatbots configured yet.</td></tr>';
      return;
    }
    tbody.innerHTML = bots
      .map((b) => {
        const enabledSkills = Object.entries(b.skills || {})
          .filter(([, v]) => v.enabled)
          .map(([k]) => `<span class="pill">${esc(k)}</span>`)
          .join(' ');
        return `<tr>
          <td>
            <strong>${esc(b.name)}</strong>
            <div class="muted" style="font-size:0.78rem;">${esc(b.project_name)} · <span class="mono">${esc(b.slug)}</span></div>
          </td>
          <td>
            <div class="mono">${esc(b.model_id)}</div>
            <div class="muted" style="font-size:0.76rem;">${b.provider_label ? esc(b.provider_label) : 'No key assigned'}</div>
          </td>
          <td>${enabledSkills || '<span class="muted">None</span>'}</td>
          <td class="mono">${b.month_messages_used} / ${b.monthly_message_limit || '∞'}</td>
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

  async function reloadAll() {
    const [m, b] = await Promise.all([api('/api/portal/admin/chatbots/meta'), api('/api/portal/admin/chatbots')]);
    meta = m;
    bots = b;
    populateDropdowns();
    renderProviders();
    renderBots();
  }

  // Provider modal
  const pm = document.getElementById('provider-modal');
  document.getElementById('new-provider-btn').addEventListener('click', () => {
    document.getElementById('provider-form').reset();
    pm.classList.remove('hidden');
  });
  document.getElementById('pm-close').addEventListener('click', () => pm.classList.add('hidden'));
  document.getElementById('pm-cancel').addEventListener('click', () => pm.classList.add('hidden'));
  document.getElementById('provider-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/portal/admin/chatbots/providers', {
        method: 'POST',
        body: JSON.stringify({
          label: document.getElementById('pm-label').value.trim(),
          provider: document.getElementById('pm-provider').value,
          api_key: document.getElementById('pm-key').value.trim(),
        }),
      });
      pm.classList.add('hidden');
      showMsg('Encrypted LLM provider key saved.');
      await reloadAll();
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  document.querySelector('#providers-table tbody').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-provider]');
    if (!btn) return;
    if (!confirm('Delete this encrypted provider key?')) return;
    try {
      await api(`/api/portal/admin/chatbots/providers/${btn.dataset.delProvider}`, { method: 'DELETE' });
      showMsg('Provider key deleted.');
      await reloadAll();
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Bot modal
  const bm = document.getElementById('bot-modal');
  document.getElementById('new-bot-btn').addEventListener('click', () => {
    document.getElementById('bm-heading').textContent = 'New Customer Chatbot';
    document.getElementById('bm-id').value = '';
    document.getElementById('bot-form').reset();
    document.getElementById('bm-project').disabled = false;
    bm.classList.remove('hidden');
  });
  document.getElementById('bm-close').addEventListener('click', () => bm.classList.add('hidden'));
  document.getElementById('bm-cancel').addEventListener('click', () => bm.classList.add('hidden'));

  document.getElementById('bot-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('bm-id').value.trim();
    const payload = {
      project_slug: document.getElementById('bm-project').value,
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
      await reloadAll();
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
      await reloadAll();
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
      document.getElementById('bm-model').value = bot.model_id;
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
        await reloadAll();
      } catch (err) {
        showMsg(err.message, true);
      }
    }
  });

  await reloadAll();
})();

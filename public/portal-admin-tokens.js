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

  const msgEl = document.getElementById('tokens-msg');
  function showMsg(text, isError = false) {
    msgEl.textContent = text;
    msgEl.className = `banner ${isError ? 'banner-err' : 'banner-ok'}`;
    msgEl.classList.remove('hidden');
  }
  function clearMsg() {
    msgEl.classList.add('hidden');
  }

  const revealEl = document.getElementById('token-reveal');
  const revealTitleEl = document.getElementById('token-reveal-title');
  const revealValEl = document.getElementById('token-reveal-value');

  function showReveal(title, rawToken) {
    revealTitleEl.textContent = title;
    revealValEl.textContent = rawToken;
    revealEl.classList.remove('hidden');
    revealEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  document.getElementById('token-copy-btn').addEventListener('click', async () => {
    const val = revealValEl.textContent || '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      const btn = document.getElementById('token-copy-btn');
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = 'Copy'), 1800);
    } catch {
      showMsg('Could not copy automatically — select and copy the token manually.', true);
    }
  });
  document.getElementById('token-reveal-dismiss').addEventListener('click', () => {
    revealValEl.textContent = '';
    revealEl.classList.add('hidden');
  });

  let me = null;
  let meta = null;
  let tokens = [];

  try {
    const session = await api('/api/auth/me');
    me = session.user;
    if (window.initAdminShell) window.initAdminShell(me);
    meta = await api('/api/portal/admin/tokens/meta');
  } catch (err) {
    showMsg(err.message, true);
    return;
  }

  // Configure Create modal options based on permissions.
  const kindEl = document.getElementById('ct-kind');
  const ownerWrap = document.getElementById('ct-owner-wrap');
  const ownerEl = document.getElementById('ct-owner');
  const projectWrap = document.getElementById('ct-project-wrap');
  const projectEl = document.getElementById('ct-project');
  const originsWrap = document.getElementById('ct-origins-wrap');
  const scopesEl = document.getElementById('ct-scopes');

  if (!meta.capabilities.canManageProject) {
    const opt = kindEl.querySelector('option[value="project"]');
    if (opt) opt.remove();
  }

  if (meta.capabilities.canManageAll && meta.users.length) {
    ownerEl.innerHTML = meta.users
      .map((u) => `<option value="${u.id}"${u.id === me.id ? ' selected' : ''}>${esc(u.display_name || u.username)} (@${esc(u.username)})</option>`)
      .join('');
  } else {
    ownerEl.innerHTML = `<option value="${me.id}" selected>${esc(me.display_name || me.username)} (@${esc(me.username)})</option>`;
    ownerEl.disabled = true;
  }

  projectEl.innerHTML = (meta.projects || [])
    .map((p) => `<option value="${esc(p.slug)}">${esc(p.name)} (${esc(p.slug)})</option>`)
    .join('');

  function renderScopePicker() {
    const kind = kindEl.value;
    const isProject = kind === 'project';
    ownerWrap.classList.toggle('hidden', isProject);
    projectWrap.classList.toggle('hidden', !isProject);
    originsWrap.classList.toggle('hidden', !isProject);

    const allowedSet = isProject
      ? new Set(['chat:widget', 'wiki:read'])
      : new Set(meta.userPermissions || []);

    const options = (meta.permissions || []).filter((p) => allowedSet.has(p.key));
    scopesEl.innerHTML = options
      .map((p) => {
        const checked = isProject
          ? p.key === 'chat:widget'
          : p.key === 'wiki:read' || p.key === 'wiki:write';
        return `<label class="scope-option">
          <input type="checkbox" name="scope" value="${esc(p.key)}"${checked ? ' checked' : ''} />
          <span>
            <strong class="mono">${esc(p.key)}</strong>
            <span class="scope-option-desc">${esc(p.description)}</span>
          </span>
        </label>`;
      })
      .join('');
  }

  kindEl.addEventListener('change', renderScopePicker);
  renderScopePicker();

  function renderTokens() {
    const q = (document.getElementById('tokens-filter').value || '').trim().toLowerCase();
    const showRevoked = document.getElementById('show-revoked').checked;

    const filtered = tokens.filter((t) => {
      if (!showRevoked && t.status === 'revoked') return false;
      if (!q) return true;
      const hay = `${t.name} ${t.token_prefix} ${t.owner_username || ''} ${t.project_slug || ''} ${(t.scopes || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });

    const activeCount = tokens.filter((t) => t.status === 'active').length;
    document.getElementById('tokens-count').textContent = `${activeCount} active token${activeCount === 1 ? '' : 's'} (${tokens.length} total)`;

    const tbody = document.querySelector('#tokens-table tbody');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No matching API tokens.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map((t) => {
        const targetLabel =
          t.kind === 'project'
            ? `<strong>Project:</strong> ${esc(t.project_name || t.project_slug)}`
            : `<strong>User:</strong> @${esc(t.owner_username || '')}`;
        const scopesHtml = (t.scopes || []).map((s) => `<span class="scope-pill">${esc(s)}</span>`).join('');
        const lastUsed = t.last_used_at
          ? `${esc(t.last_used_at)}<div class="muted" style="font-size:0.75rem;">${esc(t.last_used_ip || '')}</div>`
          : '<span class="muted">Never</span>';
        const expNote = t.expires_at ? `<div class="muted" style="font-size:0.74rem;">Exp: ${esc(t.expires_at)}</div>` : '';
        const actions =
          t.status === 'revoked'
            ? '<span class="muted" style="font-size:0.8rem;">Revoked</span>'
            : `<div style="display:flex;gap:6px;justify-content:flex-end;">
                 <button type="button" class="btn btn-sm" data-rotate-id="${t.id}">Rotate</button>
                 <button type="button" class="btn btn-sm btn-danger" data-revoke-id="${t.id}">Revoke</button>
               </div>`;

        return `<tr>
          <td>
            <strong>${esc(t.name)}</strong>
            <div class="mono muted">${esc(t.token_prefix)}…</div>
          </td>
          <td>${targetLabel}</td>
          <td><div class="scope-pills">${scopesHtml}</div></td>
          <td>${lastUsed}</td>
          <td>
            <span class="status-badge status-${esc(t.status)}">${esc(t.status)}</span>
            ${expNote}
          </td>
          <td style="text-align:right;">${actions}</td>
        </tr>`;
      })
      .join('');
  }

  async function loadTokens() {
    tokens = await api('/api/portal/admin/tokens');
    renderTokens();
  }

  async function loadAudit() {
    const section = document.getElementById('audit-section');
    if (!meta.capabilities.canReadAudit) {
      section.classList.add('hidden');
      return;
    }
    const rows = await api('/api/portal/admin/tokens/audit?limit=50');
    const tbody = document.querySelector('#audit-table tbody');
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">No audit activity yet.</td></tr>';
      return;
    }
    tbody.innerHTML = rows
      .map(
        (r) => `<tr>
          <td class="mono">${esc(r.created_at)}</td>
          <td>@${esc(r.actor_username || 'system')}</td>
          <td><span class="scope-pill">${esc(r.action)}</span></td>
          <td class="mono">${esc(r.target_type)}${r.target_id ? `:${esc(r.target_id)}` : ''}</td>
          <td class="mono muted">${esc(r.ip || '')}</td>
        </tr>`
      )
      .join('');
  }

  document.getElementById('tokens-filter').addEventListener('input', renderTokens);
  document.getElementById('show-revoked').addEventListener('change', renderTokens);
  document.getElementById('refresh-audit-btn').addEventListener('click', () => loadAudit().catch((e) => showMsg(e.message, true)));

  // Create Modal
  const createModal = document.getElementById('create-token-modal');
  function closeCreate() {
    createModal.classList.add('hidden');
  }
  document.getElementById('new-token-btn').addEventListener('click', () => {
    clearMsg();
    document.getElementById('create-token-form').reset();
    renderScopePicker();
    createModal.classList.remove('hidden');
    document.getElementById('ct-name').focus();
  });
  document.getElementById('ct-close').addEventListener('click', closeCreate);
  document.getElementById('ct-cancel').addEventListener('click', closeCreate);

  document.getElementById('create-token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const kind = kindEl.value;
    const name = document.getElementById('ct-name').value.trim();
    const scopes = Array.from(scopesEl.querySelectorAll('input[name="scope"]:checked')).map((el) => el.value);
    const expiresRaw = document.getElementById('ct-expires').value;

    const payload = {
      kind,
      name,
      scopes,
      expires_in_days: expiresRaw ? Number(expiresRaw) : null,
    };
    if (kind === 'personal') {
      payload.user_id = Number(ownerEl.value);
    } else {
      payload.project_slug = projectEl.value;
      payload.allowed_origins = document.getElementById('ct-origins').value;
    }

    try {
      const created = await api('/api/portal/admin/tokens', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeCreate();
      showReveal(`Token "${created.record.name}" created — copy it now:`, created.token);
      await Promise.all([loadTokens(), loadAudit()]);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  // Rotate & Revoke handlers
  const rotateModal = document.getElementById('rotate-token-modal');
  function closeRotate() {
    rotateModal.classList.add('hidden');
  }
  document.getElementById('rt-close').addEventListener('click', closeRotate);
  document.getElementById('rt-cancel').addEventListener('click', closeRotate);

  document.querySelector('#tokens-table tbody').addEventListener('click', async (e) => {
    const rotBtn = e.target.closest('[data-rotate-id]');
    if (rotBtn) {
      const id = Number(rotBtn.dataset.rotateId);
      const t = tokens.find((x) => x.id === id);
      if (!t) return;
      document.getElementById('rt-id').value = String(id);
      document.getElementById('rt-desc').textContent = `Generate a replacement key for "${t.name}" (${t.token_prefix}…).`;
      document.getElementById('rt-grace').value = t.kind === 'project' ? '24' : '0';
      rotateModal.classList.remove('hidden');
      return;
    }

    const revBtn = e.target.closest('[data-revoke-id]');
    if (revBtn) {
      const id = Number(revBtn.dataset.revokeId);
      const t = tokens.find((x) => x.id === id);
      if (!t) return;
      if (!confirm(`Revoke API token "${t.name}" (${t.token_prefix}…)? Any client using it will immediately lose access.`)) {
        return;
      }
      clearMsg();
      try {
        await api(`/api/portal/admin/tokens/${id}`, { method: 'DELETE' });
        showMsg(`Revoked token "${t.name}".`);
        await Promise.all([loadTokens(), loadAudit()]);
      } catch (err) {
        showMsg(err.message, true);
      }
    }
  });

  document.getElementById('rotate-token-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearMsg();
    const id = Number(document.getElementById('rt-id').value);
    const grace_hours = Number(document.getElementById('rt-grace').value || 0);
    try {
      const rotated = await api(`/api/portal/admin/tokens/${id}/rotate`, {
        method: 'POST',
        body: JSON.stringify({ grace_hours }),
      });
      closeRotate();
      const graceNote = grace_hours > 0 ? ` (old key remains valid for ${grace_hours}h)` : ' (old key revoked)';
      showReveal(`Token "${rotated.record.name}" rotated${graceNote} — copy new token now:`, rotated.token);
      await Promise.all([loadTokens(), loadAudit()]);
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  await Promise.all([loadTokens(), loadAudit()]);
})();

const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const {
  PERMISSIONS_CATALOG,
  ALL_PERMISSION_KEYS,
  PROJECT_ALLOWED_SCOPES,
  getUserGroups,
  getUserPermissions,
  hasPermission,
  listTokens,
  getTokenRecordById,
  createApiToken,
  updateApiToken,
  rotateApiToken,
  revokeApiToken,
  logAudit,
  listAuditLogs,
} = require('../lib/tokens');
const {
  EXTERNAL_SERVICE_CATALOG,
  EXTERNAL_SERVICE_KEYS,
  VALID_ENVIRONMENTS,
  listExternalSecrets,
  createExternalSecret,
  updateExternalSecretMetadata,
  rotateExternalSecret,
  deleteExternalSecret,
} = require('../lib/externalSecrets');

const router = express.Router();

// GET /api/portal/admin/tokens/meta — available scopes, projects, groups, and caller capabilities.
router.get('/meta', requireAuth, requirePermission('tokens:manage_own'), (req, res) => {
  const userPerms = getUserPermissions(req.user);
  const canManageAll = hasPermission(req.user, 'tokens:manage_all', req.tokenScopes);
  const canManageProject = hasPermission(req.user, 'tokens:manage_project', req.tokenScopes);
  const canManageSecrets = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
  const canReadAudit = hasPermission(req.user, 'audit:read', req.tokenScopes);

  const projects =
    canManageProject || canManageSecrets
      ? db.prepare('SELECT slug, name, domain FROM portal_projects ORDER BY name COLLATE NOCASE').all()
      : [];

  const users = canManageAll
    ? db
        .prepare("SELECT id, username, display_name, email, role FROM users WHERE status = 'active' ORDER BY username COLLATE NOCASE")
        .all()
    : [];

  const groups = db
    .prepare('SELECT slug, name, description, is_system FROM groups ORDER BY is_system DESC, name COLLATE NOCASE')
    .all()
    .map((g) => ({
      ...g,
      permissions: db
        .prepare('SELECT permission FROM group_permissions WHERE group_slug = ? ORDER BY permission')
        .all(g.slug)
        .map((r) => r.permission),
    }));

  res.json({
    permissions: PERMISSIONS_CATALOG,
    userPermissions: userPerms,
    userGroups: getUserGroups(req.user.id),
    capabilities: {
      canManageAll,
      canManageProject,
      canManageSecrets,
      canReadAudit,
    },
    externalServices: EXTERNAL_SERVICE_CATALOG,
    projects,
    users,
    groups,
  });
});

// GET /api/portal/admin/tokens — list tokens (all if tokens:manage_all, else caller's own).
router.get('/', requireAuth, requirePermission('tokens:manage_own'), (req, res) => {
  const includeAll = hasPermission(req.user, 'tokens:manage_all', req.tokenScopes);
  res.json(listTokens({ userId: req.user.id, includeAll }));
});

// POST /api/portal/admin/tokens — create a personal or project API token.
router.post('/', requireAuth, (req, res) => {
  const {
    kind = 'personal',
    name = '',
    user_id: rawUserId,
    project_slug: rawProjectSlug,
    scopes: rawScopes = [],
    allowed_origins: rawOrigins = [],
    expires_in_days: rawExpires = null,
  } = req.body || {};

  if (!['personal', 'project'].includes(kind)) {
    return res.status(400).json({ error: 'kind must be "personal" or "project"' });
  }
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 100) {
    return res.status(400).json({ error: 'token name is required (max 100 chars)' });
  }

  const scopes = Array.isArray(rawScopes)
    ? Array.from(new Set(rawScopes.map((s) => String(s).trim()).filter(Boolean)))
    : [];
  if (scopes.length === 0) {
    return res.status(400).json({ error: 'select at least one scope' });
  }
  for (const s of scopes) {
    if (!ALL_PERMISSION_KEYS.has(s)) {
      return res.status(400).json({ error: `unknown scope: ${s}` });
    }
  }

  let targetUserId = null;
  let targetProjectSlug = null;
  let allowedOrigins = [];

  if (kind === 'personal') {
    const requestedUserId = rawUserId !== undefined && rawUserId !== null && rawUserId !== '' ? Number(rawUserId) : req.user.id;
    const isSelf = requestedUserId === req.user.id;
    const neededPerm = isSelf ? 'tokens:manage_own' : 'tokens:manage_all';
    if (!hasPermission(req.user, neededPerm, req.tokenScopes)) {
      return res.status(403).json({ error: `missing permission: ${neededPerm}` });
    }

    const owner = db.prepare("SELECT * FROM users WHERE id = ? AND status = 'active'").get(requestedUserId);
    if (!owner) return res.status(404).json({ error: 'target user not found or inactive' });

    // Token scopes must be a subset of the owning user's permissions (prevent privilege escalation).
    const ownerPerms = new Set(getUserPermissions(owner));
    const disallowed = scopes.filter((s) => !ownerPerms.has(s));
    if (disallowed.length > 0) {
      return res.status(400).json({
        error: `user "${owner.username}" does not have permission(s): ${disallowed.join(', ')}`,
      });
    }
    targetUserId = owner.id;
  } else {
    if (!hasPermission(req.user, 'tokens:manage_project', req.tokenScopes)) {
      return res.status(403).json({ error: 'missing permission: tokens:manage_project' });
    }
    const slug = String(rawProjectSlug || '').trim();
    const project = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(slug);
    if (!project) return res.status(404).json({ error: 'project not found' });

    const disallowed = scopes.filter((s) => !PROJECT_ALLOWED_SCOPES.has(s));
    if (disallowed.length > 0) {
      return res.status(400).json({
        error: `project tokens cannot hold scope(s): ${disallowed.join(', ')}`,
      });
    }
    targetProjectSlug = project.slug;
    allowedOrigins = Array.isArray(rawOrigins)
      ? rawOrigins.map((o) => String(o).trim()).filter(Boolean)
      : String(rawOrigins || '')
          .split(/[\n,]+/)
          .map((o) => o.trim())
          .filter(Boolean);
  }

  let expiresInDays = null;
  if (rawExpires !== null && rawExpires !== undefined && rawExpires !== '') {
    const n = Number(rawExpires);
    if (!Number.isFinite(n) || n <= 0 || n > 3650) {
      return res.status(400).json({ error: 'expires_in_days must be between 1 and 3650' });
    }
    expiresInDays = n;
  }

  const created = createApiToken({
    kind,
    name: cleanName,
    userId: targetUserId,
    projectSlug: targetProjectSlug,
    scopes,
    allowedOrigins,
    expiresInDays,
    createdBy: req.user.id,
  });

  logAudit(req, {
    action: 'token.create',
    targetType: 'api_token',
    targetId: String(created.record.id),
    details: { kind, name: cleanName, project_slug: targetProjectSlug, scopes, expires_in_days: expiresInDays },
  });

  res.status(201).json(created);
});

function canManageTargetToken(req, record) {
  if (!record) return false;
  if (record.kind === 'project') {
    return hasPermission(req.user, 'tokens:manage_project', req.tokenScopes);
  }
  if (record.user_id === req.user.id) {
    return hasPermission(req.user, 'tokens:manage_own', req.tokenScopes);
  }
  return hasPermission(req.user, 'tokens:manage_all', req.tokenScopes);
}

// PATCH /api/portal/admin/tokens/:id — edit scopes, label, origins, or expiration without revoking/rotating.
router.patch('/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid token id' });

  const existing = getTokenRecordById(id);
  if (!existing) return res.status(404).json({ error: 'token not found' });
  if (!canManageTargetToken(req, existing)) {
    return res.status(403).json({ error: 'not authorized to edit this token' });
  }
  if (existing.status === 'revoked') {
    return res.status(409).json({ error: 'cannot edit a revoked token' });
  }

  const {
    name: rawName,
    scopes: rawScopes,
    allowed_origins: rawOrigins,
    expires_in_days: rawExpires,
    clear_expiration: clearExpiration = false,
  } = req.body || {};

  let nextName;
  if (rawName !== undefined) {
    nextName = String(rawName).trim();
    if (!nextName || nextName.length > 100) {
      return res.status(400).json({ error: 'token name must be 1-100 characters' });
    }
  }

  let nextScopes;
  if (rawScopes !== undefined) {
    nextScopes = Array.isArray(rawScopes)
      ? [...new Set(rawScopes.map((s) => String(s).trim()).filter(Boolean))]
      : [];
    if (nextScopes.length === 0) {
      return res.status(400).json({ error: 'select at least one scope' });
    }
    const unknown = nextScopes.filter((s) => !ALL_PERMISSION_KEYS.has(s));
    if (unknown.length > 0) {
      return res.status(400).json({ error: `unknown scope(s): ${unknown.join(', ')}` });
    }
    if (existing.kind === 'project') {
      const disallowed = nextScopes.filter((s) => !PROJECT_ALLOWED_SCOPES.has(s));
      if (disallowed.length > 0) {
        return res.status(400).json({
          error: `project tokens cannot hold scope(s): ${disallowed.join(', ')}`,
        });
      }
    } else {
      const callerPerms = new Set(getUserPermissions(req.user));
      const disallowed = nextScopes.filter((s) => !callerPerms.has(s));
      if (disallowed.length > 0) {
        return res.status(403).json({
          error: `you cannot grant scope(s) you do not hold: ${disallowed.join(', ')}`,
        });
      }
    }
  }

  let nextOrigins;
  if (rawOrigins !== undefined && existing.kind === 'project') {
    nextOrigins = Array.isArray(rawOrigins)
      ? rawOrigins.map((o) => String(o).trim()).filter(Boolean)
      : String(rawOrigins || '')
          .split(/[\n,]+/)
          .map((o) => o.trim())
          .filter(Boolean);
  }

  let expiresInDays;
  if (!clearExpiration && rawExpires !== undefined && rawExpires !== null && rawExpires !== '') {
    const n = Number(rawExpires);
    if (!Number.isFinite(n) || n <= 0 || n > 3650) {
      return res.status(400).json({ error: 'expires_in_days must be between 1 and 3650' });
    }
    expiresInDays = n;
  }

  const updated = updateApiToken(id, {
    name: nextName,
    scopes: nextScopes,
    allowedOrigins: nextOrigins,
    expiresInDays,
    clearExpiration: Boolean(clearExpiration),
  });

  logAudit(req, {
    action: 'token.update',
    targetType: 'api_token',
    targetId: String(id),
    details: {
      name: updated.name,
      scopes: updated.scopes,
      expires_at: updated.expires_at,
      clear_expiration: Boolean(clearExpiration),
    },
  });

  res.json(updated);
});

// POST /api/portal/admin/tokens/:id/rotate — issue replacement token; optionally keep old token valid for grace_hours.
router.post('/:id/rotate', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid token id' });

  const existing = getTokenRecordById(id);
  if (!existing) return res.status(404).json({ error: 'token not found' });
  if (!canManageTargetToken(req, existing)) {
    return res.status(403).json({ error: 'not authorized to rotate this token' });
  }

  const graceHours = Math.max(0, Math.min(168, Number(req.body?.grace_hours || 0) || 0));
  const rotated = rotateApiToken(id, { actorUserId: req.user.id, graceHours });

  logAudit(req, {
    action: 'token.rotate',
    targetType: 'api_token',
    targetId: String(rotated.record.id),
    details: { rotated_from_id: id, name: existing.name, grace_hours: graceHours },
  });

  res.status(201).json(rotated);
});

// DELETE /api/portal/admin/tokens/:id — revoke token immediately.
router.delete('/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid token id' });

  const existing = getTokenRecordById(id);
  if (!existing) return res.status(404).json({ error: 'token not found' });
  if (!canManageTargetToken(req, existing)) {
    return res.status(403).json({ error: 'not authorized to revoke this token' });
  }

  const revoked = revokeApiToken(id);
  logAudit(req, {
    action: 'token.revoke',
    targetType: 'api_token',
    targetId: String(id),
    details: { name: existing.name, kind: existing.kind },
  });

  res.json(revoked);
});

// --- External Service Keys (Outbound, AES-256-GCM encrypted, write-only via UI) ---

router.get('/external', requireAuth, requirePermission('secrets:manage'), (req, res) => {
  const service = req.query.service ? String(req.query.service).trim() : null;
  const projectSlug = req.query.project_slug ? String(req.query.project_slug).trim() : null;
  res.json(listExternalSecrets({ service, projectSlug }));
});

router.post('/external', requireAuth, requirePermission('secrets:manage'), (req, res) => {
  const {
    name = '',
    service = 'custom',
    project_slug: rawProjectSlug = null,
    environment = 'production',
    metadata = {},
    secret_value: rawSecret = '',
    expires_at: rawExpires = null,
    notes = '',
  } = req.body || {};

  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 120) {
    return res.status(400).json({ error: 'key name is required (max 120 chars)' });
  }
  const cleanService = String(service || '').trim();
  if (!EXTERNAL_SERVICE_KEYS.has(cleanService)) {
    return res.status(400).json({ error: `unsupported service: ${cleanService}` });
  }
  const cleanEnv = String(environment || 'production').trim();
  if (!VALID_ENVIRONMENTS.has(cleanEnv)) {
    return res.status(400).json({ error: `invalid environment: ${cleanEnv}` });
  }
  const cleanSecret = String(rawSecret || '').trim();
  if (!cleanSecret || cleanSecret.length < 4) {
    return res.status(400).json({ error: 'secret_value is required (min 4 chars)' });
  }

  let projectSlug = null;
  if (rawProjectSlug !== null && rawProjectSlug !== undefined && String(rawProjectSlug).trim() !== '') {
    const slug = String(rawProjectSlug).trim();
    const project = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(slug);
    if (!project) return res.status(404).json({ error: 'project not found' });
    projectSlug = project.slug;
  }

  const created = createExternalSecret({
    name: cleanName,
    service: cleanService,
    projectSlug,
    environment: cleanEnv,
    metadata,
    secretValue: cleanSecret,
    expiresAt: rawExpires,
    notes,
    actorUserId: req.user.id,
  });

  logAudit(req, {
    action: 'external_secret.create',
    targetType: 'external_secret',
    targetId: String(created.id),
    details: { name: cleanName, service: cleanService, project_slug: projectSlug, environment: cleanEnv },
  });

  res.status(201).json(created);
});

router.patch('/external/:id', requireAuth, requirePermission('secrets:manage'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid external secret id' });

  const { name, service, project_slug: rawProjectSlug, environment, metadata, expires_at: rawExpires, notes } = req.body || {};

  if (service !== undefined && !EXTERNAL_SERVICE_KEYS.has(String(service).trim())) {
    return res.status(400).json({ error: `unsupported service: ${service}` });
  }
  if (environment !== undefined && !VALID_ENVIRONMENTS.has(String(environment).trim())) {
    return res.status(400).json({ error: `invalid environment: ${environment}` });
  }
  let projectSlug;
  if (rawProjectSlug !== undefined) {
    if (rawProjectSlug === null || String(rawProjectSlug).trim() === '') {
      projectSlug = null;
    } else {
      const slug = String(rawProjectSlug).trim();
      const project = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(slug);
      if (!project) return res.status(404).json({ error: 'project not found' });
      projectSlug = project.slug;
    }
  }

  const updated = updateExternalSecretMetadata(id, {
    name,
    service: service !== undefined ? String(service).trim() : undefined,
    projectSlug,
    environment: environment !== undefined ? String(environment).trim() : undefined,
    metadata,
    expiresAt: rawExpires,
    notes,
    actorUserId: req.user.id,
  });
  if (!updated) return res.status(404).json({ error: 'external secret not found' });

  logAudit(req, {
    action: 'external_secret.update',
    targetType: 'external_secret',
    targetId: String(id),
    details: { name: updated.name, service: updated.service, project_slug: updated.project_slug },
  });

  res.json(updated);
});

router.post('/external/:id/rotate', requireAuth, requirePermission('secrets:manage'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid external secret id' });

  const { secret_value: rawSecret = '', expires_at: rawExpires, notes } = req.body || {};
  const cleanSecret = String(rawSecret || '').trim();
  if (!cleanSecret || cleanSecret.length < 4) {
    return res.status(400).json({ error: 'new secret_value is required (min 4 chars)' });
  }

  const updated = rotateExternalSecret(id, {
    secretValue: cleanSecret,
    expiresAt: rawExpires,
    notes,
    actorUserId: req.user.id,
  });
  if (!updated) return res.status(404).json({ error: 'external secret not found' });

  logAudit(req, {
    action: 'external_secret.rotate',
    targetType: 'external_secret',
    targetId: String(id),
    details: { name: updated.name, service: updated.service, project_slug: updated.project_slug },
  });

  res.json(updated);
});

router.delete('/external/:id', requireAuth, requirePermission('secrets:manage'), (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid external secret id' });

  const deleted = deleteExternalSecret(id);
  if (!deleted) return res.status(404).json({ error: 'external secret not found' });

  logAudit(req, {
    action: 'external_secret.delete',
    targetType: 'external_secret',
    targetId: String(id),
    details: { name: deleted.name, service: deleted.service, project_slug: deleted.project_slug },
  });

  res.status(204).end();
});

// GET /api/portal/admin/tokens/audit — recent security audit log entries.
router.get('/audit', requireAuth, requirePermission('audit:read'), (req, res) => {
  res.json(listAuditLogs(req.query.limit || 100));
});

module.exports = router;

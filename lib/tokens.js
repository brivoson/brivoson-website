const crypto = require('crypto');
const { db } = require('./db');

const PERMISSIONS_CATALOG = [
  { key: 'wiki:read', label: 'Wiki: Read', category: 'Wiki', description: 'List, search, and read internal wiki pages and files.' },
  { key: 'wiki:write', label: 'Wiki: Write', category: 'Wiki', description: 'Create, edit, and delete internal wiki spaces, pages, and files.' },
  { key: 'tasks:read', label: 'Tasks: Read', category: 'Tasks', description: 'View tasks, bugs, and work requests.' },
  { key: 'tasks:write', label: 'Tasks: Write', category: 'Tasks', description: 'Create, edit, comment on, and triage tasks.' },
  { key: 'documents:read', label: 'Documents: Read', category: 'Documents', description: 'View signable documents, audit trails, and signed PDFs.' },
  { key: 'documents:write', label: 'Documents: Write', category: 'Documents', description: 'Create, edit, send, void, and archive signable documents.' },
  { key: 'chat:manage', label: 'Chatbot: Manage', category: 'Chatbot', description: 'Configure customer website chatbots, models, and skills.' },
  { key: 'chat:widget', label: 'Chatbot: Widget Access', category: 'Chatbot', description: 'Public website chatbot endpoint access (project tokens).', projectOnly: true },
  { key: 'billing:read', label: 'Billing: Read', category: 'Billing', description: 'View customer subscriptions, invoices, and Stripe billing status.' },
  { key: 'billing:write', label: 'Billing: Write', category: 'Billing', description: 'Manage customer billing, Stripe subscriptions, credits, and refunds.' },
  { key: 'deploy:trigger', label: 'Deploy: Trigger', category: 'Operations', description: 'Trigger deployments and view build logs without SSH.' },
  { key: 'tokens:manage_own', label: 'Tokens: Manage Own', category: 'Security', description: 'Create, rotate, and revoke your own personal API tokens.' },
  { key: 'tokens:manage_all', label: 'Tokens: Manage All Users', category: 'Security', description: 'View, rotate, and revoke any user API token.' },
  { key: 'tokens:manage_project', label: 'Tokens: Manage Project Keys', category: 'Security', description: 'Create, rotate, and revoke customer project/website API keys.' },
  { key: 'users:manage', label: 'Users: Manage', category: 'Admin', description: 'Invite, approve, deactivate, and assign projects to users.' },
  { key: 'groups:manage', label: 'Groups: Manage RBAC', category: 'Admin', description: 'Modify RBAC group memberships and permissions.' },
  { key: 'secrets:manage', label: 'Secrets: Manage Provider Keys', category: 'Security', description: 'Add and rotate encrypted LLM and third-party integration credentials.' },
  { key: 'audit:read', label: 'Audit Log: Read', category: 'Security', description: 'View security and administrative audit logs.' },
];

const ALL_PERMISSION_KEYS = new Set(PERMISSIONS_CATALOG.map((p) => p.key));
const PROJECT_ALLOWED_SCOPES = new Set(['chat:widget', 'wiki:read']);

function clientIpFromReq(req) {
  if (!req) return '';
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || req.ip || '';
}

function hashToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function generateRawToken(kind) {
  const prefix = kind === 'project' ? 'bv_prj_' : 'bv_usr_';
  const secret = crypto.randomBytes(32).toString('base64url');
  return `${prefix}${secret}`;
}

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getUserGroups(userId) {
  if (!userId) return [];
  return db
    .prepare(
      `SELECT g.slug, g.name, g.description
       FROM user_groups ug
       JOIN groups g ON g.slug = ug.group_slug
       WHERE ug.user_id = ?
       ORDER BY (g.slug = 'super_admin') DESC, (g.slug = 'admin') DESC, g.name COLLATE NOCASE`
    )
    .all(userId);
}

function ensureDefaultUserGroup(userId, role) {
  if (!userId) return;
  const existing = db.prepare('SELECT 1 FROM user_groups WHERE user_id = ? LIMIT 1').get(userId);
  if (existing) return;
  if (role === 'admin') {
    const hasSuperAdmin =
      db.prepare("SELECT 1 FROM user_groups WHERE group_slug = 'super_admin' LIMIT 1").get() != null;
    db.prepare('INSERT OR IGNORE INTO user_groups (user_id, group_slug) VALUES (?, ?)').run(
      userId,
      hasSuperAdmin ? 'admin' : 'super_admin'
    );
  }
}

function getUserPermissions(user) {
  if (!user || !user.id) return [];
  const rows = db
    .prepare(
      `SELECT DISTINCT gp.permission
       FROM user_groups ug
       JOIN group_permissions gp ON gp.group_slug = ug.group_slug
       WHERE ug.user_id = ?`
    )
    .all(user.id);

  if (rows.length > 0) {
    return rows.map((r) => r.permission);
  }

  // Safe fallback for legacy admin rows that haven't been assigned a group yet.
  if (user.role === 'admin') {
    return db
      .prepare("SELECT permission FROM group_permissions WHERE group_slug = 'admin'")
      .all()
      .map((r) => r.permission);
  }
  return [];
}

function hasPermission(user, permission, tokenScopes = null) {
  if (!user) return false;
  const userPerms = getUserPermissions(user);
  if (!userPerms.includes(permission)) return false;
  if (Array.isArray(tokenScopes)) {
    return tokenScopes.includes(permission);
  }
  return true;
}

function toSqliteUtc(date) {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function computeTokenStatus(row) {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at) {
    const expMs = Date.parse(row.expires_at.replace(' ', 'T') + 'Z');
    if (Number.isFinite(expMs) && expMs <= Date.now()) return 'expired';
  }
  return 'active';
}

function formatTokenRow(row) {
  if (!row) return null;
  const status = computeTokenStatus(row);
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    token_prefix: row.token_prefix,
    user_id: row.user_id,
    owner_username: row.owner_username || null,
    owner_display_name: row.owner_display_name || null,
    project_slug: row.project_slug || null,
    project_name: row.project_name || null,
    scopes: parseJsonArray(row.scopes_json),
    allowed_origins: parseJsonArray(row.allowed_origins_json),
    created_by: row.created_by,
    created_by_username: row.created_by_username || null,
    created_at: row.created_at,
    expires_at: row.expires_at || null,
    last_used_at: row.last_used_at || null,
    last_used_ip: row.last_used_ip || '',
    revoked_at: row.revoked_at || null,
    rotated_from_id: row.rotated_from_id || null,
    status,
  };
}

function getTokenRecordById(id) {
  const row = db
    .prepare(
      `SELECT t.*,
              u.username AS owner_username,
              u.display_name AS owner_display_name,
              p.name AS project_name,
              c.username AS created_by_username
       FROM api_tokens t
       LEFT JOIN users u ON u.id = t.user_id
       LEFT JOIN portal_projects p ON p.slug = t.project_slug
       LEFT JOIN users c ON c.id = t.created_by
       WHERE t.id = ?`
    )
    .get(id);
  return formatTokenRow(row);
}

function listTokens({ userId = null, includeAll = false } = {}) {
  const baseSql = `
    SELECT t.*,
           u.username AS owner_username,
           u.display_name AS owner_display_name,
           p.name AS project_name,
           c.username AS created_by_username
    FROM api_tokens t
    LEFT JOIN users u ON u.id = t.user_id
    LEFT JOIN portal_projects p ON p.slug = t.project_slug
    LEFT JOIN users c ON c.id = t.created_by
  `;
  const rows = includeAll
    ? db.prepare(`${baseSql} ORDER BY (t.revoked_at IS NOT NULL) ASC, t.created_at DESC, t.id DESC`).all()
    : db
        .prepare(
          `${baseSql} WHERE t.kind = 'personal' AND t.user_id = ?
           ORDER BY (t.revoked_at IS NOT NULL) ASC, t.created_at DESC, t.id DESC`
        )
        .all(userId);
  return rows.map(formatTokenRow);
}

function createApiToken({
  kind,
  name,
  userId = null,
  projectSlug = null,
  scopes = [],
  allowedOrigins = [],
  expiresInDays = null,
  createdBy = null,
  rotatedFromId = null,
}) {
  const rawToken = generateRawToken(kind);
  const tokenHash = hashToken(rawToken);
  const tokenPrefix = rawToken.slice(0, 15);

  let expiresAt = null;
  if (expiresInDays !== null && expiresInDays !== undefined && expiresInDays !== '') {
    const days = Number(expiresInDays);
    if (Number.isFinite(days) && days > 0) {
      expiresAt = toSqliteUtc(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
    }
  }

  const info = db
    .prepare(
      `INSERT INTO api_tokens
        (kind, name, token_prefix, token_hash, user_id, project_slug, scopes_json, allowed_origins_json, created_by, expires_at, rotated_from_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      kind,
      String(name).trim(),
      tokenPrefix,
      tokenHash,
      userId,
      projectSlug,
      JSON.stringify(scopes),
      JSON.stringify(allowedOrigins),
      createdBy,
      expiresAt,
      rotatedFromId
    );

  return {
    token: rawToken,
    record: getTokenRecordById(info.lastInsertRowid),
  };
}

function rotateApiToken(id, { actorUserId, graceHours = 0 } = {}) {
  const existing = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);
  if (!existing) return null;

  const scopes = parseJsonArray(existing.scopes_json);
  const allowedOrigins = parseJsonArray(existing.allowed_origins_json);

  // Preserve original remaining TTL if there was one and it's in the future, otherwise no expiry.
  let expiresInDays = null;
  if (existing.expires_at) {
    const expMs = Date.parse(existing.expires_at.replace(' ', 'T') + 'Z');
    if (Number.isFinite(expMs) && expMs > Date.now()) {
      expiresInDays = Math.max(1, Math.ceil((expMs - Date.now()) / (24 * 60 * 60 * 1000)));
    }
  }

  const created = createApiToken({
    kind: existing.kind,
    name: existing.name,
    userId: existing.user_id,
    projectSlug: existing.project_slug,
    scopes,
    allowedOrigins,
    expiresInDays,
    createdBy: actorUserId,
    rotatedFromId: existing.id,
  });

  const hours = Number(graceHours) || 0;
  if (hours > 0 && !existing.revoked_at) {
    const graceExpiry = toSqliteUtc(new Date(Date.now() + Math.min(hours, 168) * 60 * 60 * 1000));
    db.prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run(graceExpiry, existing.id);
  } else if (!existing.revoked_at) {
    db.prepare("UPDATE api_tokens SET revoked_at = datetime('now') WHERE id = ?").run(existing.id);
  }

  return {
    token: created.token,
    record: created.record,
    previous: getTokenRecordById(existing.id),
  };
}

function updateApiToken(id, { name, scopes, allowedOrigins, expiresInDays, clearExpiration = false } = {}) {
  const existing = db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id);
  if (!existing) return null;

  const nextName = name !== undefined ? String(name).trim() : existing.name;
  const nextScopesJson = scopes !== undefined ? JSON.stringify(scopes) : existing.scopes_json;
  const nextOriginsJson =
    allowedOrigins !== undefined ? JSON.stringify(allowedOrigins) : existing.allowed_origins_json;

  let nextExpiresAt = existing.expires_at;
  if (clearExpiration) {
    nextExpiresAt = null;
  } else if (expiresInDays !== undefined && expiresInDays !== null && expiresInDays !== '') {
    const days = Number(expiresInDays);
    if (Number.isFinite(days) && days > 0) {
      nextExpiresAt = toSqliteUtc(new Date(Date.now() + days * 24 * 60 * 60 * 1000));
    }
  }

  db.prepare(
    `UPDATE api_tokens
     SET name = ?, scopes_json = ?, allowed_origins_json = ?, expires_at = ?
     WHERE id = ?`
  ).run(nextName, nextScopesJson, nextOriginsJson, nextExpiresAt, id);

  return getTokenRecordById(id);
}

function revokeApiToken(id) {
  const existing = db.prepare('SELECT id, revoked_at FROM api_tokens WHERE id = ?').get(id);
  if (!existing) return null;
  if (!existing.revoked_at) {
    db.prepare("UPDATE api_tokens SET revoked_at = datetime('now') WHERE id = ?").run(id);
  }
  return getTokenRecordById(id);
}

function revokeUserTokens(userId) {
  if (!userId) return 0;
  const info = db
    .prepare("UPDATE api_tokens SET revoked_at = datetime('now') WHERE kind = 'personal' AND user_id = ? AND revoked_at IS NULL")
    .run(userId);
  return info.changes;
}

function authenticateBearerToken(req) {
  const authHeader = req && req.headers && req.headers.authorization;
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return null;
  const raw = authHeader.slice(7).trim();
  if (!raw || (!raw.startsWith('bv_usr_') && !raw.startsWith('bv_prj_'))) return null;

  const hash = hashToken(raw);
  const row = db
    .prepare(
      `SELECT * FROM api_tokens
       WHERE token_hash = ?
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at >= datetime('now'))`
    )
    .get(hash);
  if (!row) return null;

  let user = null;
  if (row.kind === 'personal') {
    user = db
      .prepare(
        `SELECT id, username, email, email_verified, display_name, role, status, created_at
         FROM users WHERE id = ? AND status = 'active'`
      )
      .get(row.user_id);
    if (!user) return null;
  } else {
    // Project/service token — synthetic service principal scoped strictly to its project & scopes.
    user = {
      id: null,
      username: `project:${row.project_slug}`,
      email: '',
      email_verified: 0,
      display_name: row.name,
      role: 'service',
      status: 'active',
      project_slug: row.project_slug,
    };
  }

  const ip = clientIpFromReq(req);
  db.prepare("UPDATE api_tokens SET last_used_at = datetime('now'), last_used_ip = ? WHERE id = ?").run(ip, row.id);

  return {
    token: formatTokenRow({ ...row, last_used_ip: ip }),
    user,
    scopes: parseJsonArray(row.scopes_json),
  };
}

function logAudit(req, { action, targetType = '', targetId = '', details = {} } = {}) {
  try {
    const actorUserId = req && req.user && req.user.id ? req.user.id : null;
    const actorUsername = (req && req.user && req.user.username) || '';
    const actorTokenId = req && req.apiToken && req.apiToken.id ? req.apiToken.id : null;
    const ip = clientIpFromReq(req);
    db.prepare(
      `INSERT INTO audit_logs (actor_user_id, actor_username, actor_token_id, action, target_type, target_id, ip, details_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      actorUserId,
      actorUsername,
      actorTokenId,
      String(action || 'unknown'),
      String(targetType || ''),
      String(targetId || ''),
      ip,
      JSON.stringify(details || {})
    );
  } catch (err) {
    console.error('[brivoson] failed to write audit log:', err.message);
  }
}

function listAuditLogs(limit = 100) {
  const n = Math.min(Math.max(Number(limit) || 100, 1), 250);
  return db
    .prepare(
      `SELECT id, actor_user_id, actor_username, actor_token_id, action, target_type, target_id, ip, details_json, created_at
       FROM audit_logs
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(n)
    .map((r) => {
      let details = {};
      try {
        details = JSON.parse(r.details_json || '{}');
      } catch {
        details = {};
      }
      return { ...r, details };
    });
}

module.exports = {
  PERMISSIONS_CATALOG,
  ALL_PERMISSION_KEYS,
  PROJECT_ALLOWED_SCOPES,
  hashToken,
  generateRawToken,
  getUserGroups,
  ensureDefaultUserGroup,
  getUserPermissions,
  hasPermission,
  formatTokenRow,
  getTokenRecordById,
  listTokens,
  createApiToken,
  updateApiToken,
  rotateApiToken,
  revokeApiToken,
  revokeUserTokens,
  authenticateBearerToken,
  logAudit,
  listAuditLogs,
};

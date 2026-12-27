const crypto = require('crypto');
const express = require('express');
const { db } = require('../lib/db');
const {
  SESSION_COOKIE,
  LEGACY_SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  destroyUserSessions,
  sessionUser,
  readAllCookieValues,
  setSessionCookie,
  clearSessionCookies,
  getUserProjects,
  getUserAppGrants,
  canAccessApp,
  optionalAuth,
  requireAuth,
  requireAdmin,
  getUserAccessSummary,
} = require('../lib/auth');
const {
  SUPPORTED_PROVIDERS,
  getEnabledProviders,
  verifyGoogleIdToken,
  listUserOAuthIdentities,
  linkOAuthIdentity,
  resolveOAuthUser,
} = require('../lib/oauth');
const {
  ensureDefaultUserGroup,
  getUserGroups,
  getUserPermissions,
  revokeUserTokens,
  logAudit,
} = require('../lib/tokens');

const router = express.Router();

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hydrateInvite(row) {
  if (!row) return null;
  const projectGrants = parseJsonArray(row.project_grants_json);

  const projects = projectGrants
    .map((g) => {
      const slug = typeof g === 'string' ? g : g && g.project_slug;
      if (!slug) return null;
      const pr = db.prepare('SELECT slug, name, domain FROM portal_projects WHERE slug = ?').get(slug);
      return pr
        ? { project_slug: pr.slug, name: pr.name, domain: pr.domain, role: g && g.role === 'owner' ? 'owner' : 'member' }
        : null;
    })
    .filter(Boolean);

  const expired = new Date(row.expires_at.replace(' ', 'T') + 'Z').getTime() < Date.now();
  return {
    token: row.token,
    label: row.label,
    email: row.email,
    username_hint: row.username_hint,
    role: row.role,
    projectGrants: projects,
    used_by: row.used_by,
    used_at: row.used_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
    expired,
    usable: !row.used_at && !expired,
  };
}

function applyProjectGrants(userId, projectGrants = []) {
  const insProject = db.prepare(
    `INSERT INTO portal_project_members (project_slug, user_id, role)
     VALUES (?, ?, ?)
     ON CONFLICT(project_slug, user_id) DO UPDATE SET role = excluded.role`
  );

  for (const g of projectGrants) {
    const slug = typeof g === 'string' ? g : g && g.project_slug;
    if (!slug) continue;
    const exists = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(slug);
    if (!exists) continue;
    insProject.run(slug, userId, g && g.role === 'owner' ? 'owner' : 'member');
  }
}

// GET /api/auth/invite/:token — public preview of an invite link before registering.
router.get('/invite/:token', (req, res) => {
  const row = db.prepare('SELECT * FROM invite_tokens WHERE token = ?').get(req.params.token);
  if (!row) return res.status(404).json({ error: 'invite link not found' });
  const invite = hydrateInvite(row);
  if (invite.used_at) return res.status(410).json({ error: 'this invite link has already been used' });
  if (invite.expired) return res.status(410).json({ error: 'this invite link has expired' });
  res.json({
    label: invite.label,
    email: invite.email,
    username_hint: invite.username_hint,
    role: invite.role,
    projectGrants: invite.projectGrants,
    expires_at: invite.expires_at,
  });
});

// POST /api/auth/register
router.post('/register', (req, res) => {
  const { username, email = '', display_name = '', password, inviteToken = '' } = req.body || {};
  const trimmedUser = typeof username === 'string' ? username.trim() : '';
  const trimmedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const trimmedName = typeof display_name === 'string' ? display_name.trim() : '';

  if (!trimmedUser || !/^[a-zA-Z0-9_.-]{2,32}$/.test(trimmedUser)) {
    return res.status(400).json({ error: 'username must be 2–32 characters (letters, digits, _ . -)' });
  }
  if (typeof password !== 'string' || password.length < 8) {
    return res.status(400).json({ error: 'password must be at least 8 characters' });
  }

  const existing = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(trimmedUser);
  if (existing) return res.status(409).json({ error: 'username already taken' });

  let inviteRow = null;
  if (inviteToken) {
    inviteRow = db.prepare('SELECT * FROM invite_tokens WHERE token = ?').get(String(inviteToken).trim());
    if (!inviteRow) return res.status(400).json({ error: 'invalid invite link' });
    const hydrated = hydrateInvite(inviteRow);
    if (!hydrated.usable) {
      return res.status(410).json({ error: hydrated.used_at ? 'invite link already used' : 'invite link expired' });
    }
  }

  const isFirst = db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0;
  let role = 'customer';
  let status = 'pending';
  if (isFirst) {
    role = 'admin';
    status = 'active';
  } else if (inviteRow) {
    role = inviteRow.role === 'admin' ? 'admin' : 'customer';
    status = 'active';
  }

  const finalEmail = trimmedEmail || (inviteRow ? inviteRow.email : '');
  const emailVerified =
    inviteRow && inviteRow.email && finalEmail && inviteRow.email.toLowerCase() === finalEmail.toLowerCase() ? 1 : 0;

  const createTx = db.transaction(() => {
    const info = db
      .prepare(
        'INSERT INTO users (username, email, email_verified, display_name, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(trimmedUser, finalEmail, emailVerified, trimmedName, hashPassword(password), role, status);

    const userId = info.lastInsertRowid;
    ensureDefaultUserGroup(userId, role);
    if (inviteRow) {
      applyProjectGrants(userId, parseJsonArray(inviteRow.project_grants_json));
      db.prepare("UPDATE invite_tokens SET used_by = ?, used_at = datetime('now') WHERE token = ?").run(
        userId,
        inviteRow.token
      );
    }
    return userId;
  });

  const userId = createTx();
  const user = db
    .prepare('SELECT id, username, email, email_verified, display_name, role, status, created_at FROM users WHERE id = ?')
    .get(userId);

  if (status === 'active') {
    setSessionCookie(res, req, createSession(user.id));
    return res.status(201).json({ user, access: getUserAccessSummary(user) });
  }

  res.status(201).json({
    user,
    message: 'Account created — awaiting administrator approval.',
  });
});

// POST /api/auth/login — accepts username or email.
router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  const idInput = typeof username === 'string' ? username.trim() : '';
  if (!idInput || typeof password !== 'string') {
    return res.status(400).json({ error: 'username and password are required' });
  }

  const user = db
    .prepare('SELECT * FROM users WHERE LOWER(username) = LOWER(?) OR (email != \'\' AND LOWER(email) = LOWER(?))')
    .get(idInput, idInput);

  if (!user || !verifyPassword(password, user.password_hash)) {
    return res.status(401).json({ error: 'invalid username or password' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ error: 'account awaiting administrator approval' });
  }

  setSessionCookie(res, req, createSession(user.id));
  const safeUser = {
    id: user.id,
    username: user.username,
    email: user.email,
    email_verified: user.email_verified,
    display_name: user.display_name,
    role: user.role,
    status: user.status,
    created_at: user.created_at,
  };
  res.json({ user: safeUser, access: getUserAccessSummary(safeUser) });
});

// POST /api/auth/logout — destroys all session tokens present (current + legacy) across subdomains.
router.post('/logout', (req, res) => {
  for (const tok of [
    ...readAllCookieValues(req, SESSION_COOKIE),
    ...readAllCookieValues(req, LEGACY_SESSION_COOKIE),
  ]) {
    destroySession(tok);
  }
  clearSessionCookies(res, req);
  res.status(204).end();
});

// GET /api/auth/providers — advertises enabled sign-in methods (OAuth stays empty until enabled).
router.get('/providers', (_req, res) => {
  res.json({
    password: true,
    oauth: getEnabledProviders(),
  });
});

// POST /api/auth/oauth/:provider — popup OAuth sign-in / registration / account linking.
router.post('/oauth/:provider', optionalAuth, async (req, res) => {
  const provider = String(req.params.provider || '').toLowerCase();
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    return res.status(404).json({ error: 'unsupported OAuth provider' });
  }
  const enabled = getEnabledProviders().some((p) => p.id === provider);
  if (!enabled) {
    return res.status(501).json({ error: `${provider} sign-in is not enabled yet` });
  }
  if (provider !== 'google') {
    return res.status(501).json({ error: `${provider} token verification not yet implemented` });
  }

  const { credential = '', inviteToken = '' } = req.body || {};
  let profile;
  try {
    profile = await verifyGoogleIdToken(credential);
  } catch (err) {
    return res.status(401).json({ error: err.message || 'invalid Google credential' });
  }

  // If already signed in and explicitly linking (no invite token), attach Google to current user.
  if (req.user && !inviteToken && req.body && req.body.link === true) {
    try {
      linkOAuthIdentity(req.user.id, profile);
      return res.json({
        linked: true,
        user: req.user,
        oauthIdentities: listUserOAuthIdentities(req.user.id),
      });
    } catch (err) {
      return res.status(409).json({ error: err.message });
    }
  }

  let inviteRow = null;
  if (inviteToken) {
    inviteRow = db.prepare('SELECT * FROM invite_tokens WHERE token = ?').get(String(inviteToken).trim());
    if (!inviteRow) return res.status(400).json({ error: 'invalid invite link' });
    const hydrated = hydrateInvite(inviteRow);
    if (!hydrated.usable) {
      return res.status(410).json({ error: hydrated.used_at ? 'invite link already used' : 'invite link expired' });
    }
  }

  const { user, created } = resolveOAuthUser({
    ...profile,
    inviteRow,
    applyProjectGrants,
  });

  if (user.status !== 'active') {
    if (created) {
      return res.status(201).json({
        user,
        message: 'Account created — awaiting administrator approval.',
      });
    }
    return res.status(403).json({ error: 'account awaiting administrator approval' });
  }

  setSessionCookie(res, req, createSession(user.id));
  res.status(created ? 201 : 200).json({ user, access: getUserAccessSummary(user) });
});

// GET /api/auth/session — non-401 session check for public navbars & subdomain widgets.
router.get('/session', optionalAuth, (req, res) => {
  if (!req.user) return res.json({ authenticated: false, user: null });
  if (req.sessionFromLegacy && req.sessionToken) {
    setSessionCookie(res, req, req.sessionToken);
  }
  res.json({
    authenticated: true,
    user: req.user,
    access: getUserAccessSummary(req.user),
  });
});

// GET /api/auth/check — lightweight endpoint for Nginx `auth_request` on internal subdomains
// (e.g. finance.brivoson.com?role=admin or ?app=finance).
router.get('/check', optionalAuth, (req, res) => {
  if (!req.user) return res.status(401).end();
  const requiredRole = typeof req.query.role === 'string' ? req.query.role.trim() : '';
  const requiredApp = typeof req.query.app === 'string' ? req.query.app.trim() : '';
  if (requiredRole && req.user.role !== requiredRole) return res.status(403).end();
  if (requiredApp && !canAccessApp(req.user, requiredApp)) return res.status(403).end();
  res.set('X-Auth-User', req.user.username);
  res.set('X-Auth-Role', req.user.role);
  if (req.user.email) res.set('X-Auth-Email', req.user.email);
  res.status(204).end();
});

// POST /api/auth/introspect — internal server-to-server session verification for subdomains
// (e.g. task.brivoson.com). Protected by AUTH_INTROSPECT_SECRET so revocation, password
// resets, and disabling accounts on brivoson.com take effect immediately across subdomains.
router.post('/introspect', (req, res) => {
  const secret = (process.env.AUTH_INTROSPECT_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'introspection not configured' });
  const auth = req.headers.authorization || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const token = req.body && typeof req.body.token === 'string' ? req.body.token : '';
  const requiredApp = req.body && typeof req.body.app === 'string' ? req.body.app.trim() : '';
  const user = sessionUser(token);
  if (!user) return res.json({ active: false });
  if (requiredApp && !canAccessApp(user, requiredApp)) {
    return res.json({ active: false, reason: 'forbidden' });
  }
  const projects = getUserProjects(user).map((p) => p.slug);
  const apps = getUserAppGrants(user);
  res.json({
    active: true,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      email_verified: Boolean(user.email_verified),
      display_name: user.display_name,
      role: user.role,
      projects,
      apps,
    },
  });
});

// GET /api/auth/staff — internal server-to-server directory of active Brivoson employees (admins/staff)
// for subdomains like task.brivoson.com to populate assignee pickers. Protected by AUTH_INTROSPECT_SECRET.
router.get('/staff', (req, res) => {
  const secret = (process.env.AUTH_INTROSPECT_SECRET || '').trim();
  if (!secret) return res.status(503).json({ error: 'introspection not configured' });
  const auth = req.headers.authorization || '';
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const a = Buffer.from(provided);
  const b = Buffer.from(secret);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const rows = db
    .prepare(
      `SELECT id, username, display_name, email, role
       FROM users
       WHERE status = 'active' AND role IN ('admin', 'staff')
       ORDER BY LOWER(COALESCE(NULLIF(display_name, ''), username))`
    )
    .all();
  res.json({
    staff: rows.map((u) => ({
      id: u.id,
      username: u.username,
      name: (u.display_name || '').trim() || u.username,
      role: u.role,
    })),
  });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  // Seamlessly upgrade any legacy bv_sid cookie to bv_session on SESSION_COOKIE_DOMAIN (.brivoson.com).
  if (req.sessionFromLegacy && req.sessionToken) {
    setSessionCookie(res, req, req.sessionToken);
  }
  res.json({
    user: req.user,
    groups: getUserGroups(req.user.id),
    permissions: getUserPermissions(req.user),
    access: getUserAccessSummary(req.user),
    oauthIdentities: listUserOAuthIdentities(req.user.id),
  });
});

// POST /api/auth/change-password
router.post('/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || !currentPassword) {
    return res.status(400).json({ error: 'current password is required' });
  }
  if (typeof newPassword !== 'string' || newPassword.length < 8) {
    return res.status(400).json({ error: 'new password must be at least 8 characters' });
  }
  const row = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    return res.status(401).json({ error: 'current password is incorrect' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), req.user.id);
  // Revoke all existing sessions (including subdomains) and rotate this browser's session.
  destroyUserSessions(req.user.id);
  setSessionCookie(res, req, createSession(req.user.id));
  res.json({ ok: true });
});

// --- Admin: Users & Portal Project Permissions ---

router.get('/users', requireAuth, requireAdmin, (_req, res) => {
  const users = db
    .prepare('SELECT id, username, email, display_name, role, status, created_at FROM users ORDER BY created_at')
    .all();

  const projectPerms = db
    .prepare(
      `SELECT m.user_id, m.project_slug, m.role, p.name AS project_name, p.domain
       FROM portal_project_members m
       JOIN portal_projects p ON p.slug = m.project_slug`
    )
    .all();

  const projectsByUser = new Map();
  for (const pr of projectPerms) {
    if (!projectsByUser.has(pr.user_id)) projectsByUser.set(pr.user_id, []);
    projectsByUser.get(pr.user_id).push(pr);
  }

  res.json(
    users.map((u) => ({
      ...u,
      projectGrants: projectsByUser.get(u.id) || [],
    }))
  );
});

router.patch('/users/:id', requireAuth, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'user not found' });

  const { status, role, email, display_name } = req.body || {};
  if (status !== undefined && !['active', 'pending'].includes(status)) {
    return res.status(400).json({ error: 'invalid status' });
  }
  if (role !== undefined && !['admin', 'customer'].includes(role)) {
    return res.status(400).json({ error: 'invalid role' });
  }
  if (
    req.user.id === user.id &&
    ((status !== undefined && status !== 'active') || (role !== undefined && role !== 'admin'))
  ) {
    return res.status(400).json({ error: 'cannot demote or deactivate your own account' });
  }

  if (status !== undefined) {
    db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, user.id);
    if (status !== 'active') {
      destroyUserSessions(user.id);
      const revokedCount = revokeUserTokens(user.id);
      logAudit(req, {
        action: 'user.deactivate',
        targetType: 'user',
        targetId: String(user.id),
        details: { username: user.username, revoked_tokens: revokedCount },
      });
    }
  }
  if (role !== undefined) {
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, user.id);
    ensureDefaultUserGroup(user.id, role);
  }
  if (email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(String(email).trim(), user.id);
  if (display_name !== undefined) {
    db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(String(display_name).trim(), user.id);
  }

  res.json(
    db.prepare('SELECT id, username, email, display_name, role, status, created_at FROM users WHERE id = ?').get(user.id)
  );
});

router.delete('/users/:id', requireAuth, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'user not found' });
  if (req.user.id === user.id) {
    return res.status(400).json({ error: 'cannot delete your own account' });
  }
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  res.status(204).end();
});

// PUT /api/auth/users/:id/permissions — replace a user's portal project grants.
router.put('/users/:id/permissions', requireAuth, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'user not found' });

  const { projectGrants = [] } = req.body || {};
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM portal_project_members WHERE user_id = ?').run(user.id);
    applyProjectGrants(user.id, projectGrants);
  });
  tx();

  res.json({ ok: true });
});

// --- Admin: Customer Invite Links ---

router.get('/invites', requireAuth, requireAdmin, (_req, res) => {
  const rows = db.prepare('SELECT * FROM invite_tokens ORDER BY created_at DESC LIMIT 100').all();
  res.json(rows.map(hydrateInvite));
});

router.post('/invites', requireAuth, requireAdmin, (req, res) => {
  const {
    label = '',
    email = '',
    username_hint = '',
    role = 'customer',
    projectGrants = [],
    expiresInDays = 14,
  } = req.body || {};

  const safeRole = role === 'admin' ? 'admin' : 'customer';
  const days = Math.min(Math.max(Number(expiresInDays) || 14, 1), 90);
  const token = crypto.randomBytes(18).toString('base64url');

  const cleanProjects = Array.isArray(projectGrants)
    ? projectGrants
        .map((g) => (typeof g === 'string' ? { project_slug: g, role: 'member' } : g))
        .filter((g) => g && g.project_slug)
        .map((g) => ({ project_slug: String(g.project_slug), role: g.role === 'owner' ? 'owner' : 'member' }))
    : [];

  db.prepare(
    `INSERT INTO invite_tokens
       (token, label, email, username_hint, role, project_grants_json, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now', '+' || ? || ' days'))`
  ).run(
    token,
    String(label || '').trim(),
    String(email || '').trim().toLowerCase(),
    String(username_hint || '').trim(),
    safeRole,
    JSON.stringify(cleanProjects),
    req.user.id,
    days
  );

  const row = db.prepare('SELECT * FROM invite_tokens WHERE token = ?').get(token);
  const proto = req.get('x-forwarded-proto') || req.protocol || 'https';
  const host = req.get('host') || 'www.brivoson.com';
  const inviteUrl = `${proto}://${host}/login?invite=${encodeURIComponent(token)}`;

  res.status(201).json({ ...hydrateInvite(row), inviteUrl });
});

router.delete('/invites/:token', requireAuth, requireAdmin, (req, res) => {
  db.prepare('DELETE FROM invite_tokens WHERE token = ?').run(req.params.token);
  res.status(204).end();
});

module.exports = router;

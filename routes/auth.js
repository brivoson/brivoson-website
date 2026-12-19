const crypto = require('crypto');
const express = require('express');
const { db } = require('../lib/db');
const {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  cookieOpts,
  requireAuth,
  requireAdmin,
  getUserAccessSummary,
} = require('../lib/auth');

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
  const spaceGrants = parseJsonArray(row.space_grants_json);
  const pageGrants = parseJsonArray(row.page_grants_json);
  const projectGrants = parseJsonArray(row.project_grants_json);

  const spaces = spaceGrants
    .map((g) => {
      const sp = db.prepare('SELECT slug, name FROM wiki_spaces WHERE slug = ?').get(g.space_slug);
      return sp ? { space_slug: sp.slug, name: sp.name, access: g.access === 'write' ? 'write' : 'read' } : null;
    })
    .filter(Boolean);

  const pages = pageGrants
    .map((g) => {
      const pg = db
        .prepare(
          `SELECT p.id, p.space_slug, p.slug, p.title, s.name AS space_name
           FROM wiki_pages p JOIN wiki_spaces s ON s.slug = p.space_slug
           WHERE p.id = ?`
        )
        .get(g.page_id);
      return pg ? { ...pg, page_id: pg.id, access: g.access === 'write' ? 'write' : 'read' } : null;
    })
    .filter(Boolean);

  const projects = projectGrants
    .map((g) => {
      const slug = typeof g === 'string' ? g : g && g.project_slug;
      if (!slug) return null;
      const pr = db.prepare('SELECT slug, name, domain FROM portal_projects WHERE slug = ?').get(slug);
      return pr ? { project_slug: pr.slug, name: pr.name, domain: pr.domain, role: g.role === 'owner' ? 'owner' : 'member' } : null;
    })
    .filter(Boolean);

  const expired = new Date(row.expires_at.replace(' ', 'T') + 'Z').getTime() < Date.now();
  return {
    token: row.token,
    label: row.label,
    email: row.email,
    username_hint: row.username_hint,
    role: row.role,
    spaceGrants: spaces,
    pageGrants: pages,
    projectGrants: projects,
    used_by: row.used_by,
    used_at: row.used_at,
    expires_at: row.expires_at,
    created_at: row.created_at,
    expired,
    usable: !row.used_at && !expired,
  };
}

function applyGrantsToUser(userId, spaceGrants = [], pageGrants = [], projectGrants = []) {
  const insSpace = db.prepare(
    `INSERT INTO wiki_space_permissions (space_slug, user_id, access)
     VALUES (?, ?, ?)
     ON CONFLICT(space_slug, user_id) DO UPDATE SET access = excluded.access`
  );
  const insPage = db.prepare(
    `INSERT INTO wiki_page_permissions (page_id, user_id, access)
     VALUES (?, ?, ?)
     ON CONFLICT(page_id, user_id) DO UPDATE SET access = excluded.access`
  );
  const insProject = db.prepare(
    `INSERT INTO portal_project_members (project_slug, user_id, role)
     VALUES (?, ?, ?)
     ON CONFLICT(project_slug, user_id) DO UPDATE SET role = excluded.role`
  );

  for (const g of spaceGrants) {
    if (!g || !g.space_slug) continue;
    const exists = db.prepare('SELECT slug FROM wiki_spaces WHERE slug = ?').get(g.space_slug);
    if (!exists) continue;
    insSpace.run(g.space_slug, userId, g.access === 'write' ? 'write' : 'read');
  }
  for (const g of pageGrants) {
    if (!g || !g.page_id) continue;
    const exists = db.prepare('SELECT id FROM wiki_pages WHERE id = ?').get(Number(g.page_id));
    if (!exists) continue;
    insPage.run(Number(g.page_id), userId, g.access === 'write' ? 'write' : 'read');
  }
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
    spaceGrants: invite.spaceGrants,
    pageGrants: invite.pageGrants,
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

  const createTx = db.transaction(() => {
    const info = db
      .prepare(
        'INSERT INTO users (username, email, display_name, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(trimmedUser, trimmedEmail || (inviteRow ? inviteRow.email : ''), trimmedName, hashPassword(password), role, status);

    const userId = info.lastInsertRowid;
    if (inviteRow) {
      applyGrantsToUser(
        userId,
        parseJsonArray(inviteRow.space_grants_json),
        parseJsonArray(inviteRow.page_grants_json),
        parseJsonArray(inviteRow.project_grants_json)
      );
      db.prepare("UPDATE invite_tokens SET used_by = ?, used_at = datetime('now') WHERE token = ?").run(
        userId,
        inviteRow.token
      );
    }
    return userId;
  });

  const userId = createTx();
  const user = db
    .prepare('SELECT id, username, email, display_name, role, status, created_at FROM users WHERE id = ?')
    .get(userId);

  if (status === 'active') {
    res.cookie(SESSION_COOKIE, createSession(user.id), cookieOpts(req));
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

  res.cookie(SESSION_COOKIE, createSession(user.id), cookieOpts(req));
  const safeUser = {
    id: user.id,
    username: user.username,
    email: user.email,
    display_name: user.display_name,
    role: user.role,
    status: user.status,
    created_at: user.created_at,
  };
  res.json({ user: safeUser, access: getUserAccessSummary(safeUser) });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  if (req.cookies && req.cookies[SESSION_COOKIE]) {
    destroySession(req.cookies[SESSION_COOKIE]);
  }
  res.clearCookie(SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false }));
  res.status(204).end();
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user, access: getUserAccessSummary(req.user) });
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
  res.json({ ok: true });
});

// --- Admin: Users & Permissions ---

router.get('/users', requireAuth, requireAdmin, (_req, res) => {
  const users = db
    .prepare('SELECT id, username, email, display_name, role, status, created_at FROM users ORDER BY created_at')
    .all();

  const spacePerms = db
    .prepare(
      `SELECT sp.user_id, sp.space_slug, sp.access, s.name AS space_name
       FROM wiki_space_permissions sp
       JOIN wiki_spaces s ON s.slug = sp.space_slug`
    )
    .all();

  const pagePerms = db
    .prepare(
      `SELECT pp.user_id, pp.page_id, pp.access, p.space_slug, p.slug, p.title
       FROM wiki_page_permissions pp
       JOIN wiki_pages p ON p.id = pp.page_id`
    )
    .all();

  const projectPerms = db
    .prepare(
      `SELECT m.user_id, m.project_slug, m.role, p.name AS project_name, p.domain
       FROM portal_project_members m
       JOIN portal_projects p ON p.slug = m.project_slug`
    )
    .all();

  const spacesByUser = new Map();
  for (const sp of spacePerms) {
    if (!spacesByUser.has(sp.user_id)) spacesByUser.set(sp.user_id, []);
    spacesByUser.get(sp.user_id).push(sp);
  }
  const pagesByUser = new Map();
  for (const pp of pagePerms) {
    if (!pagesByUser.has(pp.user_id)) pagesByUser.set(pp.user_id, []);
    pagesByUser.get(pp.user_id).push(pp);
  }
  const projectsByUser = new Map();
  for (const pr of projectPerms) {
    if (!projectsByUser.has(pr.user_id)) projectsByUser.set(pr.user_id, []);
    projectsByUser.get(pr.user_id).push(pr);
  }

  res.json(
    users.map((u) => ({
      ...u,
      spaceGrants: spacesByUser.get(u.id) || [],
      pageGrants: pagesByUser.get(u.id) || [],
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

  if (status !== undefined) db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, user.id);
  if (role !== undefined) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, user.id);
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

// PUT /api/auth/users/:id/permissions — replace a user's space, page & portal project grants.
router.put('/users/:id/permissions', requireAuth, requireAdmin, (req, res) => {
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: 'user not found' });

  const { spaceGrants = [], pageGrants = [], projectGrants = [] } = req.body || {};
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM wiki_space_permissions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM wiki_page_permissions WHERE user_id = ?').run(user.id);
    db.prepare('DELETE FROM portal_project_members WHERE user_id = ?').run(user.id);
    applyGrantsToUser(user.id, spaceGrants, pageGrants, projectGrants);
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
    spaceGrants = [],
    pageGrants = [],
    projectGrants = [],
    expiresInDays = 14,
  } = req.body || {};

  const safeRole = role === 'admin' ? 'admin' : 'customer';
  const days = Math.min(Math.max(Number(expiresInDays) || 14, 1), 90);
  const token = crypto.randomBytes(18).toString('base64url');

  const cleanSpaces = Array.isArray(spaceGrants)
    ? spaceGrants
        .filter((g) => g && g.space_slug)
        .map((g) => ({ space_slug: String(g.space_slug), access: g.access === 'write' ? 'write' : 'read' }))
    : [];

  const cleanPages = Array.isArray(pageGrants)
    ? pageGrants
        .filter((g) => g && g.page_id)
        .map((g) => ({ page_id: Number(g.page_id), access: g.access === 'write' ? 'write' : 'read' }))
    : [];

  const cleanProjects = Array.isArray(projectGrants)
    ? projectGrants
        .map((g) => (typeof g === 'string' ? { project_slug: g, role: 'member' } : g))
        .filter((g) => g && g.project_slug)
        .map((g) => ({ project_slug: String(g.project_slug), role: g.role === 'owner' ? 'owner' : 'member' }))
    : [];

  db.prepare(
    `INSERT INTO invite_tokens
       (token, label, email, username_hint, role, space_grants_json, page_grants_json, project_grants_json, created_by, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+' || ? || ' days'))`
  ).run(
    token,
    String(label || '').trim(),
    String(email || '').trim().toLowerCase(),
    String(username_hint || '').trim(),
    safeRole,
    JSON.stringify(cleanSpaces),
    JSON.stringify(cleanPages),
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

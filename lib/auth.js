const crypto = require('crypto');
const { db } = require('./db');

const SESSION_COOKIE = 'bv_sid';
const SESSION_TTL_DAYS = Number(process.env.SESSION_TTL_DAYS || 14);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function createSession(userId) {
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare(
    `INSERT INTO sessions (token, user_id, expires_at)
     VALUES (?, ?, datetime('now', '+' || ? || ' days'))`
  ).run(token, userId, SESSION_TTL_DAYS);
  return token;
}

function destroySession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function sessionUser(token) {
  if (!token || typeof token !== 'string') return null;
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  return (
    db
      .prepare(
        `SELECT u.id, u.username, u.email, u.display_name, u.role, u.status, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at >= datetime('now') AND u.status = 'active'`
      )
      .get(token) || null
  );
}

function cookieOpts(req, { includeMaxAge = true } = {}) {
  const isHttps = Boolean(req.secure || req.get('x-forwarded-proto') === 'https');
  const opts = {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttps,
  };
  if (includeMaxAge) opts.maxAge = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
  return opts;
}

function optionalAuth(req, _res, next) {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  req.user = sessionUser(token);
  next();
}

function requireAuth(req, res, next) {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  const user = sessionUser(token);
  if (!user) return res.status(401).json({ error: 'authentication required' });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ error: 'administrator access required' });
}

function getUserProjects(user) {
  if (!user) return [];
  if (user.role === 'admin') {
    return db
      .prepare(
        `SELECT slug, name, domain, umami_website_id, wiki_space_slug, stripe_customer_id, plan_label, 'admin' AS member_role, created_at
         FROM portal_projects
         ORDER BY name COLLATE NOCASE`
      )
      .all();
  }
  return db
    .prepare(
      `SELECT p.slug, p.name, p.domain, p.umami_website_id, p.wiki_space_slug, p.stripe_customer_id, p.plan_label, m.role AS member_role, p.created_at
       FROM portal_project_members m
       JOIN portal_projects p ON p.slug = m.project_slug
       WHERE m.user_id = ?
       ORDER BY p.name COLLATE NOCASE`
    )
    .all(user.id);
}

function canAccessProject(user, projectSlug) {
  if (!user || !projectSlug) return null;
  if (user.role === 'admin') {
    return (
      db
        .prepare(
          `SELECT slug, name, domain, umami_website_id, wiki_space_slug, stripe_customer_id, plan_label, 'admin' AS member_role, created_at
           FROM portal_projects WHERE slug = ?`
        )
        .get(projectSlug) || null
    );
  }
  return (
    db
      .prepare(
        `SELECT p.slug, p.name, p.domain, p.umami_website_id, p.wiki_space_slug, p.stripe_customer_id, p.plan_label, m.role AS member_role, p.created_at
         FROM portal_project_members m
         JOIN portal_projects p ON p.slug = m.project_slug
         WHERE m.user_id = ? AND p.slug = ?`
      )
      .get(user.id, projectSlug) || null
  );
}

function getUserAccessSummary(user) {
  if (!user) return { spaces: [], pages: [], projects: [] };
  const projects = getUserProjects(user);
  if (user.role === 'admin') {
    const spaces = db
      .prepare(
        `SELECT s.slug, s.name, s.description, s.is_admin_only, 'write' AS access,
                (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
         FROM wiki_spaces s
         ORDER BY (s.slug = 'brivoson') DESC, s.name COLLATE NOCASE`
      )
      .all()
      .map((s) => ({ ...s, is_admin_only: !!s.is_admin_only }));
    return { spaces, pages: [], projects };
  }

  const spaces = db
    .prepare(
      `SELECT s.slug, s.name, s.description, s.is_admin_only, sp.access,
              (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
       FROM wiki_space_permissions sp
       JOIN wiki_spaces s ON s.slug = sp.space_slug
       WHERE sp.user_id = ? AND s.is_admin_only = 0
       ORDER BY s.name COLLATE NOCASE`
    )
    .all(user.id)
    .map((s) => ({ ...s, is_admin_only: false }));

  const pages = db
    .prepare(
      `SELECT p.id, p.space_slug, p.slug, p.title, p.category, s.name AS space_name, pp.access
       FROM wiki_page_permissions pp
       JOIN wiki_pages p ON p.id = pp.page_id
       JOIN wiki_spaces s ON s.slug = p.space_slug
       WHERE pp.user_id = ? AND s.is_admin_only = 0
       ORDER BY s.name COLLATE NOCASE, p.sort_order, p.title COLLATE NOCASE`
    )
    .all(user.id);

  return { spaces, pages, projects };
}

module.exports = {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  sessionUser,
  cookieOpts,
  optionalAuth,
  requireAuth,
  requireAdmin,
  getUserProjects,
  canAccessProject,
  getUserAccessSummary,
};

const crypto = require('crypto');
const { db } = require('./db');
const { authenticateBearerToken, hasPermission } = require('./tokens');

const SESSION_COOKIE = 'bv_session';
const LEGACY_SESSION_COOKIE = 'bv_sid';
const ALL_INTERNAL_APPS = ['portal', 'task', 'dashboard', 'chat', 'finance', 'bug'];

function getSessionTtlDays() {
  return Number(process.env.SESSION_TTL_DAYS || 14);
}

function getCookieDomain() {
  return (process.env.SESSION_COOKIE_DOMAIN || '').trim();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string' || !stored) return false;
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
  ).run(token, userId, getSessionTtlDays());
  return token;
}

function destroySession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function destroyUserSessions(userId, { exceptToken = null } = {}) {
  if (!userId) return;
  if (exceptToken) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, exceptToken);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
}

function sessionUser(token) {
  if (!token || typeof token !== 'string') return null;
  db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();
  return (
    db
      .prepare(
        `SELECT u.id, u.username, u.email, u.email_verified, u.display_name, u.role, u.status, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ? AND s.expires_at >= datetime('now') AND u.status = 'active'`
      )
      .get(token) || null
  );
}

// Reads EVERY value for `name` from the raw Cookie header (RFC 6265 allows a browser to send
// both a host-only cookie and a parent-domain cookie with the same name; cookie-parser only keeps
// the first one, which can shadow a valid session with a stale host-only cookie).
function readAllCookieValues(req, name) {
  const values = [];
  const header = req && req.headers && req.headers.cookie;
  if (typeof header === 'string' && header) {
    for (const part of header.split(';')) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const key = part.slice(0, idx).trim();
      if (key !== name) continue;
      let val = part.slice(idx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      try {
        val = decodeURIComponent(val);
      } catch {
        /* keep raw value if malformed */
      }
      if (val && !values.includes(val)) values.push(val);
    }
  }
  const parsed = req && req.cookies && req.cookies[name];
  if (typeof parsed === 'string' && parsed && !values.includes(parsed)) {
    values.push(parsed);
  }
  return values;
}

function sessionFromReq(req) {
  for (const token of readAllCookieValues(req, SESSION_COOKIE)) {
    const user = sessionUser(token);
    if (user) return { user, token, fromLegacy: false };
  }
  for (const token of readAllCookieValues(req, LEGACY_SESSION_COOKIE)) {
    const user = sessionUser(token);
    if (user) return { user, token, fromLegacy: true };
  }
  return null;
}

function sessionUserFromReq(req) {
  const found = sessionFromReq(req);
  return found ? found.user : null;
}

function cookieOpts(req, { includeMaxAge = true, includeDomain = true } = {}) {
  const isHttps = Boolean(req.secure || req.get('x-forwarded-proto') === 'https');
  const opts = {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttps,
  };
  const domain = getCookieDomain();
  if (includeDomain && domain) opts.domain = domain;
  if (includeMaxAge) opts.maxAge = getSessionTtlDays() * 24 * 60 * 60 * 1000;
  return opts;
}

function setSessionCookie(res, req, token) {
  const domain = getCookieDomain();
  if (domain) {
    // Clear any host-only bv_session first so it can never shadow the shared .brivoson.com cookie.
    res.clearCookie(SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: false }));
    res.clearCookie(LEGACY_SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: true }));
  }
  res.clearCookie(LEGACY_SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: false }));
  res.cookie(SESSION_COOKIE, token, cookieOpts(req));
}

function clearSessionCookies(res, req) {
  const domain = getCookieDomain();
  if (domain) {
    res.clearCookie(SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: true }));
    res.clearCookie(LEGACY_SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: true }));
  }
  res.clearCookie(SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: false }));
  res.clearCookie(LEGACY_SESSION_COOKIE, cookieOpts(req, { includeMaxAge: false, includeDomain: false }));
}

function optionalAuth(req, _res, next) {
  const found = sessionFromReq(req);
  req.user = found ? found.user : null;
  req.sessionToken = found ? found.token : null;
  req.sessionFromLegacy = found ? found.fromLegacy : false;
  next();
}

function requireAuth(req, res, next) {
  const found = sessionFromReq(req);
  if (found) {
    req.user = found.user;
    req.sessionToken = found.token;
    req.sessionFromLegacy = found.fromLegacy;
    req.authKind = 'session';
    req.apiToken = null;
    req.tokenScopes = null;
    return next();
  }
  const bearer = authenticateBearerToken(req);
  if (bearer) {
    req.user = bearer.user;
    req.sessionToken = null;
    req.sessionFromLegacy = false;
    req.authKind = 'token';
    req.apiToken = bearer.token;
    req.tokenScopes = bearer.scopes;
    return next();
  }
  return res.status(401).json({ error: 'authentication required' });
}

function requireAdmin(req, res, next) {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ error: 'administrator access required' });
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'authentication required' });
    if (hasPermission(req.user, permission, req.tokenScopes)) return next();
    return res.status(403).json({ error: `missing required permission: ${permission}` });
  };
}

function getUserProjects(user) {
  if (!user) return [];
  if (user.role === 'admin') {
    return db
      .prepare(
        `SELECT slug, name, domain, umami_website_id, stripe_customer_id, plan_label, 'admin' AS member_role, created_at
         FROM portal_projects
         ORDER BY name COLLATE NOCASE`
      )
      .all();
  }
  return db
    .prepare(
      `SELECT p.slug, p.name, p.domain, p.umami_website_id, p.stripe_customer_id, p.plan_label, m.role AS member_role, p.created_at
       FROM portal_project_members m
       JOIN portal_projects p ON p.slug = m.project_slug
       WHERE m.user_id = ?
       ORDER BY p.name COLLATE NOCASE`
    )
    .all(user.id);
}

function getUserAppGrants(user) {
  if (!user) return [];
  if (user.role === 'admin') return [...ALL_INTERNAL_APPS];
  const explicit = db
    .prepare('SELECT app_slug FROM user_app_grants WHERE user_id = ? ORDER BY app_slug')
    .all(user.id)
    .map((r) => r.app_slug);
  const apps = new Set(['portal', ...explicit]);
  if (getUserProjects(user).length > 0) apps.add('task');
  return Array.from(apps);
}

function canAccessApp(user, appSlug) {
  if (!user || !appSlug) return false;
  if (user.role === 'admin') return true;
  return getUserAppGrants(user).includes(appSlug);
}

function canAccessProject(user, projectSlug) {
  if (!user || !projectSlug) return null;
  if (user.role === 'admin') {
    return (
      db
        .prepare(
          `SELECT slug, name, domain, umami_website_id, stripe_customer_id, plan_label, 'admin' AS member_role, created_at
           FROM portal_projects WHERE slug = ?`
        )
        .get(projectSlug) || null
    );
  }
  return (
    db
      .prepare(
        `SELECT p.slug, p.name, p.domain, p.umami_website_id, p.stripe_customer_id, p.plan_label, m.role AS member_role, p.created_at
         FROM portal_project_members m
         JOIN portal_projects p ON p.slug = m.project_slug
         WHERE m.user_id = ? AND p.slug = ?`
      )
      .get(user.id, projectSlug) || null
  );
}

function getUserAccessSummary(user) {
  if (!user) return { spaces: [], projects: [], apps: [] };
  const projects = getUserProjects(user);
  const apps = getUserAppGrants(user);
  if (user.role === 'admin') {
    const spaces = db
      .prepare(
        `SELECT s.slug, s.name, s.description,
                (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
         FROM wiki_spaces s
         ORDER BY (s.slug = 'brivoson') DESC, s.name COLLATE NOCASE`
      )
      .all();
    return { spaces, projects, apps };
  }

  return { spaces: [], projects, apps };
}

module.exports = {
  SESSION_COOKIE,
  LEGACY_SESSION_COOKIE,
  ALL_INTERNAL_APPS,
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  destroyUserSessions,
  sessionUser,
  readAllCookieValues,
  sessionFromReq,
  sessionUserFromReq,
  cookieOpts,
  setSessionCookie,
  clearSessionCookies,
  optionalAuth,
  requireAuth,
  requireAdmin,
  requirePermission,
  getUserProjects,
  getUserAppGrants,
  canAccessApp,
  canAccessProject,
  getUserAccessSummary,
};

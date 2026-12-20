/**
 * OAuth identity architecture (Google & Apple) — backend-ready foundation.
 *
 * Kept disabled on the GUI until Phase 2 (Google GIS popup) and Phase 3 (Sign in with Apple JS)
 * are configured and enabled via `OAUTH_ENABLED=true` + provider env vars.
 *
 * Security invariants enforced here:
 *  1. Match by immutable `(provider, provider_sub)` first.
 *  2. Never auto-merge into an existing password account unless BOTH the OAuth provider email
 *     AND the existing account's email are verified (prevents unverified-email account takeover).
 *  3. OAuth-only accounts have `password_hash = ''` (verifyPassword rejects empty hashes).
 *  4. Users cannot unlink their last sign-in method (must have a password or another OAuth provider).
 */

const crypto = require('crypto');
const { db } = require('./db');

const SUPPORTED_PROVIDERS = ['google', 'apple'];

function isOAuthGloballyEnabled() {
  return String(process.env.OAUTH_ENABLED || '').toLowerCase() === 'true';
}

function getEnabledProviders() {
  if (!isOAuthGloballyEnabled()) return [];
  const enabled = [];
  if ((process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim()) {
    enabled.push({
      id: 'google',
      name: 'Google',
      clientId: process.env.GOOGLE_OAUTH_CLIENT_ID.trim(),
      mode: 'popup',
    });
  }
  if ((process.env.APPLE_OAUTH_CLIENT_ID || '').trim()) {
    enabled.push({
      id: 'apple',
      name: 'Apple',
      clientId: process.env.APPLE_OAUTH_CLIENT_ID.trim(),
      mode: 'popup',
    });
  }
  return enabled;
}

function normalizeUsername(seed) {
  const base = String(seed || '')
    .toLowerCase()
    .replace(/@.*$/, '')
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .slice(0, 24);
  const root = base.length >= 2 ? base : 'user';
  const exists = db.prepare('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)').get(root);
  if (!exists) return root;
  for (let i = 0; i < 10; i++) {
    const suffix = crypto.randomBytes(2).toString('hex');
    const candidate = `${root.slice(0, 27)}-${suffix}`;
    if (!db.prepare('SELECT 1 FROM users WHERE LOWER(username) = LOWER(?)').get(candidate)) {
      return candidate;
    }
  }
  return `user-${crypto.randomBytes(4).toString('hex')}`;
}

function listUserOAuthIdentities(userId) {
  return db
    .prepare(
      `SELECT id, provider, email, email_verified, created_at
       FROM oauth_identities
       WHERE user_id = ?
       ORDER BY created_at`
    )
    .all(userId);
}

function linkOAuthIdentity(userId, { provider, providerSub, email = '', emailVerified = false }) {
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new Error('unsupported OAuth provider');
  }
  if (!providerSub) {
    throw new Error('missing provider subject');
  }
  const existing = db
    .prepare('SELECT user_id FROM oauth_identities WHERE provider = ? AND provider_sub = ?')
    .get(provider, providerSub);
  if (existing && existing.user_id !== userId) {
    throw new Error(`this ${provider} account is already linked to another user`);
  }
  db.prepare(
    `INSERT INTO oauth_identities (user_id, provider, provider_sub, email, email_verified)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(provider, provider_sub) DO UPDATE SET
       email = excluded.email,
       email_verified = excluded.email_verified`
  ).run(userId, provider, providerSub, String(email || '').trim().toLowerCase(), emailVerified ? 1 : 0);
}

function unlinkOAuthIdentity(userId, provider) {
  const user = db.prepare('SELECT id, password_hash FROM users WHERE id = ?').get(userId);
  if (!user) throw new Error('user not found');
  const identities = listUserOAuthIdentities(userId);
  const remaining = identities.filter((i) => i.provider !== provider);
  if (!user.password_hash && remaining.length === 0) {
    throw new Error('cannot unlink your only sign-in method; set a password first');
  }
  db.prepare('DELETE FROM oauth_identities WHERE user_id = ? AND provider = ?').run(userId, provider);
}

/**
 * Resolves an already-verified OAuth profile to a Brivoson user.
 * Returns { user, created, linked }.
 */
function resolveOAuthUser({
  provider,
  providerSub,
  email = '',
  emailVerified = false,
  displayName = '',
  inviteRow = null,
  applyProjectGrants = null,
}) {
  if (!SUPPORTED_PROVIDERS.includes(provider)) {
    throw new Error('unsupported OAuth provider');
  }
  if (!providerSub) {
    throw new Error('missing provider subject');
  }

  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(displayName || '').trim();

  // 1. Existing link by immutable (provider, provider_sub)
  const linked = db
    .prepare(
      `SELECT u.id, u.username, u.email, u.email_verified, u.display_name, u.role, u.status, u.created_at
       FROM oauth_identities oi
       JOIN users u ON u.id = oi.user_id
       WHERE oi.provider = ? AND oi.provider_sub = ?`
    )
    .get(provider, providerSub);
  if (linked) {
    return { user: linked, created: false, linked: true };
  }

  // 2. Safe auto-link ONLY when both provider email AND existing Brivoson email are verified.
  if (cleanEmail && emailVerified) {
    const verifiedMatch = db
      .prepare(
        `SELECT id, username, email, email_verified, display_name, role, status, created_at
         FROM users
         WHERE LOWER(email) = LOWER(?) AND email_verified = 1`
      )
      .get(cleanEmail);
    if (verifiedMatch) {
      linkOAuthIdentity(verifiedMatch.id, { provider, providerSub, email: cleanEmail, emailVerified: true });
      return { user: verifiedMatch, created: false, linked: true };
    }
  }

  // 3. Create new account (active immediately if first user or valid invite; otherwise pending).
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

  const username = normalizeUsername((inviteRow && inviteRow.username_hint) || cleanEmail || cleanName || provider);

  const tx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO users (username, email, email_verified, display_name, password_hash, role, status)
         VALUES (?, ?, ?, ?, '', ?, ?)`
      )
      .run(
        username,
        cleanEmail || (inviteRow ? inviteRow.email : ''),
        emailVerified ? 1 : 0,
        cleanName || (inviteRow ? inviteRow.label : ''),
        role,
        status
      );
    const userId = info.lastInsertRowid;
    linkOAuthIdentity(userId, { provider, providerSub, email: cleanEmail, emailVerified });
    if (inviteRow) {
      if (typeof applyProjectGrants === 'function') {
        let grants = [];
        try {
          grants = JSON.parse(inviteRow.project_grants_json || '[]');
        } catch {
          grants = [];
        }
        applyProjectGrants(userId, Array.isArray(grants) ? grants : []);
      }
      db.prepare("UPDATE invite_tokens SET used_by = ?, used_at = datetime('now') WHERE token = ?").run(
        userId,
        inviteRow.token
      );
    }
    return userId;
  });

  const userId = tx();
  const user = db
    .prepare('SELECT id, username, email, email_verified, display_name, role, status, created_at FROM users WHERE id = ?')
    .get(userId);
  return { user, created: true, linked: true };
}

module.exports = {
  SUPPORTED_PROVIDERS,
  isOAuthGloballyEnabled,
  getEnabledProviders,
  listUserOAuthIdentities,
  linkOAuthIdentity,
  unlinkOAuthIdentity,
  resolveOAuthUser,
};

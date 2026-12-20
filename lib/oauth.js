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
const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

let googleJwksCache = { keys: [], expiresAt: 0 };

function resetJwksCache() {
  googleJwksCache = { keys: [], expiresAt: 0 };
}

async function fetchGoogleJwks(forceRefresh = false, fetchFn = fetch) {
  const now = Date.now();
  if (!forceRefresh && googleJwksCache.keys.length && now < googleJwksCache.expiresAt) {
    return googleJwksCache.keys;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetchFn(GOOGLE_CERTS_URL, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Google JWKS fetch failed (${res.status})`);
    const body = await res.json();
    const keys = Array.isArray(body && body.keys) ? body.keys : [];
    const cc = res.headers.get('cache-control') || '';
    const maxAgeMatch = cc.match(/max-age=(\d+)/i);
    const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;
    googleJwksCache = { keys, expiresAt: now + ttlMs };
    return keys;
  } finally {
    clearTimeout(timer);
  }
}

function decodeJwtPart(segment) {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
}

/**
 * Cryptographically verifies a Google Identity Services ID token (RS256 JWT)
 * against Google's JWKS and validates iss, aud, exp, sub.
 */
async function verifyGoogleIdToken(credential, { clientId = '', jwks = null, fetchFn = fetch } = {}) {
  const expectedAud = (clientId || process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim();
  if (!expectedAud) throw new Error('Google OAuth client ID is not configured');
  if (typeof credential !== 'string' || !credential.trim()) {
    throw new Error('missing Google credential');
  }
  const parts = credential.trim().split('.');
  if (parts.length !== 3) throw new Error('malformed Google credential');

  let header;
  let payload;
  try {
    header = decodeJwtPart(parts[0]);
    payload = decodeJwtPart(parts[1]);
  } catch {
    throw new Error('invalid Google credential encoding');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('unsupported Google credential algorithm');
  }

  let keys = jwks || (await fetchGoogleJwks(false, fetchFn));
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk && !jwks) {
    // Key rotation: retry once with fresh JWKS
    keys = await fetchGoogleJwks(true, fetchFn);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new Error('unknown Google signing key');

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], 'base64url');
  const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
  if (!valid) throw new Error('invalid Google credential signature');

  if (!GOOGLE_ISSUERS.has(payload.iss)) throw new Error('invalid Google issuer');
  if (payload.aud !== expectedAud) throw new Error('Google credential audience mismatch');
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec - 60) throw new Error('Google credential has expired');
  if (!payload.sub || typeof payload.sub !== 'string') throw new Error('missing Google subject');

  return {
    provider: 'google',
    providerSub: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '',
    emailVerified: Boolean(payload.email_verified),
    displayName: typeof payload.name === 'string' ? payload.name.trim() : '',
  };
}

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
  verifyGoogleIdToken,
  resetJwksCache,
  listUserOAuthIdentities,
  linkOAuthIdentity,
  unlinkOAuthIdentity,
  resolveOAuthUser,
};

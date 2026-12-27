const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-auth-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.SESSION_COOKIE_DOMAIN = '.brivoson.com';
process.env.AUTH_INTROSPECT_SECRET = 'test-introspect-secret';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');
const { createSession } = require('../lib/auth');
const { resolveOAuthUser, unlinkOAuthIdentity, verifyGoogleIdToken } = require('../lib/oauth');
const crypto = require('node:crypto');

let server;
let baseUrl;

function extractCookieValue(setCookieHeaders, name) {
  for (const h of setCookieHeaders) {
    const m = h.match(new RegExp(`^${name}=([^;]+)`));
    if (m && m[1]) return m[1];
  }
  return '';
}

before(async () => {
  const app = createApp({ dataDir: tmpDir });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('register + login sets bv_session on .brivoson.com and clears legacy/host-only cookies', async () => {
  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
    body: JSON.stringify({
      username: 'phil',
      email: 'phil@brivoson.com',
      display_name: 'Phil',
      password: 'supersecretpassword',
    }),
  });
  assert.equal(reg.status, 201);
  const regBody = await reg.json();
  assert.equal(regBody.user.role, 'admin');
  assert.equal(regBody.user.status, 'active');

  const cookies = reg.headers.getSetCookie();
  const sessionToken = extractCookieValue(cookies, 'bv_session');
  assert.ok(sessionToken.length > 20, 'expected bv_session token');
  assert.ok(
    cookies.some((c) => c.startsWith(`bv_session=${sessionToken}`) && c.includes('Domain=.brivoson.com') && c.includes('Secure')),
    'expected shared .brivoson.com Secure bv_session cookie'
  );
  assert.ok(
    cookies.some((c) => c.startsWith('bv_sid=;') && c.includes('Domain=.brivoson.com')),
    'expected legacy .brivoson.com bv_sid to be cleared'
  );
  assert.ok(
    cookies.some((c) => c.startsWith('bv_session=;') && !c.includes('Domain=')),
    'expected host-only bv_session to be cleared'
  );

  // Duplicate stale host-only cookie BEFORE valid domain cookie must NOT bounce /portal back to /login
  const portalRes = await fetch(`${baseUrl}/portal`, {
    redirect: 'manual',
    headers: { cookie: `bv_session=stale-dead-token; bv_session=${sessionToken}` },
  });
  assert.equal(portalRes.status, 200);

  const adminRes = await fetch(`${baseUrl}/portal/admin`, {
    redirect: 'manual',
    headers: { cookie: `bv_session=stale-dead-token; bv_session=${sessionToken}` },
  });
  assert.equal(adminRes.status, 200);

  const adminUsersRes = await fetch(`${baseUrl}/portal/admin/users`, {
    redirect: 'manual',
    headers: { cookie: `bv_session=${sessionToken}` },
  });
  assert.equal(adminUsersRes.status, 200);
  const adminUsersHtml = await adminUsersRes.text();
  assert.ok(adminUsersHtml.includes('portal-admin-shell.js'));
  assert.ok(adminUsersHtml.includes('portal-admin-users.js'));
});

test('legacy bv_sid cookie upgrades seamlessly to bv_session on /api/auth/session', async () => {
  const user = db.prepare("SELECT id FROM users WHERE username = 'phil'").get();
  const legacyToken = createSession(user.id);

  const res = await fetch(`${baseUrl}/api/auth/session`, {
    headers: { cookie: `bv_sid=${legacyToken}`, 'x-forwarded-proto': 'https' },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.user.username, 'phil');

  const setCookies = res.headers.getSetCookie();
  assert.ok(
    setCookies.some((c) => c.startsWith(`bv_session=${legacyToken}`) && c.includes('Domain=.brivoson.com')),
    'expected legacy bv_sid to be promoted to bv_session on .brivoson.com'
  );
});

test('logout revokes session immediately across introspection and /api/auth/check', async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
    body: JSON.stringify({ username: 'phil', password: 'supersecretpassword' }),
  });
  assert.equal(login.status, 200);
  const token = extractCookieValue(login.headers.getSetCookie(), 'bv_session');

  // Introspect active
  const intro1 = await fetch(`${baseUrl}/api/auth/introspect`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.AUTH_INTROSPECT_SECRET}`,
    },
    body: JSON.stringify({ token }),
  });
  const intro1Body = await intro1.json();
  assert.equal(intro1Body.active, true);
  assert.ok(intro1Body.user.apps.includes('finance'));

  // /api/auth/check for admin succeeds
  const checkAdmin = await fetch(`${baseUrl}/api/auth/check?role=admin&app=finance`, {
    headers: { cookie: `bv_session=${token}` },
  });
  assert.equal(checkAdmin.status, 204);
  assert.equal(checkAdmin.headers.get('x-auth-user'), 'phil');
  assert.equal(checkAdmin.headers.get('x-auth-role'), 'admin');

  // Logout
  const logout = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { cookie: `bv_session=${token}`, 'x-forwarded-proto': 'https' },
  });
  assert.equal(logout.status, 204);

  // Introspect immediately revoked
  const intro2 = await fetch(`${baseUrl}/api/auth/introspect`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.AUTH_INTROSPECT_SECRET}`,
    },
    body: JSON.stringify({ token }),
  });
  assert.deepEqual(await intro2.json(), { active: false });

  // /api/auth/check returns 401
  const checkAfter = await fetch(`${baseUrl}/api/auth/check?role=admin`, {
    headers: { cookie: `bv_session=${token}` },
  });
  assert.equal(checkAfter.status, 401);
});

test('non-admin customer is blocked from admin/finance checks and apps', async () => {
  // Create active customer directly via DB
  const info = db
    .prepare(
      "INSERT INTO users (username, email, email_verified, display_name, password_hash, role, status) VALUES ('client1', 'client1@example.com', 1, 'Client 1', '', 'customer', 'active')"
    )
    .run();
  const custToken = createSession(info.lastInsertRowid);

  const checkFinance = await fetch(`${baseUrl}/api/auth/check?app=finance`, {
    headers: { cookie: `bv_session=${custToken}` },
  });
  assert.equal(checkFinance.status, 403);

  const checkRoleAdmin = await fetch(`${baseUrl}/api/auth/check?role=admin`, {
    headers: { cookie: `bv_session=${custToken}` },
  });
  assert.equal(checkRoleAdmin.status, 403);

  const checkPortal = await fetch(`${baseUrl}/api/auth/check?app=portal`, {
    headers: { cookie: `bv_session=${custToken}` },
  });
  assert.equal(checkPortal.status, 204);

  const custAdminUsers = await fetch(`${baseUrl}/portal/admin/users`, {
    redirect: 'manual',
    headers: { cookie: `bv_session=${custToken}` },
  });
  assert.equal(custAdminUsers.status, 302);
  assert.equal(custAdminUsers.headers.get('location'), '/portal');
});

test('OAuth scaffold: disabled on /api/auth/providers, safe account linking invariants hold', async () => {
  const prov = await fetch(`${baseUrl}/api/auth/providers`);
  assert.equal(prov.status, 200);
  assert.deepEqual(await prov.json(), { password: true, oauth: [] });

  const oauthAttempt = await fetch(`${baseUrl}/api/auth/oauth/google`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ credential: 'fake' }),
  });
  assert.equal(oauthAttempt.status, 501);

  // Unverified email on existing user 'phil' (email_verified=0) must NOT be hijacked by OAuth auto-link
  const res1 = resolveOAuthUser({
    provider: 'google',
    providerSub: 'google-sub-999',
    email: 'phil@brivoson.com',
    emailVerified: true,
    displayName: 'Impersonator',
  });
  assert.equal(res1.created, true);
  assert.notEqual(res1.user.username, 'phil');
  assert.equal(res1.user.status, 'pending');

  // Cannot unlink the only sign-in method on an OAuth-only account
  assert.throws(() => unlinkOAuthIdentity(res1.user.id, 'google'), /only sign-in method/);

  // Verified email on existing user 'client1' (email_verified=1) safely auto-links
  const res2 = resolveOAuthUser({
    provider: 'apple',
    providerSub: 'apple-sub-123',
    email: 'client1@example.com',
    emailVerified: true,
    displayName: 'Client 1',
  });
  assert.equal(res2.created, false);
  assert.equal(res2.user.username, 'client1');
});

test('verifyGoogleIdToken verifies RS256 signature and enforces aud/exp/iss', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-kid-1', use: 'sig', alg: 'RS256' };
  const signJwt = (payload, hdr = { alg: 'RS256', kid: 'test-kid-1' }) => {
    const h = Buffer.from(JSON.stringify(hdr)).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
    return `${h}.${p}.${sig}`;
  };

  const now = Math.floor(Date.now() / 1000);
  const validJwt = signJwt({
    iss: 'https://accounts.google.com',
    aud: 'test-client-id.apps.googleusercontent.com',
    sub: '1234567890',
    email: 'Phil@Brivoson.com',
    email_verified: true,
    name: 'Phil Breedlove',
    exp: now + 3600,
  });

  const profile = await verifyGoogleIdToken(validJwt, {
    clientId: 'test-client-id.apps.googleusercontent.com',
    jwks: [jwk],
  });
  assert.deepEqual(profile, {
    provider: 'google',
    providerSub: '1234567890',
    email: 'phil@brivoson.com',
    emailVerified: true,
    displayName: 'Phil Breedlove',
  });

  // Wrong audience rejected
  await assert.rejects(
    () => verifyGoogleIdToken(validJwt, { clientId: 'other-client-id', jwks: [jwk] }),
    /audience mismatch/
  );

  // Expired token rejected
  const expiredJwt = signJwt({
    iss: 'https://accounts.google.com',
    aud: 'test-client-id.apps.googleusercontent.com',
    sub: '1234567890',
    exp: now - 300,
  });
  await assert.rejects(
    () => verifyGoogleIdToken(expiredJwt, { clientId: 'test-client-id.apps.googleusercontent.com', jwks: [jwk] }),
    /expired/
  );

  // Tampered payload rejected
  const parts = validJwt.split('.');
  const tampered = `${parts[0]}.${Buffer.from('{"sub":"evil"}').toString('base64url')}.${parts[2]}`;
  await assert.rejects(
    () => verifyGoogleIdToken(tampered, { clientId: 'test-client-id.apps.googleusercontent.com', jwks: [jwk] }),
    /signature/
  );
});

test('GET /api/auth/staff returns active admins/staff with valid secret and rejects unauthorized', async () => {
  const unauth = await fetch(`${baseUrl}/api/auth/staff`);
  assert.equal(unauth.status, 401);

  const wrong = await fetch(`${baseUrl}/api/auth/staff`, {
    headers: { authorization: 'Bearer wrong-secret' },
  });
  assert.equal(wrong.status, 401);

  // Add another active admin and a pending admin to verify filtering
  db.prepare(
    "INSERT INTO users (username, email, email_verified, display_name, password_hash, role, status) VALUES ('luke', 'luke@brivoson.com', 1, 'Luke Brivoson', '', 'admin', 'active')"
  ).run();
  db.prepare(
    "INSERT INTO users (username, email, email_verified, display_name, password_hash, role, status) VALUES ('pendingadmin', 'p@brivoson.com', 1, 'Pending Admin', '', 'admin', 'pending')"
  ).run();

  const ok = await fetch(`${baseUrl}/api/auth/staff`, {
    headers: { authorization: 'Bearer test-introspect-secret' },
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.ok(Array.isArray(body.staff));
  const usernames = body.staff.map((u) => u.username);
  assert.ok(usernames.includes('phil'));
  assert.ok(usernames.includes('luke'));
  assert.ok(!usernames.includes('client1'));
  assert.ok(!usernames.includes('pendingadmin'));
});

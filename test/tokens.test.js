const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-tokens-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.SESSION_COOKIE_DOMAIN = '';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');

let server;
let baseUrl;
let adminCookie;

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

  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'phil',
      email: 'phil@brivoson.com',
      display_name: 'Phil',
      password: 'supersecretpassword',
    }),
  });
  assert.equal(reg.status, 201);
  const sid = extractCookieValue(reg.headers.getSetCookie(), 'bv_session');
  adminCookie = `bv_session=${sid}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('admin can view /portal/admin/tokens and create scoped personal tokens for wiki access', async () => {
  const pageRes = await fetch(`${baseUrl}/portal/admin/tokens`, {
    redirect: 'manual',
    headers: { cookie: adminCookie },
  });
  assert.equal(pageRes.status, 200);
  const html = await pageRes.text();
  assert.ok(html.includes('portal-admin-tokens.js'));

  // Create read-only wiki token
  const createRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      kind: 'personal',
      name: 'Wiki Read Only',
      scopes: ['wiki:read'],
      expires_in_days: 30,
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.ok(created.token.startsWith('bv_usr_'));
  assert.deepEqual(created.record.scopes, ['wiki:read']);

  // Verify /api/tokens/me
  const meRes = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(meRes.status, 200);
  const meBody = await meRes.json();
  assert.equal(meBody.auth_kind, 'token');
  assert.equal(meBody.user.username, 'phil');
  assert.ok(meBody.groups.some((g) => g.slug === 'super_admin'));

  // Read wiki spaces works
  const spacesRes = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces`, {
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(spacesRes.status, 200);
  const spaces = await spacesRes.json();
  assert.ok(spaces.some((s) => s.slug === 'brivoson'));

  // Write wiki page is forbidden with read-only token
  const deniedWrite = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces/brivoson/pages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${created.token}` },
    body: JSON.stringify({ title: 'Should Fail', content: 'nope' }),
  });
  assert.equal(deniedWrite.status, 403);
});

test('read+write token supports wiki CRUD and immediate rotation revokes old token', async () => {
  const createRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      kind: 'personal',
      name: 'Wiki Full Agent',
      scopes: ['wiki:read', 'wiki:write'],
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();

  // Create page
  const postRes = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces/brivoson/pages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${created.token}` },
    body: JSON.stringify({ title: 'API Created Page', slug: 'api-created', content: '# Hello' }),
  });
  assert.equal(postRes.status, 201);

  // Update page
  const putRes = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces/brivoson/pages/api-created`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${created.token}` },
    body: JSON.stringify({ content: '# Updated' }),
  });
  assert.equal(putRes.status, 200);

  // Rotate immediately (grace_hours: 0)
  const rotRes = await fetch(`${baseUrl}/api/portal/admin/tokens/${created.record.id}/rotate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ grace_hours: 0 }),
  });
  assert.equal(rotRes.status, 201);
  const rotated = await rotRes.json();
  assert.notEqual(rotated.token, created.token);

  // Old token immediately rejected
  const oldAttempt = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${created.token}` },
  });
  assert.equal(oldAttempt.status, 401);

  // New token works to delete the page
  const delRes = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces/brivoson/pages/api-created`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(delRes.status, 204);
});

test('project token supports zero-downtime grace window rotation and audit logs record actions', async () => {
  const createRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      kind: 'project',
      name: 'Salas Chatbot Widget',
      project_slug: 'salas',
      scopes: ['chat:widget'],
      allowed_origins: ['https://salasmobilemechanic.com'],
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.ok(created.token.startsWith('bv_prj_'));

  // Rotate with 24h grace window
  const rotRes = await fetch(`${baseUrl}/api/portal/admin/tokens/${created.record.id}/rotate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ grace_hours: 24 }),
  });
  assert.equal(rotRes.status, 201);
  const rotated = await rotRes.json();

  // Both old and new tokens authenticate during grace window
  const oldMe = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${created.token}` },
  });
  const newMe = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${rotated.token}` },
  });
  assert.equal(oldMe.status, 200);
  assert.equal(newMe.status, 200);

  // Audit log contains create & rotate entries
  const auditRes = await fetch(`${baseUrl}/api/portal/admin/tokens/audit`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(auditRes.status, 200);
  const logs = await auditRes.json();
  assert.ok(logs.some((l) => l.action === 'token.create'));
  assert.ok(logs.some((l) => l.action === 'token.rotate'));
});

test('deactivating a user immediately revokes their personal API tokens', async () => {
  // Create a second admin user (e.g. Greg) via invite
  const invRes = await fetch(`${baseUrl}/api/auth/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ label: 'Greg', username_hint: 'greg', role: 'admin' }),
  });
  assert.equal(invRes.status, 201);
  const inv = await invRes.json();

  const gregReg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'greg',
      email: 'greg@brivoson.com',
      display_name: 'Greg',
      password: 'gregpassword123',
      inviteToken: inv.token,
    }),
  });
  assert.equal(gregReg.status, 201);
  const gregBody = await gregReg.json();
  const gregSid = extractCookieValue(gregReg.headers.getSetCookie(), 'bv_session');
  const gregCookie = `bv_session=${gregSid}`;

  // Greg creates a personal token
  const tokRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: gregCookie },
    body: JSON.stringify({ kind: 'personal', name: 'Greg CLI', scopes: ['wiki:read'] }),
  });
  assert.equal(tokRes.status, 201);
  const gregTok = await tokRes.json();

  // Token works before deactivation
  const beforeRes = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(beforeRes.status, 200);

  // Phil deactivates Greg
  const deactRes = await fetch(`${baseUrl}/api/auth/users/${gregBody.user.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ status: 'pending' }),
  });
  assert.equal(deactRes.status, 200);

  // Greg's token is immediately rejected
  const afterRes = await fetch(`${baseUrl}/api/tokens/me`, {
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(afterRes.status, 401);
});

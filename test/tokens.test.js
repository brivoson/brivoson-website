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
const { getDecryptedExternalSecretById, getDecryptedExternalSecret } = require('../lib/externalSecrets');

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

test('external service keys support create, metadata update, rotation, write-only masking, RBAC, and Tekmetric linkage', async () => {
  // 1. Create a Brivoson-wide Facebook/Meta external key
  const fbRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      name: 'Brivoson Facebook Page',
      service: 'meta_facebook',
      environment: 'production',
      metadata: {
        page_id: '1584567291401355',
        page_url: 'https://www.facebook.com/brivoson',
        app_name: 'Brivoson Page Agent',
      },
      secret_value: 'EAA_TEST_INITIAL_FB_TOKEN_9999',
      notes: 'Meta Business Settings -> System Users',
    }),
  });
  assert.equal(fbRes.status, 201);
  const fb = await fbRes.json();
  assert.equal(fb.service, 'meta_facebook');
  assert.equal(fb.project_slug, null);
  assert.equal(fb.metadata.page_id, '1584567291401355');
  assert.ok(fb.secret_hint.includes('…'));
  assert.equal(fb.encrypted_secret, undefined);
  assert.equal(fb.secret, undefined);
  assert.ok(!JSON.stringify(fb).includes('EAA_TEST_INITIAL_FB_TOKEN_9999'));

  // 2. Create a Salas Tekmetric external key
  const tekRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      name: 'Salas Tekmetric Production',
      service: 'tekmetric',
      project_slug: 'salas',
      environment: 'production',
      metadata: {
        base_url: 'https://shop.tekmetric.com',
        shop_id: '4321',
        client_id: 'salas_client_id',
      },
      secret_value: 'tek_secret_v1_abcdef',
      expires_at: '2027-06-01',
    }),
  });
  assert.equal(tekRes.status, 201);
  const tek = await tekRes.json();
  assert.equal(tek.project_slug, 'salas');
  assert.equal(tek.metadata.shop_id, '4321');
  assert.ok(!JSON.stringify(tek).includes('tek_secret_v1_abcdef'));

  // Server-side decryption returns v1 secret
  const decV1 = getDecryptedExternalSecret({ service: 'tekmetric', projectSlug: 'salas' });
  assert.equal(decV1.secret, 'tek_secret_v1_abcdef');

  // 3. Edit non-secret metadata without touching the secret
  const patchRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external/${tek.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      metadata: { base_url: 'https://shop.tekmetric.com', shop_id: '4321', client_id: 'salas_client_v2' },
    }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json();
  assert.equal(patched.metadata.client_id, 'salas_client_v2');
  assert.equal(getDecryptedExternalSecretById(tek.id).secret, 'tek_secret_v1_abcdef');

  // 4. Rotate secret on the API page
  const rotRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external/${tek.id}/rotate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      secret_value: 'tek_secret_v2_zyxwvu',
      expires_at: '2027-12-31',
    }),
  });
  assert.equal(rotRes.status, 200);
  const rotated = await rotRes.json();
  assert.notEqual(rotated.secret_hint, tek.secret_hint);
  assert.ok(!JSON.stringify(rotated).includes('tek_secret_v2_zyxwvu'));
  assert.equal(getDecryptedExternalSecretById(tek.id).secret, 'tek_secret_v2_zyxwvu');

  // 5. List never exposes plaintext secrets
  const listRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(listRes.status, 200);
  const listText = await listRes.text();
  assert.ok(!listText.includes('EAA_TEST_INITIAL_FB_TOKEN_9999'));
  assert.ok(!listText.includes('tek_secret_v2_zyxwvu'));

  // 6. Link a Salas chatbot's Tekmetric skill to this external key
  const botRes = await fetch(`${baseUrl}/api/portal/admin/chatbots`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ project_slug: 'salas', name: 'Salas Helper' }),
  });
  assert.equal(botRes.status, 201);
  const bot = await botRes.json();

  const skillRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/${bot.id}/skills/tekmetric`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ enabled: true, external_secret_id: tek.id, config: {} }),
  });
  assert.equal(skillRes.status, 200);
  const skill = await skillRes.json();
  assert.equal(skill.external_secret_id, tek.id);

  // 7. Token without secrets:manage cannot access external secrets
  const limitedTokRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ kind: 'personal', name: 'No Secrets', scopes: ['tokens:manage_own'] }),
  });
  const limitedTok = await limitedTokRes.json();
  const deniedExt = await fetch(`${baseUrl}/api/portal/admin/tokens/external`, {
    headers: { authorization: `Bearer ${limitedTok.token}` },
  });
  assert.equal(deniedExt.status, 403);

  // 8. Delete cleans up and audit logs recorded external_secret.* events
  const delRes = await fetch(`${baseUrl}/api/portal/admin/tokens/external/${fb.id}`, {
    method: 'DELETE',
    headers: { cookie: adminCookie },
  });
  assert.equal(delRes.status, 204);

  const auditRes = await fetch(`${baseUrl}/api/portal/admin/tokens/audit`, {
    headers: { cookie: adminCookie },
  });
  const logs = await auditRes.json();
  assert.ok(logs.some((l) => l.action === 'external_secret.create'));
  assert.ok(logs.some((l) => l.action === 'external_secret.rotate'));
  assert.ok(logs.some((l) => l.action === 'external_secret.delete'));
});

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-deploy-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.SESSION_COOKIE_DOMAIN = '';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');

let server;
let baseUrl;
let superAdminCookie;
let adminCookie;
const upstreamCalls = [];

function extractCookieValue(setCookieHeaders, name) {
  for (const h of setCookieHeaders) {
    const m = h.match(new RegExp(`^${name}=([^;]+)`));
    if (m && m[1]) return m[1];
  }
  return '';
}

before(async () => {
  const mockFetch = async (url, opts) => {
    upstreamCalls.push({ url, opts });
    if (url.endsWith('/status')) {
      return new Response(
        JSON.stringify({
          id: 'salas',
          sha: 'aaa1111',
          lastCommit: 'aaa1111 initial',
          staging: {
            id: 'salas-staging',
            url: 'https://staging.salasmobilemechanic.com',
            provisioned: true,
            sha: 'bbb2222',
            lastCommit: 'bbb2222 feat(SAL-42): staging fix',
            aheadCount: 1,
            aheadCommits: ['bbb2222 feat(SAL-42): staging fix (1m ago)'],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('event: step\ndata: "git pull"\n\nevent: deployed\ndata: {}\n\n', {
      status: 200,
      headers: { 'content-type': 'text/event-stream; charset=utf-8' },
    });
  };

  const app = createApp({
    dataDir: tmpDir,
    dashboardBaseUrl: 'http://127.0.0.1:3010',
    dashboardDeployApiKey: 'test-dashboard-deploy-key',
    fetchImpl: mockFetch,
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // First admin -> super_admin
  const reg1 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'phil', email: 'phil@brivoson.com', password: 'password1234' }),
  });
  superAdminCookie = `bv_session=${extractCookieValue(reg1.headers.getSetCookie(), 'bv_session')}`;

  // Second admin (Greg) -> admin (not super_admin)
  const invRes = await fetch(`${baseUrl}/api/auth/invites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: superAdminCookie },
    body: JSON.stringify({ label: 'Greg', username_hint: 'greg', role: 'admin' }),
  });
  const inv = await invRes.json();
  const reg2 = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'greg', email: 'greg@brivoson.com', password: 'password1234', inviteToken: inv.token }),
  });
  adminCookie = `bv_session=${extractCookieValue(reg2.headers.getSetCookie(), 'bv_session')}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('admin (Greg) can deploy company projects via Bearer API token without SSH, but cannot deploy personal sites', async () => {
  // Greg creates a personal API token with deploy:trigger
  const tokRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ kind: 'personal', name: 'Greg Deploy CLI', scopes: ['deploy:trigger'] }),
  });
  assert.equal(tokRes.status, 201);
  const gregTok = await tokRes.json();

  // List projects — should include company projects, exclude personal ones
  const listRes = await fetch(`${baseUrl}/api/portal/admin/deploy/projects`, {
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(listRes.status, 200);
  const { projects } = await listRes.json();
  assert.ok(projects.some((p) => p.id === 'story'));
  assert.ok(projects.some((p) => p.id === 'salas'));
  assert.ok(!projects.some((p) => p.id === 'finance'));

  // Trigger company deploy (story)
  const depRes = await fetch(`${baseUrl}/api/portal/admin/deploy/story`, {
    method: 'POST',
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(depRes.status, 200);
  const sseText = await depRes.text();
  assert.ok(sseText.includes('event: deployed'));
  assert.equal(upstreamCalls.length, 1);
  assert.equal(upstreamCalls[0].url, 'http://127.0.0.1:3010/api/deploy/story');
  assert.equal(upstreamCalls[0].opts.headers.Authorization, 'Bearer test-dashboard-deploy-key');

  // Personal project (finance) is forbidden for non-super_admin
  const personalRes = await fetch(`${baseUrl}/api/portal/admin/deploy/finance`, {
    method: 'POST',
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(personalRes.status, 403);

  // Audit log captured the deploy
  const auditRes = await fetch(`${baseUrl}/api/portal/admin/tokens/audit`, {
    headers: { cookie: superAdminCookie },
  });
  const logs = await auditRes.json();
  assert.ok(logs.some((l) => l.action === 'deploy.trigger' && l.target_id === 'story' && l.actor_username === 'greg'));

  // Staging deploy (salas-staging), status check, and production promotion
  assert.ok(projects.some((p) => p.id === 'salas-staging' && p.env === 'staging'));

  const stRes = await fetch(`${baseUrl}/api/portal/admin/deploy/salas-staging`, {
    method: 'POST',
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(stRes.status, 200);
  assert.ok((await stRes.text()).includes('event: deployed'));

  const statusRes = await fetch(`${baseUrl}/api/portal/admin/deploy/salas/status`, {
    headers: { authorization: `Bearer ${gregTok.token}` },
  });
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.staging.sha, 'bbb2222');
  assert.equal(statusJson.staging.aheadCount, 1);

  const promRes = await fetch(`${baseUrl}/api/portal/admin/deploy/salas/promote`, {
    method: 'POST',
    headers: { authorization: `Bearer ${gregTok.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sha: 'bbb2222' }),
  });
  assert.equal(promRes.status, 200);
  assert.ok((await promRes.text()).includes('event: deployed'));

  const auditRes2 = await fetch(`${baseUrl}/api/portal/admin/tokens/audit`, {
    headers: { cookie: superAdminCookie },
  });
  const logs2 = await auditRes2.json();
  assert.ok(logs2.some((l) => l.action === 'deploy.promote' && l.target_id === 'salas' && l.actor_username === 'greg'));
});

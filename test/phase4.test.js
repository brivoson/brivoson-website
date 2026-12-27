const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-phase4-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.BRIVOSON_MASTER_KEY = 'phase4-unit-test-master-key-32bytes!';
process.env.SESSION_COOKIE_DOMAIN = '';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');

let server;
let baseUrl;
let adminCookie;
let llmTurn = 0;

function extractCookieValue(setCookieHeaders, name) {
  for (const h of setCookieHeaders) {
    const m = h.match(new RegExp(`^${name}=([^;]+)`));
    if (m && m[1]) return m[1];
  }
  return '';
}

before(async () => {
  const mockFetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('/api/v1/oauth/token')) {
      return new Response(JSON.stringify({ access_token: 'tek-access-tok', expires_in: 3600 }), { status: 200 });
    }
    if (u.includes('/api/v1/repair-orders')) {
      return new Response(
        JSON.stringify({
          content: [
            {
              repairOrderNumber: '4821',
              repairOrderStatus: { name: 'In Progress' },
              estimatedCompletionDate: '2026-12-28',
              customerConcerns: 'Brake pad replacement',
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('openrouter.ai/api/v1/chat/completions')) {
      const body = JSON.parse(opts.body);
      const hasToolResult = body.messages.some((m) => m.role === 'tool');
      const lastUser = [...body.messages].reverse().find((m) => m.role === 'user');
      const lastText = String(lastUser?.content || '');
      llmTurn++;
      if (!hasToolResult && lastText.includes('4821')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_1',
                      type: 'function',
                      function: { name: 'tekmetric_lookup_repair_order', arguments: JSON.stringify({ repair_order_number: '4821' }) },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (!hasToolResult && lastText.includes('oil change')) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'tc_2',
                      type: 'function',
                      function: {
                        name: 'capture_customer_lead',
                        arguments: JSON.stringify({
                          name: 'Jane Doe',
                          phone: '555-0199',
                          vehicle: '2020 Ford F-150',
                          notes: 'Needs mobile oil change',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'All set! Here is your update.' } }],
        }),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify({ error: `unexpected mock url: ${u}` }), { status: 500 });
  };

  const app = createApp({ dataDir: tmpDir, fetchImpl: mockFetch });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'phil', email: 'phil@brivoson.com', password: 'password1234' }),
  });
  adminCookie = `bv_session=${extractCookieValue(reg.headers.getSetCookie(), 'bv_session')}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  }
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('unified Tasks module works via personal Bearer API token with scopes', async () => {
  const pageRes = await fetch(`${baseUrl}/portal/admin/tasks`, { headers: { cookie: adminCookie } });
  assert.equal(pageRes.status, 200);

  const tokRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ kind: 'personal', name: 'Tasks CLI', scopes: ['tasks:read', 'tasks:write'] }),
  });
  const tok = await tokRes.json();

  const createRes = await fetch(`${baseUrl}/api/portal/admin/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.token}` },
    body: JSON.stringify({ project_slug: 'brivoson', title: 'Launch unified tasks', priority: 'high' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.task_key, 'brivoson-1');

  const noteRes = await fetch(`${baseUrl}/api/portal/admin/tasks/brivoson-1/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.token}` },
    body: JSON.stringify({ body: 'Working great with single BRIVOSON_API_KEY!' }),
  });
  assert.equal(noteRes.status, 201);

  const getRes = await fetch(`${baseUrl}/api/portal/admin/tasks/brivoson-1`, {
    headers: { authorization: `Bearer ${tok.token}` },
  });
  assert.equal(getRes.status, 200);
  const full = await getRes.json();
  assert.equal(full.notes.length, 1);
});

test('customer chatbot uses encrypted secrets, enforces project token + origin, and runs Tekmetric & Lead Capture skills', async () => {
  const pageRes = await fetch(`${baseUrl}/portal/admin/chatbots`, { headers: { cookie: adminCookie } });
  assert.equal(pageRes.status, 200);

  // 1. Add encrypted LLM provider key
  const rawApiKey = 'sk-or-v1-super-secret-production-key-9999';
  const provRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ label: 'OpenRouter Prod', provider: 'openrouter', api_key: rawApiKey }),
  });
  assert.equal(provRes.status, 201);
  const prov = await provRes.json();
  assert.ok(!JSON.stringify(prov).includes(rawApiKey), 'raw API key must never be returned');

  // Verify encrypted at rest in SQLite
  const dbRow = db.prepare('SELECT encrypted_key FROM provider_secrets WHERE id = ?').get(prov.id);
  assert.ok(dbRow.encrypted_key.startsWith('v1:'));
  assert.ok(!dbRow.encrypted_key.includes(rawApiKey));

  // 2. Create Salas chatbot
  const botRes = await fetch(`${baseUrl}/api/portal/admin/chatbots`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      project_slug: 'salas',
      name: 'Salas Support Bot',
      provider_secret_id: prov.id,
      model_id: 'google/gemini-2.5-flash',
      include_project_wiki: true,
    }),
  });
  assert.equal(botRes.status, 201);
  const bot = await botRes.json();

  // 3. Enable Tekmetric + Lead Capture skills
  const tekRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/${bot.id}/skills/tekmetric`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      enabled: true,
      config: { shop_id: '777', client_id: 'tek-cid', client_secret: 'tek-super-secret' },
    }),
  });
  assert.equal(tekRes.status, 200);
  const tekBody = await tekRes.json();
  assert.equal(tekBody.config.client_secret, 'configured');

  const leadRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/${bot.id}/skills/lead_capture`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ enabled: true, config: { create_task: 'yes' } }),
  });
  assert.equal(leadRes.status, 200);

  // 4. Mint Salas project token with origin lock
  const tokRes = await fetch(`${baseUrl}/api/portal/admin/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      kind: 'project',
      name: 'Salas Website Widget',
      project_slug: 'salas',
      scopes: ['chat:widget'],
      allowed_origins: ['https://salasmobilemechanic.com'],
    }),
  });
  const siteTok = await tokRes.json();

  // Wrong origin rejected
  const badOrigin = await fetch(`${baseUrl}/api/chatbots/v1/message`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${siteTok.token}`,
      origin: 'https://evil-site.example',
    },
    body: JSON.stringify({ content: 'Hello' }),
  });
  assert.equal(badOrigin.status, 403);

  // Tekmetric tool call succeeds with valid origin
  const roRes = await fetch(`${baseUrl}/api/chatbots/v1/message`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${siteTok.token}`,
      origin: 'https://salasmobilemechanic.com',
    },
    body: JSON.stringify({ content: 'Can you check repair order 4821?' }),
  });
  assert.equal(roRes.status, 200);
  const roBody = await roRes.json();
  assert.deepEqual(roBody.tools_used, ['tekmetric_lookup_repair_order']);
  assert.ok(roBody.reply.length > 0);

  // Lead capture tool call saves lead AND auto-creates a work_request task in unified Tasks
  const lcRes = await fetch(`${baseUrl}/api/chatbots/v1/message`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${siteTok.token}`,
      origin: 'https://salasmobilemechanic.com',
    },
    body: JSON.stringify({ content: 'I need a mobile oil change for my F-150', conversationId: roBody.conversationId }),
  });
  assert.equal(lcRes.status, 200);
  const lcBody = await lcRes.json();
  assert.deepEqual(lcBody.tools_used, ['capture_customer_lead']);

  const leads = db.prepare('SELECT * FROM chatbot_leads WHERE chatbot_id = ?').all(bot.id);
  assert.equal(leads.length, 1);
  assert.equal(leads[0].name, 'Jane Doe');

  const leadTask = db.prepare("SELECT * FROM tasks WHERE project_slug = 'salas' AND type = 'work_request'").get();
  assert.ok(leadTask, 'expected Lead Capture skill to create a salas work_request task');
});

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-phase4-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.BRIVOSON_TASK_FILES_DIR = path.join(tmpDir, 'task-files');
process.env.BRIVOSON_MASTER_KEY = 'phase4-unit-test-master-key-32bytes!';
process.env.SESSION_COOKIE_DOMAIN = '';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');

let server;
let baseUrl;
let adminCookie;
let llmTurn = 0;
let lastOpenRouterBody = null;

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
      lastOpenRouterBody = body;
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
          usage: { prompt_tokens: 500, completion_tokens: 120, cost: 0.004 },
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
  assert.ok(Array.isArray(full.attachments));
  assert.ok(Array.isArray(full.events));
  assert.ok(full.events.length >= 2);
});

test('individual tasks support rich fields, customer visibility, note CRUD, attachments, and history', async () => {
  const detailPageRes = await fetch(`${baseUrl}/portal/admin/tasks/brivoson-1`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(detailPageRes.status, 200);

  // Create rich task with quote, estimate, labels, epic, client_visible
  const createRes = await fetch(`${baseUrl}/api/portal/admin/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      project_slug: 'salas',
      title: 'Add customer quote & attachment support',
      type: 'work_request',
      priority: 'urgent',
      labels: ['portal', 'attachments'],
      epic_key: 'brivoson-1',
      estimate_hours: 4.5,
      quote_cents: 45000,
      client_visible: true,
    }),
  });
  assert.equal(createRes.status, 201);
  const task = await createRes.json();
  assert.equal(task.task_key, 'salas-1');
  assert.equal(task.client_visible, true);
  assert.equal(task.estimate_hours, 4.5);
  assert.equal(task.quote_cents, 45000);
  assert.equal(task.approval_state, 'quoted');
  assert.deepEqual(task.labels, ['portal', 'attachments']);

  // Upload top-level attachment
  const fd1 = new FormData();
  fd1.append('file', new Blob(['hello pdf bytes'], { type: 'application/pdf' }), 'spec.pdf');
  fd1.append('kind', 'report');
  fd1.append('client_visible', 'true');
  const up1 = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}/attachments`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: fd1,
  });
  assert.equal(up1.status, 201);
  const att1 = await up1.json();
  assert.equal(att1.original_name, 'spec.pdf');
  assert.equal(att1.kind, 'report');
  assert.equal(att1.client_visible, true);

  // Reject disallowed file type (.html)
  const fdBad = new FormData();
  fdBad.append('file', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 'evil.html');
  const upBad = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}/attachments`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: fdBad,
  });
  assert.equal(upBad.status, 415);

  // Serve attachment with safe headers
  const dl1 = await fetch(`${baseUrl}${att1.url}`, { headers: { cookie: adminCookie } });
  assert.equal(dl1.status, 200);
  assert.equal(dl1.headers.get('x-content-type-options'), 'nosniff');
  assert.match(dl1.headers.get('content-disposition'), /^inline;/);
  assert.equal(await dl1.text(), 'hello pdf bytes');

  // Toggle attachment visibility & kind
  const patchAtt = await fetch(`${baseUrl}/api/portal/admin/tasks/attachments/${att1.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ client_visible: false, kind: 'deliverable' }),
  });
  assert.equal(patchAtt.status, 200);
  const att1Updated = await patchAtt.json();
  assert.equal(att1Updated.client_visible, false);
  assert.equal(att1Updated.kind, 'deliverable');

  // Add note + attach file to that note
  const noteRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ body: 'Initial internal note', kind: 'comment', client_visible: false }),
  });
  assert.equal(noteRes.status, 201);
  const note = await noteRes.json();
  assert.equal(note.client_visible, false);

  const fd2 = new FormData();
  fd2.append('file', new Blob(['note image'], { type: 'image/png' }), 'shot.png');
  fd2.append('note_id', String(note.id));
  const up2 = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}/attachments`, {
    method: 'POST',
    headers: { cookie: adminCookie },
    body: fd2,
  });
  assert.equal(up2.status, 201);
  const att2 = await up2.json();
  assert.equal(att2.note_id, note.id);
  assert.equal(att2.client_visible, false);

  // Toggling note visibility to true also updates its note-linked attachment visibility
  const patchNote = await fetch(`${baseUrl}/api/portal/admin/tasks/notes/${note.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ body: 'Updated customer-facing note', client_visible: true }),
  });
  assert.equal(patchNote.status, 200);
  const noteUpdated = await patchNote.json();
  assert.equal(noteUpdated.client_visible, true);

  // List endpoint includes counts & supports client_visible filter
  const listRes = await fetch(`${baseUrl}/api/portal/admin/tasks?client_visible=1`, {
    headers: { cookie: adminCookie },
  });
  const list = await listRes.json();
  const listed = list.find((x) => x.task_key === task.task_key);
  assert.ok(listed);
  assert.equal(listed.note_count, 1);
  assert.equal(listed.attachment_count, 2);

  // Detail endpoint reflects synced note attachment visibility and events
  const detailRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, {
    headers: { cookie: adminCookie },
  });
  const detail = await detailRes.json();
  const syncedAtt2 = detail.attachments.find((a) => a.id === att2.id);
  assert.equal(syncedAtt2.client_visible, true);
  assert.ok(detail.events.some((e) => e.action === 'attachment_added'));
  assert.ok(detail.events.some((e) => e.action === 'note_edited'));

  // Deleting note cascades its attachment and deletes file from disk
  const delNote = await fetch(`${baseUrl}/api/portal/admin/tasks/notes/${note.id}`, {
    method: 'DELETE',
    headers: { cookie: adminCookie },
  });
  assert.equal(delNote.status, 204);

  // Deleting top-level attachment works
  const delAtt = await fetch(`${baseUrl}/api/portal/admin/tasks/attachments/${att1.id}`, {
    method: 'DELETE',
    headers: { cookie: adminCookie },
  });
  assert.equal(delAtt.status, 204);
});

test('3-lane board views, pagination, pool claim, transition reason, and contract auto-promotion', async () => {
  // Create tasks across backlog (uncontracted work_request), todo (unassigned pool), in_review, and done
  const mk = async (body) => {
    const r = await fetch(`${baseUrl}/api/portal/admin/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 201);
    return r.json();
  };

  const tBacklog = await mk({
    project_slug: 'salas',
    title: 'Client intake needing contract',
    type: 'work_request',
    status: 'backlog',
    priority: 'high',
    assignee: '',
  });
  const tPool = await mk({
    project_slug: 'brivoson',
    title: 'Pool task waiting to be claimed',
    type: 'task',
    status: 'todo',
    assignee: '',
  });
  const tReview = await mk({
    project_slug: 'brivoson',
    title: 'Ready for review',
    type: 'feature',
    status: 'in_review',
    assignee: 'phil',
  });
  const tDone = await mk({
    project_slug: 'brivoson',
    title: 'Already completed',
    type: 'bug',
    status: 'done',
    assignee: 'phil',
  });

  // Paginated board view returns only active 3-lane tasks + accurate tab counts
  const boardRes = await fetch(`${baseUrl}/api/portal/admin/tasks?paginated=1&view=board`, {
    headers: { cookie: adminCookie },
  });
  assert.equal(boardRes.status, 200);
  const boardData = await boardRes.json();
  assert.ok(boardData.tasks.some((t) => t.task_key === tPool.task_key));
  assert.ok(boardData.tasks.some((t) => t.task_key === tReview.task_key));
  assert.ok(!boardData.tasks.some((t) => t.task_key === tBacklog.task_key));
  assert.ok(!boardData.tasks.some((t) => t.task_key === tDone.task_key));
  assert.ok(boardData.counts.backlog >= 1);
  assert.ok(boardData.counts.completed >= 1);
  assert.ok(boardData.counts.pool >= 1);

  // Pool scope filters to unassigned tasks, and /claim assigns to current user
  const poolRes = await fetch(`${baseUrl}/api/portal/admin/tasks?paginated=1&view=board&scope=pool`, {
    headers: { cookie: adminCookie },
  });
  const poolData = await poolRes.json();
  assert.ok(poolData.tasks.some((t) => t.task_key === tPool.task_key));
  assert.ok(!poolData.tasks.some((t) => t.task_key === tReview.task_key));

  const claimRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${tPool.task_key}/claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ start: true }),
  });
  assert.equal(claimRes.status, 200);
  const claimed = await claimRes.json();
  assert.equal(claimed.assignee, 'phil');
  assert.equal(claimed.status, 'in_progress');
  assert.ok(claimed.events.some((e) => e.action === 'claimed'));

  // PATCH with reason records reason in task_events
  const moveRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${tReview.task_key}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ status: 'done', reason: 'Human approved changes' }),
  });
  assert.equal(moveRes.status, 200);
  const moved = await moveRes.json();
  assert.equal(moved.status, 'done');
  assert.ok(moved.events.some((e) => e.action === 'updated' && e.detail.reason === 'Human approved changes'));

  // Linked contract completion auto-promotes backlog task -> todo (Pool) and sets approval_state = 'approved'
  const { finalizeDocument } = require('../lib/documents');
  const docInfo = db
    .prepare(
      `INSERT INTO documents (doc_key, title, status, content_md, source_task_key, created_by)
       VALUES (?, ?, 'pending', '# Service Agreement', ?, 'phil')`
    )
    .run(`doc-auto-${Date.now()}`, 'Auto-Promote Contract', tBacklog.task_key);
  await finalizeDocument(docInfo.lastInsertRowid, { actor: 'Test Client' });

  const promotedRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${tBacklog.task_key}`, {
    headers: { cookie: adminCookie },
  });
  const promoted = await promotedRes.json();
  assert.equal(promoted.status, 'todo');
  assert.equal(promoted.approval_state, 'approved');
  assert.ok(promoted.events.some((e) => e.action === 'contract_signed_promoted'));

  // Backlog & completed views include contract_status and pagination metadata
  const boardAfter = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks?paginated=1&view=board&project=salas`, {
      headers: { cookie: adminCookie },
    })
  ).json();
  const promotedInList = boardAfter.tasks.find((t) => t.task_key === tBacklog.task_key);
  assert.ok(promotedInList);
  assert.equal(promotedInList.contract_status, 'completed');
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

test('brivoson-3: provider key notes, customer accounts, 5x credit metering, throttling, portal balance & front-page native chat', async () => {
  // 1. Create provider key with notes, expiry, and spend limit, then PATCH notes
  const provRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/providers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      label: 'Brivoson Master OpenRouter',
      provider: 'openrouter',
      api_key: 'sk-or-v1-master-key-brivoson-3-test-key',
      expires_at: '2027-12-29',
      spend_limit_usd: 1000,
      notes: 'Expires after 1 year, $1k limit, created under phil@brivoson.com with Google OAuth',
    }),
  });
  assert.equal(provRes.status, 201);
  const masterKey = await provRes.json();
  assert.equal(masterKey.spend_limit_usd, 1000);
  assert.equal(masterKey.expires_at, '2027-12-29');
  assert.match(masterKey.notes, /phil@brivoson\.com/);

  const patchKeyRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/providers/${masterKey.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ notes: 'Updated note: $1k master cap, Google OAuth' }),
  });
  assert.equal(patchKeyRes.status, 200);
  assert.match((await patchKeyRes.json()).notes, /Updated note/);

  // 2. Create Brivoson customer chatbot account with customer notes & default master key
  const accRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      project_slug: 'brivoson',
      tier: 'pro',
      default_provider_secret_id: masterKey.id,
      monthly_credit_allowance: 4,
      markup_multiplier: 5.0,
      overage_policy: 'use_topup_then_stop',
      notes: 'Internal brivoson.com front-page assistant account',
    }),
  });
  assert.equal(accRes.status, 201);
  const acc = await accRes.json();
  assert.equal(acc.monthly_credit_allowance, 4);
  assert.equal(acc.notes, 'Internal brivoson.com front-page assistant account');

  // 3. Create Brivoson front-page bot inheriting the account's default master key
  const frontBotRes = await fetch(`${baseUrl}/api/portal/admin/chatbots`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({
      project_slug: 'brivoson',
      name: 'Brivoson Front-Page AI',
      provider_secret_id: null,
      model_id: 'google/gemini-2.5-flash',
      include_project_wiki: false,
    }),
  });
  assert.equal(frontBotRes.status, 201);

  // Filter chatbots by customer (?project=brivoson) returns ONLY brivoson bots
  const filteredRes = await fetch(`${baseUrl}/api/portal/admin/chatbots?project=brivoson`, {
    headers: { cookie: adminCookie },
  });
  const filteredBots = await filteredRes.json();
  assert.equal(filteredBots.length, 1);
  assert.equal(filteredBots[0].project_slug, 'brivoson');

  // 4. Front-page /api/chat/status and /api/chat/message route natively through the brivoson bot
  const statusRes = await fetch(`${baseUrl}/api/chat/status`);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.configured, true);
  assert.equal(statusBody.mode, 'native');
  assert.equal(statusBody.botName, 'Brivoson Front-Page AI');

  // Turn 1: mock cost = $0.004 -> 5x markup = $0.02 retail = 2 credits debited
  const msg1Res = await fetch(`${baseUrl}/api/chat/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Tell me about your services' }),
  });
  assert.equal(msg1Res.status, 200);
  const msg1 = await msg1Res.json();
  assert.equal(msg1.mode, 'native');
  assert.equal(lastOpenRouterBody.user, 'brivoson');
  assert.deepEqual(lastOpenRouterBody.usage, { include: true });

  // Client Portal AI usage endpoint shows 2 used / 2 remaining
  const usage1 = await (
    await fetch(`${baseUrl}/api/portal/projects/brivoson/ai-usage`, { headers: { cookie: adminCookie } })
  ).json();
  assert.equal(usage1.configured, true);
  assert.equal(usage1.account.monthly_credits_used, 2);
  assert.equal(usage1.account.monthly_credits_remaining, 2);

  // Turn 2: consumes remaining 2 monthly credits (4/4)
  const msg2Res = await fetch(`${baseUrl}/api/chat/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Second question' }),
  });
  assert.equal(msg2Res.status, 200);

  // Turn 3: 0 monthly + 0 top-up -> blocked with 402
  const msg3Res = await fetch(`${baseUrl}/api/chat/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Should be blocked' }),
  });
  assert.equal(msg3Res.status, 402);

  // Add top-up credits (+10 cr) -> Turn 4 succeeds and drains top-up bucket
  const topupRes = await fetch(`${baseUrl}/api/portal/admin/chatbots/accounts/brivoson/credits`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ action: 'topup_purchase', bucket: 'topup', delta_credits: 10, note: 'Test top-up' }),
  });
  assert.equal(topupRes.status, 200);

  const msg4Res = await fetch(`${baseUrl}/api/chat/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Using top-up credits' }),
  });
  assert.equal(msg4Res.status, 200);

  const usageAfterTopup = await (
    await fetch(`${baseUrl}/api/portal/projects/brivoson/ai-usage`, { headers: { cookie: adminCookie } })
  ).json();
  assert.equal(usageAfterTopup.account.topup_credits_balance, 8);

  // Suspend account -> immediately cut off with 402 even with top-up credits remaining
  await fetch(`${baseUrl}/api/portal/admin/chatbots/accounts/brivoson`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: adminCookie },
    body: JSON.stringify({ billing_status: 'suspended' }),
  });
  const msg5Res = await fetch(`${baseUrl}/api/chat/message`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: 'Unpaid account check' }),
  });
  assert.equal(msg5Res.status, 402);
});

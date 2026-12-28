const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brivoson-docs-test-'));
process.env.BRIVOSON_DB_PATH = path.join(tmpDir, 'brivoson.db');
process.env.BRIVOSON_WIKI_FILES_DIR = path.join(tmpDir, 'wiki-files');
process.env.BRIVOSON_TASK_FILES_DIR = path.join(tmpDir, 'task-files');
process.env.BRIVOSON_DOCUMENTS_DIR = path.join(tmpDir, 'documents');
process.env.BRIVOSON_MASTER_KEY = 'docs-unit-test-master-key-32bytes!!!';
process.env.SESSION_COOKIE_DOMAIN = '';
process.env.OAUTH_ENABLED = 'false';

const { createApp } = require('../server');
const { db } = require('../lib/db');

// Valid 1x1 transparent PNG
const SAMPLE_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  // Register first admin user
  const reg = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'phil',
      email: 'phil@brivoson.com',
      display_name: 'Phillip Breedlove',
      password: 'Password123!',
    }),
  });
  assert.equal(reg.status, 201);
  const sid = extractCookieValue(reg.headers.getSetCookie(), 'bv_session');
  assert.ok(sid);
  adminCookie = `bv_session=${sid}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('full document lifecycle: draft -> edit -> send -> multi-party e-sign -> finalized PDF -> save to wiki', async () => {
  const sampleMd = [
    '# OPERATING AGREEMENT OF BRIVOSON LLC',
    '',
    'Effective Date: **December 28, 2026**',
    '',
    '| Member | Signature | Date |',
    '| :--- | :--- | :--- |',
    '| **Phillip Breedlove** (50%) | {{signature:phil}} | {{date:phil}} |',
    '| **Gregory Miller** (50%) | {{signature:greg}} | {{date:greg}} |',
    '',
    '## EXHIBIT 1 — CAPITAL CONTRIBUTIONS',
    '',
    '- Phillip Breedlove: {{signature:phil}} ({{date:phil}})',
    '- Gregory Miller: {{signature:greg}} ({{date:greg}})',
  ].join('\n');

  // 1. Create draft
  const createRes = await fetch(`${baseUrl}/api/portal/admin/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Brivoson LLC Multi-Member Operating Agreement',
      source_task_key: 'admin-6',
      content_md: sampleMd,
      signers: [
        { signer_key: 'phil', name: 'Phillip Breedlove', email: 'phil@brivoson.com', role_label: 'Managing Member' },
        { signer_key: 'greg', name: 'Gregory Miller', email: 'greg@brivoson.com', role_label: 'Managing Member' },
      ],
    }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.match(created.doc_key, /^DOC-\d{4}-0001$/);
  assert.equal(created.status, 'draft');
  assert.equal(created.signers.length, 2);

  // 2. Preview draft PDF
  const draftPdfRes = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}/pdf`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(draftPdfRes.status, 200);
  const draftPdfBuf = Buffer.from(await draftPdfRes.arrayBuffer());
  assert.equal(draftPdfBuf.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.ok(draftPdfBuf.length > 1000);

  // 3. Send for signature (locks document & issues tokens)
  const sendRes = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(sendRes.status, 200);
  const sent = await sendRes.json();
  assert.equal(sent.document.status, 'pending');
  assert.equal(sent.document.content_sha256.length, 64);
  assert.equal(sent.signing_links.length, 2);

  // Editing a locked/pending doc is rejected
  const lockedEdit = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ title: 'Tampered Title' }),
  });
  assert.equal(lockedEdit.status, 409);

  const philToken = sent.signing_links.find((l) => l.signer_key === 'phil').url.split('/sign/')[1];
  const gregToken = sent.signing_links.find((l) => l.signer_key === 'greg').url.split('/sign/')[1];

  // 4. Signer 1 (Phil) views and signs
  const philView = await fetch(`${baseUrl}/api/sign/${philToken}`);
  assert.equal(philView.status, 200);
  const philViewData = await philView.json();
  assert.equal(philViewData.signer.status, 'viewed');

  const philSign = await fetch(`${baseUrl}/api/sign/${philToken}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signed_name: 'Phillip Breedlove',
      signature_type: 'draw',
      signature_data_url: SAMPLE_PNG_DATA_URL,
      consent_accepted: true,
    }),
  });
  assert.equal(philSign.status, 200);
  const philSignData = await philSign.json();
  assert.equal(philSignData.ok, true);
  assert.equal(philSignData.completed, false);
  assert.equal(philSignData.signer.status, 'signed');

  // 5. Signer 2 (Greg) signs -> auto-completes and persists finalized PDF
  const gregSign = await fetch(`${baseUrl}/api/sign/${gregToken}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signed_name: 'Gregory Miller',
      signature_type: 'type',
      signature_data_url: SAMPLE_PNG_DATA_URL,
      consent_accepted: true,
    }),
  });
  assert.equal(gregSign.status, 200);
  const gregSignData = await gregSign.json();
  assert.equal(gregSignData.completed, true);
  assert.equal(gregSignData.document.status, 'completed');

  // 6. Verify finalized PDF via both admin and signer endpoints
  const finalAdminPdf = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}/pdf`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(finalAdminPdf.status, 200);
  const finalBuf = Buffer.from(await finalAdminPdf.arrayBuffer());
  assert.equal(finalBuf.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.ok(finalBuf.length > 2000);

  const finalSignerPdf = await fetch(`${baseUrl}/api/sign/${gregToken}/pdf`);
  assert.equal(finalSignerPdf.status, 200);
  const signerBuf = Buffer.from(await finalSignerPdf.arrayBuffer());
  assert.equal(Buffer.compare(finalBuf, signerBuf), 0);

  // 7. Save finalized PDF directly to Internal Wiki (brivoson/brivoson-llc)
  const wikiSave = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}/save-to-wiki`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      space_slug: 'brivoson',
      page_slug: 'brivoson-llc',
      label: 'Operating Agreement (Executed).pdf',
    }),
  });
  assert.equal(wikiSave.status, 201);
  const savedWiki = await wikiSave.json();
  assert.equal(savedWiki.label, 'Operating Agreement (Executed).pdf');

  // 8. Duplicate -> send -> void invalidates token
  const dupRes = await fetch(`${baseUrl}/api/portal/admin/documents/${created.doc_key}/duplicate`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(dupRes.status, 201);
  const dup = await dupRes.json();
  assert.equal(dup.status, 'draft');

  const sendDup = await fetch(`${baseUrl}/api/portal/admin/documents/${dup.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(sendDup.status, 200);
  const dupToken = (await sendDup.json()).signing_links[0].url.split('/sign/')[1];

  const voidRes = await fetch(`${baseUrl}/api/portal/admin/documents/${dup.doc_key}/void`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ reason: 'Superseded' }),
  });
  assert.equal(voidRes.status, 200);
  assert.equal((await voidRes.json()).status, 'voided');

  const voidedView = await fetch(`${baseUrl}/api/sign/${dupToken}`);
  assert.equal(voidedView.status, 404);
});

test('task-linked contract workflow: auto-parse hooks -> start-signing -> auto-attach locked PDF -> multi-party -> verify -> complete', async () => {
  // 1. Create a task (simulating admin-9)
  const taskRes = await fetch(`${baseUrl}/api/portal/admin/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      project_slug: 'admin',
      title: 'Sign Operating Agreement',
      assignee: 'greg',
    }),
  });
  assert.equal(taskRes.status, 201);
  const task = await taskRes.json();

  // 2. Create a contract linked to the task with embedded signer & field hooks (no manual signers array!)
  const contractMd = [
    '<!-- contract-signers:',
    'phil | Phillip Breedlove | phil@brivoson.com | Managing Member',
    'greg | Gregory Miller | greg@brivoson.com | Managing Member',
    '-->',
    '# Brivoson LLC Operating Agreement',
    '',
    'Greg Notice Address: {{field:greg:Notice Address}}',
    '',
    '- Gregory Miller: {{signature:greg}} Date: {{date:greg}}',
    '- Phillip Breedlove: {{signature:phil}} Date: {{date:phil}}',
  ].join('\n');

  const docRes = await fetch(`${baseUrl}/api/portal/admin/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Operating Agreement Test',
      source_task_key: task.task_key,
      content_md: contractMd,
    }),
  });
  assert.equal(docRes.status, 201);
  const doc = await docRes.json();
  assert.equal(doc.signers.length, 2);
  assert.deepEqual(
    doc.signers.map((s) => s.signer_key),
    ['phil', 'greg']
  );

  // Task detail now surfaces the linked contract
  const taskBefore = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(taskBefore.documents.length, 1);
  assert.equal(taskBefore.documents[0].doc_key, doc.doc_key);

  // 3. Greg clicks "Sign Contract" (locks draft & returns signing_path for greg)
  const gregStart = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/start-signing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ signer_key: 'greg' }),
  });
  assert.equal(gregStart.status, 200);
  const gregStartData = await gregStart.json();
  assert.equal(gregStartData.document.status, 'pending');
  assert.equal(gregStartData.signer.signer_key, 'greg');
  const gregToken = gregStartData.signing_path.split('/sign/')[1];

  // 4. Greg fills his field and signs -> partially-signed locked PDF auto-attaches to task
  const gregSign = await fetch(`${baseUrl}/api/sign/${gregToken}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signed_name: 'Gregory Miller',
      signature_type: 'draw',
      signature_data_url: SAMPLE_PNG_DATA_URL,
      consent_accepted: true,
      field_values: { 'Notice Address': '123 Main St, Dallas, TX' },
    }),
  });
  assert.equal(gregSign.status, 200);
  const gregSignData = await gregSign.json();
  assert.equal(gregSignData.completed, false);
  assert.ok(gregSignData.document.task_attachment_id);

  // Task now has the locked contract PDF attached
  const taskAfterGreg = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(taskAfterGreg.attachments.length, 1);
  assert.equal(taskAfterGreg.attachments[0].kind, 'contract');
  assert.match(taskAfterGreg.attachments[0].original_name, /Signed-1-of-2\.pdf$/);
  assert.equal(taskAfterGreg.attachments[0].sha256.length, 64);

  // Contract cannot be altered once locked
  const tamperRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ content_md: '# Altered' }),
  });
  assert.equal(tamperRes.status, 409);

  // 5. Reassign task back to Phil, Phil clicks "Sign Contract" (auto-matches logged-in user phil@brivoson.com)
  const reassignRes = await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ assignee: 'phil' }),
  });
  assert.equal(reassignRes.status, 200);

  const philStart = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/start-signing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({}),
  });
  assert.equal(philStart.status, 200);
  const philStartData = await philStart.json();
  assert.equal(philStartData.signer.signer_key, 'phil');
  const philToken = philStartData.signing_path.split('/sign/')[1];

  const philSign = await fetch(`${baseUrl}/api/sign/${philToken}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signed_name: 'Phillip Breedlove',
      signature_type: 'type',
      signature_data_url: SAMPLE_PNG_DATA_URL,
      consent_accepted: true,
    }),
  });
  assert.equal(philSign.status, 200);
  const philSignData = await philSign.json();
  assert.equal(philSignData.completed, true);

  // Task attachment updated in-place to finalized signed PDF (still 1 attachment, updated name & hash)
  const taskAfterPhil = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(taskAfterPhil.attachments.length, 1);
  assert.match(taskAfterPhil.attachments[0].original_name, /Signed\.pdf$/);

  // Cryptographic verification passes
  const verifyRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/verify`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(verifyRes.status, 200);
  const verifyData = await verifyRes.json();
  assert.equal(verifyData.verified, true);
  assert.equal(verifyData.locked, true);
  assert.equal(verifyData.pdf_verified, true);
});

test('site-wide /view page and inline markdown serving in wiki', async () => {
  const viewRes = await fetch(`${baseUrl}/view?src=%2Fapi%2Fportal%2Fadmin%2Fwiki%2Ffiles%2F1&name=test.md`);
  assert.equal(viewRes.status, 200);
  const viewHtml = await viewRes.text();
  assert.match(viewHtml, /viewer-download-btn/);

  // Upload a .md file to brivoson/brivoson-llc wiki page and verify inline serving vs download=1
  const fd = new FormData();
  fd.append('file', new Blob(['# Hello Markdown\n\nTest body.'], { type: 'text/markdown' }), 'sample.md');
  const upRes = await fetch(`${baseUrl}/api/portal/admin/wiki/spaces/brivoson/pages/brivoson-llc/files/upload`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: fd,
  });
  assert.equal(upRes.status, 201);
  const uploaded = await upRes.json();

  const inlineRes = await fetch(`${baseUrl}${uploaded.href}`, { headers: { Cookie: adminCookie } });
  assert.equal(inlineRes.status, 200);
  assert.match(inlineRes.headers.get('content-disposition') || '', /^inline;/);
  assert.match(inlineRes.headers.get('content-type') || '', /^text\/plain/);

  const dlRes = await fetch(`${baseUrl}${uploaded.href}?download=1`, { headers: { Cookie: adminCookie } });
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers.get('content-disposition') || '', /^attachment;/);
});

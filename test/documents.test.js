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

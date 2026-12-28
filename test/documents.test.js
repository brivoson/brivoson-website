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

test('Tier 1 & 2: revisions/restore, templates, request-changes, pending banner, magic-link, reminders, expiry, and public /verify', async () => {
  // 1. Create a reusable template
  const tplRes = await fetch(`${baseUrl}/api/portal/admin/documents`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Standard MSA Template',
      is_template: true,
      content_md: '# MSA v1\n\nRate: $150/hr\n\n{{signature:phil}} {{date:phil}}',
      signers: [{ signer_key: 'phil', name: 'Phillip Breedlove', email: 'phil@brivoson.com', role_label: 'Owner' }],
    }),
  });
  assert.equal(tplRes.status, 201);
  const tpl = await tplRes.json();
  assert.equal(tpl.is_template, true);
  assert.equal(tpl.revisions.length, 1);

  // Filter templates list
  const tplList = await (
    await fetch(`${baseUrl}/api/portal/admin/documents?templates=1`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.ok(tplList.some((d) => d.doc_key === tpl.doc_key));

  // 2. Create a contract from the template linked to a task
  const task = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ project_slug: 'brivoson', title: 'Client MSA Signing' }),
    })
  ).json();

  const useRes = await fetch(`${baseUrl}/api/portal/admin/documents/${tpl.doc_key}/use-template`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ title: 'Acme Corp MSA', source_task_key: task.task_key }),
  });
  assert.equal(useRes.status, 201);
  const doc = await useRes.json();
  assert.equal(doc.is_template, false);
  assert.equal(doc.revisions.length, 1);

  // 3. Edit draft -> creates v2, then restore v1 -> creates v3
  const editRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ content_md: '# MSA v2\n\nRate: $175/hr\n\n{{signature:phil}} {{date:phil}}', revision_summary: 'Updated rate' }),
  });
  assert.equal(editRes.status, 200);
  const revs = await (
    await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/revisions`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(revs.length, 2);
  assert.equal(revs[0].version_number, 2);

  const v1 = revs.find((r) => r.version_number === 1);
  const restoreRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/revisions/${v1.id}/restore`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assert.equal(restored.revisions.length, 3);
  assert.match(restored.content_md, /\$150\/hr/);

  // 4. Send for signature -> appears in pending-signatures banner API for Phil
  const sendRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(sendRes.status, 200);

  const pendingBanner = await (
    await fetch(`${baseUrl}/api/portal/pending-signatures`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.ok(pendingBanner.some((p) => p.doc_key === doc.doc_key));

  // Open from banner issues a fresh signing link
  const openBanner = await (
    await fetch(`${baseUrl}/api/portal/pending-signatures/${doc.id}/open`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    })
  ).json();
  assert.match(openBanner.signing_path, /^\/sign\//);
  const token1 = openBanner.signing_path.split('/sign/')[1];

  // 5. Signer requests changes with proposed text -> creates v4 & returns to draft + posts note on task
  const chgRes = await fetch(`${baseUrl}/api/sign/${token1}/request-changes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: 'Can we do $160/hr?',
      proposed_content_md: '# MSA v4\n\nRate: $160/hr\n\n{{signature:phil}} {{date:phil}}',
    }),
  });
  assert.equal(chgRes.status, 200);
  const chgData = await chgRes.json();
  assert.equal(chgData.returned_to_draft, true);
  assert.equal(chgData.version_number, 4);

  const taskWithNote = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.ok(taskWithNote.notes.some((n) => n.body.includes('$160/hr')));

  // 6. Re-send, test magic link & reminder, then sign and verify on public /verify + /api/verify-pdf
  const resendDoc = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(resendDoc.status, 200);
  const sentDoc = await resendDoc.json();
  const signerId = sentDoc.document.signers[0].id;

  const remindRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/remind`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(remindRes.status, 200);
  assert.equal((await remindRes.json()).reminded, 1);

  const magicRes = await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/signers/${signerId}/magic-link`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(magicRes.status, 200);
  const magicToken = (await magicRes.json()).signing_path.split('/sign/')[1];

  // Test expiration enforcement (set expires_at to yesterday -> 410, then clear -> 200)
  await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ expires_at: '2020-01-01' }),
  });
  const expiredView = await fetch(`${baseUrl}/api/sign/${magicToken}`);
  assert.equal(expiredView.status, 410);

  await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ expires_at: '' }),
  });

  const signFinal = await fetch(`${baseUrl}/api/sign/${magicToken}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      signed_name: 'Phillip Breedlove',
      signature_type: 'draw',
      signature_data_url: SAMPLE_PNG_DATA_URL,
      consent_accepted: true,
    }),
  });
  assert.equal(signFinal.status, 200);
  assert.equal((await signFinal.json()).completed, true);

  // Public /verify page & /api/verify-pdf
  const verifyPage = await fetch(`${baseUrl}/verify`);
  assert.equal(verifyPage.status, 200);

  const completedDoc = await (
    await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(completedDoc.final_pdf_sha256.length, 64);

  const pubVerifyOk = await (
    await fetch(`${baseUrl}/api/verify-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256: completedDoc.final_pdf_sha256 }),
    })
  ).json();
  assert.equal(pubVerifyOk.verified, true);
  assert.equal(pubVerifyOk.document.doc_key, doc.doc_key);

  const pubVerifyBad = await (
    await fetch(`${baseUrl}/api/verify-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha256: '0'.repeat(64) }),
    })
  ).json();
  assert.equal(pubVerifyBad.verified, false);
});

test('POST /api/portal/admin/documents/preview-pdf renders unsaved draft without saving to DB', async () => {
  const beforeList = await (
    await fetch(`${baseUrl}/api/portal/admin/documents`, { headers: { Cookie: adminCookie } })
  ).json();

  const res = await fetch(`${baseUrl}/api/portal/admin/documents/preview-pdf`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({
      title: 'Unsaved Operating Agreement Preview',
      content_md: [
        '# OPERATING AGREEMENT OF BRIVOSON LLC',
        '',
        '> **Draft Notice:** Fill in all `[BRACKETED STUBS]` before execution.',
        '',
        'THIS OPERATING AGREEMENT (this **"Agreement"**) of **Brivoson LLC**, a Texas LLC (the **"Company"**).',
      ].join('\n'),
      signers: [{ signer_key: 'phil', name: 'Phillip Breedlove', email: 'phil@brivoson.com', role_label: 'Member' }],
    }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString('utf8'), '%PDF-');
  assert.ok(buf.length > 1000);

  const afterList = await (
    await fetch(`${baseUrl}/api/portal/admin/documents`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(afterList.length, beforeList.length);
});

test('prevents sending or signing a duplicate pending copy until the original is voided', async () => {
  const c1 = await (
    await fetch(`${baseUrl}/api/portal/admin/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Brivoson NDA Agreement',
        content_md: '# NDA\n{{signature:phil}}',
        signers: [{ signer_key: 'phil', name: 'Phillip Breedlove', email: 'phil@brivoson.com' }],
      }),
    })
  ).json();

  const send1 = await fetch(`${baseUrl}/api/portal/admin/documents/${c1.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(send1.status, 200);

  const dup = await (
    await fetch(`${baseUrl}/api/portal/admin/documents/${c1.doc_key}/duplicate`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    })
  ).json();
  assert.equal(dup.title, 'Brivoson NDA Agreement (Copy)');

  // Attempting to send or start-signing the duplicate while original is still pending must return 409
  const dupSend = await fetch(`${baseUrl}/api/portal/admin/documents/${dup.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(dupSend.status, 409);

  const dupSign = await fetch(`${baseUrl}/api/portal/admin/documents/${dup.doc_key}/start-signing`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({}),
  });
  assert.equal(dupSign.status, 409);

  // Once the original is voided, sending the duplicate succeeds
  const voidRes = await fetch(`${baseUrl}/api/portal/admin/documents/${c1.doc_key}/void`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
    body: JSON.stringify({ reason: 'Superseded' }),
  });
  assert.equal(voidRes.status, 200);

  const dupSendAfterVoid = await fetch(`${baseUrl}/api/portal/admin/documents/${dup.doc_key}/send`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
  });
  assert.equal(dupSendAfterVoid.status, 200);
});

test('signer rejecting a contract voids the document and posts a message to the linked task', async () => {
  const task = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ project_slug: 'admin', title: 'Reject Flow Task' }),
    })
  ).json();

  const doc = await (
    await fetch(`${baseUrl}/api/portal/admin/documents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        title: 'Client Proposal Agreement',
        source_task_key: task.task_key,
        content_md: '# Proposal\n{{signature:client}}',
        signers: [{ signer_key: 'client', name: 'Jane Client', email: 'jane@example.com' }],
      }),
    })
  ).json();

  const sent = await (
    await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}/send`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
    })
  ).json();
  const tok = sent.signing_links[0].url.split('/sign/')[1];

  const rejRes = await fetch(`${baseUrl}/api/sign/${tok}/decline`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Please adjust the payment schedule to Net 30.' }),
  });
  assert.equal(rejRes.status, 200);
  const rejData = await rejRes.json();
  assert.equal(rejData.status, 'voided');

  const updatedDoc = await (
    await fetch(`${baseUrl}/api/portal/admin/documents/${doc.doc_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.equal(updatedDoc.status, 'voided');

  const updatedTask = await (
    await fetch(`${baseUrl}/api/portal/admin/tasks/${task.task_key}`, { headers: { Cookie: adminCookie } })
  ).json();
  assert.ok(
    (updatedTask.notes || []).some((n) => n.body.includes('Please adjust the payment schedule to Net 30.')),
    'Expected rejection comment to be posted as a task message'
  );
});

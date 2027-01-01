'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { db, DOCUMENTS_DIR, TASK_FILES_DIR } = require('./db');
const { renderPdfBuffer } = require('./documentPdf');

function parseContractSignersFromMd(md) {
  const src = String(md || '');
  const out = [];
  const used = new Set();

  // 1) Explicit metadata comment: <!-- contract-signers:\n key | Name | email | Role \n-->
  const blockMatch = src.match(/<!--\s*contract-signers\s*:([\s\S]*?)-->/i);
  if (blockMatch) {
    const lines = blockMatch[1].split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length < 2) continue;
      const key = normalizeSignerKey(parts[0], out.length + 1);
      if (used.has(key)) continue;
      used.add(key);
      out.push({
        signer_key: key,
        name: parts[1] || key,
        email: (parts[2] || '').toLowerCase(),
        role_label: parts[3] || '',
        sign_order: out.length + 1,
      });
    }
    if (out.length) return out;
  }

  // 2) Fallback: discover signer keys from {{signature:key}} or {{field:key:Label}} tags
  const tagRe = /\{\{\s*(?:signature|sig|field)\s*:\s*([a-z0-9_-]+)(?:\s*:[^}]+)?\s*\}\}/gi;
  let m;
  while ((m = tagRe.exec(src)) !== null) {
    const key = normalizeSignerKey(m[1], out.length + 1);
    if (used.has(key)) continue;
    used.add(key);
    const prettyName = key.charAt(0).toUpperCase() + key.slice(1);
    out.push({
      signer_key: key,
      name: prettyName,
      email: '',
      role_label: '',
      sign_order: out.length + 1,
    });
  }
  return out;
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function generateSigningToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function normalizeSignerKey(raw, fallbackIdx = 1) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || `signer-${fallbackIdx}`;
}

function nextDocKey() {
  const year = new Date().getUTCFullYear();
  const prefix = `DOC-${year}-`;
  const rows = db.prepare('SELECT doc_key FROM documents WHERE doc_key LIKE ?').all(`${prefix}%`);
  let max = 0;
  for (const r of rows) {
    const m = String(r.doc_key || '').match(/^DOC-\d{4}-(\d+)$/);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`;
}

function findDocumentByIdOrKey(idOrKey) {
  const raw = String(idOrKey || '').trim();
  if (!raw) return null;
  const byKey = db.prepare('SELECT * FROM documents WHERE LOWER(doc_key) = LOWER(?)').get(raw);
  if (byKey) return byKey;
  if (/^\d+$/.test(raw)) {
    return db.prepare('SELECT * FROM documents WHERE id = ?').get(Number(raw)) || null;
  }
  return null;
}

function formatSigner(row, { includeEmail = true } = {}) {
  if (!row) return null;
  let fieldValues = {};
  try {
    fieldValues = JSON.parse(row.field_values_json || '{}');
    if (!fieldValues || typeof fieldValues !== 'object' || Array.isArray(fieldValues)) fieldValues = {};
  } catch {
    fieldValues = {};
  }
  const out = {
    id: row.id,
    document_id: row.document_id,
    signer_key: row.signer_key,
    name: row.name,
    role_label: row.role_label || '',
    sign_order: row.sign_order,
    status: row.status,
    signature_type: row.signature_type || '',
    has_signature: Boolean(row.signature_png_name),
    signed_name: row.signed_name || '',
    signed_at: row.signed_at || null,
    signed_ip: includeEmail ? row.signed_ip || '' : undefined,
    consent_accepted: Boolean(row.consent_accepted),
    viewed_at: row.viewed_at || null,
    decline_reason: row.decline_reason || '',
    emailed_at: row.emailed_at || null,
    field_values: fieldValues,
  };
  if (includeEmail) out.email = row.email;
  return out;
}

function formatEvent(row) {
  let details = {};
  try {
    details = JSON.parse(row.details_json || '{}');
  } catch {
    details = {};
  }
  return {
    id: row.id,
    document_id: row.document_id,
    signer_id: row.signer_id || null,
    event_type: row.event_type,
    actor: row.actor || '',
    ip: row.ip || '',
    user_agent: row.user_agent || '',
    details,
    created_at: row.created_at,
  };
}

function recordDocEvent(documentId, { signerId = null, eventType, actor = '', ip = '', userAgent = '', details = {} }) {
  db.prepare(
    `INSERT INTO document_events (document_id, signer_id, event_type, actor, ip, user_agent, details_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    documentId,
    signerId,
    String(eventType || 'event'),
    String(actor || ''),
    String(ip || ''),
    String(userAgent || '').slice(0, 300),
    JSON.stringify(details || {})
  );
}

function isDocumentExpired(doc) {
  if (!doc || !doc.expires_at) return false;
  const s = String(doc.expires_at).trim();
  if (!s) return false;
  // Support YYYY-MM-DD (end of day UTC) or ISO timestamp
  const norm = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59Z` : s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  const ts = Date.parse(norm);
  return !Number.isNaN(ts) && Date.now() > ts;
}

function recordDocumentRevision(docId, { title, contentMd, editedBy = 'system', summary = '' }) {
  const row = db
    .prepare('SELECT COALESCE(MAX(version_number), 0) AS max_v FROM document_revisions WHERE document_id = ?')
    .get(docId);
  const nextV = Number(row?.max_v || 0) + 1;
  const info = db
    .prepare(
      `INSERT INTO document_revisions (document_id, version_number, title, content_md, edited_by, summary)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(docId, nextV, String(title || ''), String(contentMd || ''), String(editedBy || 'system'), String(summary || '').slice(0, 300));
  return { id: info.lastInsertRowid, version_number: nextV };
}

function listDocumentRevisions(docId, { includeContent = false } = {}) {
  const cols = includeContent
    ? 'id, document_id, version_number, title, content_md, edited_by, summary, created_at'
    : 'id, document_id, version_number, title, edited_by, summary, created_at, LENGTH(content_md) AS content_length';
  return db
    .prepare(`SELECT ${cols} FROM document_revisions WHERE document_id = ? ORDER BY version_number DESC`)
    .all(docId);
}

async function notifyAdminsContractEvent({ cfg, mailer, doc, title, description, color = 0x2563eb, fields = [] }) {
  if (!cfg) return;
  const botToken = cfg.discord?.botToken;
  const channelId = cfg.discord?.channelId;
  if (botToken && channelId) {
    try {
      const fetchFn = cfg.fetchImpl || fetch;
      await fetchFn(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bot ${botToken}`,
        },
        body: JSON.stringify({
          embeds: [
            {
              title: String(title || `Contract Update: ${doc?.doc_key || ''}`).slice(0, 256),
              description: String(description || '').slice(0, 2048),
              color,
              fields: fields.filter(Boolean).slice(0, 10),
              footer: { text: `${doc?.doc_key || 'Brivoson'} • Electronic Signatures` },
              timestamp: new Date().toISOString(),
            },
          ],
        }),
      });
    } catch (err) {
      console.error('[brivoson] contract Discord notification failed:', err.message);
    }
  }
  if (mailer && cfg.ownerEmail) {
    try {
      const lines = [
        title,
        '',
        description,
        '',
        ...fields.filter(Boolean).map((f) => `${f.name}: ${f.value}`),
        '',
        `— Brivoson Electronic Signatures`,
      ];
      await mailer.sendMail({
        from: cfg.smtp.from,
        to: cfg.ownerEmail,
        subject: `[Brivoson Contract] ${title}`,
        text: lines.join('\n'),
      });
    } catch (err) {
      console.error('[brivoson] contract admin email failed:', err.message);
    }
  }
}

function loadDocumentDetail(docId) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc) return null;
  const signers = db
    .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
    .all(doc.id);
  const events = db
    .prepare('SELECT * FROM document_events WHERE document_id = ? ORDER BY created_at DESC, id DESC LIMIT 100')
    .all(doc.id);
  const revisions = listDocumentRevisions(doc.id, { includeContent: false });

  return {
    ...doc,
    is_template: Boolean(doc.is_template),
    allow_signer_edits: doc.allow_signer_edits === undefined ? true : Boolean(doc.allow_signer_edits),
    expired: isDocumentExpired(doc),
    signers: signers.map((s) => formatSigner(s, { includeEmail: true })),
    events: events.map(formatEvent),
    revisions,
  };
}

function publicBaseUrl(req) {
  const proto = (req.get('x-forwarded-proto') || req.protocol || 'https').split(',')[0].trim();
  const host = (req.get('x-forwarded-host') || req.get('host') || 'brivoson.com').split(',')[0].trim();
  return `${proto}://${host}`;
}

function clientIp(req) {
  const fwd = req.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || '';
}

function sanitizePdfFilename(title, docKey) {
  const base = String(title || docKey || 'document')
    .replace(/[^a-zA-Z0-9._ -]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);
  return `${base || docKey}.pdf`;
}

async function sendSignerInviteEmail({ mailer, cfg, doc, signer, signingUrl }) {
  if (!mailer || !signer.email) return false;
  try {
    await mailer.sendMail({
      from: cfg.smtp.from,
      to: signer.email,
      subject: `Signature Requested: ${doc.title} (${doc.doc_key})`,
      text: [
        `Hi ${signer.name},`,
        '',
        `You have been requested to review and electronically sign "${doc.title}" (${doc.doc_key}).`,
        '',
        `Open and sign here:`,
        signingUrl,
        '',
        `This link is unique to you. Please do not forward it.`,
        '',
        `— Brivoson Electronic Signatures`,
      ].join('\n'),
    });
    return true;
  } catch (err) {
    console.error('[brivoson] document invite email failed:', err.message);
    return false;
  }
}

async function emailExecutedPdf({ mailer, cfg, doc, recipients, pdfBuffer }) {
  if (!mailer || !recipients.length) return { sent: 0, error: mailer ? null : 'SMTP is not configured on this server.' };
  const filename = sanitizePdfFilename(doc.title, doc.doc_key);
  let sent = 0;
  for (const to of recipients) {
    try {
      await mailer.sendMail({
        from: cfg.smtp.from,
        to,
        subject: `Completed & Signed: ${doc.title} (${doc.doc_key})`,
        text: [
          `The document "${doc.title}" (${doc.doc_key}) has been signed by all parties.`,
          '',
          `The finalized PDF (including embedded signatures and the Certificate of Completion) is attached for your records.`,
          `Document SHA-256: ${doc.content_sha256 || '—'}`,
          '',
          `— Brivoson Electronic Signatures`,
        ].join('\n'),
        attachments: [
          {
            filename,
            content: pdfBuffer,
            contentType: 'application/pdf',
          },
        ],
      });
      sent++;
    } catch (err) {
      console.error('[brivoson] executed PDF email failed:', to, err.message);
    }
  }
  return { sent, error: null };
}

async function syncDocumentPdfToTask(docId, { actor = 'system', pdfBuffer = null } = {}) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc || !doc.source_task_key) return null;

  const task = db
    .prepare('SELECT * FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL')
    .get(String(doc.source_task_key).trim());
  if (!task) return null;

  const signers = db
    .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
    .all(doc.id);
  const signedCount = signers.filter((s) => s.status === 'signed').length;
  const totalCount = signers.length;

  let buffer = pdfBuffer;
  if (!buffer) {
    const events = db
      .prepare('SELECT * FROM document_events WHERE document_id = ? ORDER BY created_at ASC, id ASC')
      .all(doc.id);
    buffer = await renderPdfBuffer({ document: doc, signers, events });
  }

  const pdfHash = sha256Hex(buffer);
  const suffix =
    doc.status === 'completed'
      ? ' (Signed)'
      : signedCount > 0
        ? ` (Signed ${signedCount} of ${totalCount})`
        : '';
  const originalName = sanitizePdfFilename(`${doc.title}${suffix}`, doc.doc_key);

  fs.mkdirSync(TASK_FILES_DIR, { recursive: true });

  let existingAtt = null;
  if (doc.task_attachment_id) {
    existingAtt = db
      .prepare('SELECT * FROM task_attachments WHERE id = ? AND task_id = ?')
      .get(doc.task_attachment_id, task.id);
  }

  let attachmentId;
  if (existingAtt) {
    const dest = path.join(TASK_FILES_DIR, path.basename(existingAtt.stored_name));
    fs.writeFileSync(dest, buffer, { mode: 0o600 });
    db.prepare(
      `UPDATE task_attachments
       SET original_name = ?, mime_type = 'application/pdf', size_bytes = ?, sha256 = ?, uploaded_by = ?, created_at = datetime('now')
       WHERE id = ?`
    ).run(originalName, buffer.length, pdfHash, actor || 'system', existingAtt.id);
    attachmentId = existingAtt.id;
  } else {
    const storedName = crypto.randomUUID();
    const dest = path.join(TASK_FILES_DIR, storedName);
    fs.writeFileSync(dest, buffer, { flag: 'wx', mode: 0o600 });
    const info = db
      .prepare(
        `INSERT INTO task_attachments
          (task_id, note_id, kind, original_name, stored_name, mime_type, size_bytes, sha256, client_visible, uploaded_by)
         VALUES (?, NULL, 'contract', ?, ?, 'application/pdf', ?, ?, ?, ?)`
      )
      .run(task.id, originalName, storedName, buffer.length, pdfHash, task.client_visible ? 1 : 0, actor || 'system');
    attachmentId = info.lastInsertRowid;
    db.prepare('UPDATE documents SET task_attachment_id = ? WHERE id = ?').run(attachmentId, doc.id);
  }

  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
  db.prepare(
    `INSERT INTO task_events (task_id, actor, action, detail_json)
     VALUES (?, ?, ?, ?)`
  ).run(
    task.id,
    actor || 'system',
    doc.status === 'completed' ? 'contract_completed' : 'contract_signed',
    JSON.stringify({
      doc_key: doc.doc_key,
      attachment_id: attachmentId,
      signed_count: signedCount,
      signer_count: totalCount,
      sha256: pdfHash,
    })
  );

  return { attachment_id: attachmentId, original_name: originalName, sha256: pdfHash };
}

async function finalizeDocument(docId, { mailer = null, cfg = null, actor = 'system' } = {}) {
  db.prepare(
    `UPDATE documents
     SET status = 'completed', completed_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(docId);

  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  const signers = db
    .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
    .all(docId);

  recordDocEvent(docId, {
    eventType: 'completed',
    actor: 'system',
    details: { signer_count: signers.length },
  });

  const allEvents = db
    .prepare('SELECT * FROM document_events WHERE document_id = ? ORDER BY created_at ASC, id ASC')
    .all(docId);

  const pdfBuffer = await renderPdfBuffer({ document: doc, signers, events: allEvents });
  fs.mkdirSync(DOCUMENTS_DIR, { recursive: true });
  const pdfName = `${doc.doc_key}-${crypto.randomBytes(8).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(DOCUMENTS_DIR, pdfName), pdfBuffer, { mode: 0o600 });
  const pdfHash = sha256Hex(pdfBuffer);

  db.prepare(
    `UPDATE documents
     SET final_pdf_storage_name = ?, final_pdf_sha256 = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(pdfName, pdfHash, docId);

  await syncDocumentPdfToTask(docId, { actor, pdfBuffer });

  // Auto-promote linked task from backlog -> todo (Pool) and mark approval_state = 'approved'
  if (doc.source_task_key) {
    const linkedTask = db
      .prepare('SELECT id, status, approval_state FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL')
      .get(String(doc.source_task_key).trim());
    if (linkedTask) {
      const promoteToTodo = linkedTask.status === 'backlog';
      const nextStatus = promoteToTodo ? 'todo' : linkedTask.status;
      const nextApproval = 'approved';
      if (promoteToTodo || linkedTask.approval_state !== nextApproval) {
        db.prepare(
          `UPDATE tasks
           SET status = ?, approval_state = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextStatus, nextApproval, linkedTask.id);
        db.prepare(
          `INSERT INTO task_events (task_id, actor, action, detail_json)
           VALUES (?, ?, ?, ?)`
        ).run(
          linkedTask.id,
          actor || 'system',
          promoteToTodo ? 'contract_signed_promoted' : 'contract_completed',
          JSON.stringify({
            doc_key: doc.doc_key,
            title: doc.title,
            ...(promoteToTodo ? { status: ['backlog', 'todo'] } : {}),
            approval_state: [linkedTask.approval_state || 'none', nextApproval],
          })
        );
      }
    }
  }

  const updatedDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (mailer && cfg) {
    const recipients = Array.from(new Set(signers.map((s) => s.email).filter(Boolean)));
    void emailExecutedPdf({ mailer, cfg, doc: updatedDoc, recipients, pdfBuffer });
  }

  // Optional automatic upfront deposit Stripe invoice upon formal contract completion
  if (updatedDoc && updatedDoc.billing_auto_invoice && Number(updatedDoc.billing_total_cents || 0) > 0) {
    try {
      const { autoCreateContractDepositInvoice } = require('../routes/contract-studio');
      void autoCreateContractDepositInvoice(updatedDoc).catch((err) => {
        console.warn('Auto contract deposit invoice skipped/failed:', err.message);
      });
    } catch (err) {
      console.warn('Auto contract deposit invoice load failed:', err.message);
    }
  }

  return { document: updatedDoc, pdfBuffer };
}

function parseStubValues(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function extractBracketStubs(md) {
  const cleaned = String(md || '').replace(/<!--[\s\S]*?-->/g, '');
  const found = [];
  const seen = new Set();
  // Match uppercase placeholder stubs like [SALAS BUSINESS ADDRESS] but not Markdown links [label](url)
  const re = /\[([A-Z][A-Z0-9 _\/&\-—.,'()$%]{2,120})\](?!\()/g;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const token = `[${m[1]}]`;
    if (!seen.has(token)) {
      seen.add(token);
      found.push(token);
    }
  }
  return found;
}

function applyStubValues(md, stubValues) {
  let out = String(md || '');
  const map = parseStubValues(stubValues);
  for (const [token, val] of Object.entries(map)) {
    const cleanVal = String(val ?? '').trim();
    if (!cleanVal || !token.startsWith('[') || !token.endsWith(']')) continue;
    out = out.split(token).join(cleanVal);
  }
  return out;
}

function getContractSigningBlockers(doc) {
  if (!doc) return { can_sign: false, open_notes: 0, unfilled_stubs: [] };
  const openRow = db
    .prepare("SELECT COUNT(*) AS n FROM document_line_comments WHERE document_id = ? AND parent_id IS NULL AND status = 'open'")
    .get(doc.id);
  const openNotes = Number(openRow?.n || 0);
  const resolvedMd = applyStubValues(doc.content_md || '', doc.stub_values_json);
  const unfilledStubs = extractBracketStubs(resolvedMd);
  return {
    can_sign: openNotes === 0 && unfilledStubs.length === 0,
    open_notes: openNotes,
    unfilled_stubs: unfilledStubs,
  };
}

async function getDocumentPdfBuffer(docId) {
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(docId);
  if (!doc) return null;

  if (doc.status === 'completed' && doc.final_pdf_storage_name) {
    const storedPath = path.join(DOCUMENTS_DIR, path.basename(doc.final_pdf_storage_name));
    if (fs.existsSync(storedPath)) {
      return { doc, buffer: fs.readFileSync(storedPath) };
    }
  }

  const signers = db
    .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
    .all(doc.id);
  const events = db
    .prepare('SELECT * FROM document_events WHERE document_id = ? ORDER BY created_at ASC, id ASC')
    .all(doc.id);
  const resolvedDoc = { ...doc, content_md: applyStubValues(doc.content_md || '', doc.stub_values_json) };
  const buffer = await renderPdfBuffer({ document: resolvedDoc, signers, events });
  return { doc, buffer };
}

function removeDocumentFiles(docId) {
  const doc = db.prepare('SELECT final_pdf_storage_name FROM documents WHERE id = ?').get(docId);
  const signers = db.prepare('SELECT signature_png_name FROM document_signers WHERE document_id = ?').all(docId);
  const names = [doc?.final_pdf_storage_name, ...signers.map((s) => s.signature_png_name)].filter(Boolean);
  for (const name of names) {
    const full = path.join(DOCUMENTS_DIR, path.basename(name));
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch {
      // ignore cleanup errors
    }
  }
}

module.exports = {
  sha256Hex,
  generateSigningToken,
  normalizeSignerKey,
  nextDocKey,
  findDocumentByIdOrKey,
  formatSigner,
  formatEvent,
  recordDocEvent,
  loadDocumentDetail,
  publicBaseUrl,
  clientIp,
  sanitizePdfFilename,
  sendSignerInviteEmail,
  emailExecutedPdf,
  isDocumentExpired,
  recordDocumentRevision,
  listDocumentRevisions,
  notifyAdminsContractEvent,
  parseContractSignersFromMd,
  syncDocumentPdfToTask,
  finalizeDocument,
  parseStubValues,
  extractBracketStubs,
  applyStubValues,
  getContractSigningBlockers,
  getDocumentPdfBuffer,
  removeDocumentFiles,
};

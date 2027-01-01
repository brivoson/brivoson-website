'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db, DOCUMENTS_DIR } = require('../lib/db');
const {
  sha256Hex,
  formatSigner,
  recordDocEvent,
  clientIp,
  sanitizePdfFilename,
  isDocumentExpired,
  recordDocumentRevision,
  notifyAdminsContractEvent,
  syncDocumentPdfToTask,
  finalizeDocument,
  getDocumentPdfBuffer,
  getContractSigningBlockers,
  applyStubValues,
} = require('../lib/documents');

const MAX_SIG_PNG_BYTES = 500 * 1024; // 500 KB
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createRateLimiter({ windowMs = 60_000, max = 40 }) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= max) return false;
    recent.push(now);
    buckets.set(key, recent);
    return true;
  };
}

function findSignerByToken(rawToken) {
  const token = String(rawToken || '').trim();
  if (!token || token.length < 16) return null;
  const hash = sha256Hex(token);
  const signer = db.prepare('SELECT * FROM document_signers WHERE token_hash = ?').get(hash);
  if (!signer) return null;
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(signer.document_id);
  if (!doc) return null;
  return { signer, doc };
}

function createSignPublicRouter({ cfg, mailer }) {
  const router = express.Router();
  const limiter = createRateLimiter({ windowMs: 60_000, max: 45 });

  router.use((req, res, next) => {
    if (!limiter(clientIp(req))) {
      return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    }
    next();
  });

  // GET /api/sign/:token
  router.get('/:token', (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Signing link is invalid or has expired.' });
    const { signer, doc } = found;
    if (doc.status === 'voided') {
      return res.status(410).json({ error: 'This document has been voided by the sender.' });
    }
    if (doc.status === 'draft') {
      return res.status(404).json({ error: 'This document has not been sent for signature yet.' });
    }
    if (doc.status === 'pending' && isDocumentExpired(doc)) {
      return res.status(410).json({ error: 'This signing link has expired. Please ask the sender for a new link.' });
    }

    if (!signer.viewed_at) {
      db.prepare(
        `UPDATE document_signers
         SET viewed_at = datetime('now'),
             status = CASE WHEN status = 'pending' THEN 'viewed' ELSE status END
         WHERE id = ?`
      ).run(signer.id);
      recordDocEvent(doc.id, {
        signerId: signer.id,
        eventType: 'viewed',
        actor: signer.name,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
      });
    }

    const freshSigner = db.prepare('SELECT * FROM document_signers WHERE id = ?').get(signer.id);
    const allSigners = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);

    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      document: {
        doc_key: doc.doc_key,
        title: doc.title,
        status: doc.status,
        content_md: doc.content_md,
        content_sha256: doc.content_sha256,
        source_task_key: doc.source_task_key || '',
        allow_signer_edits: doc.allow_signer_edits === undefined ? true : Boolean(doc.allow_signer_edits),
        any_signed: allSigners.some((s) => s.status === 'signed'),
        expires_at: doc.expires_at || '',
        sent_at: doc.sent_at,
        completed_at: doc.completed_at,
      },
      signer: {
        ...formatSigner(freshSigner, { includeEmail: true }),
        has_signature_image: Boolean(freshSigner.status === 'signed' && freshSigner.signature_png_name),
      },
      signers: allSigners.map((s) => ({
        ...formatSigner(s, { includeEmail: false }),
        has_signature_image: Boolean(s.status === 'signed' && s.signature_png_name),
      })),
    });
  });

  // POST /api/sign/:token/submit
  router.post('/:token/submit', async (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Signing link is invalid or has expired.' });
    const { signer, doc } = found;

    if (doc.status === 'voided') return res.status(410).json({ error: 'This document has been voided.' });
    if (doc.status !== 'pending') return res.status(409).json({ error: `Document is already ${doc.status}.` });
    if (isDocumentExpired(doc)) return res.status(410).json({ error: 'This signing link has expired.' });
    if (signer.status === 'signed') return res.status(409).json({ error: 'You have already signed this document.' });
    if (signer.status === 'declined') return res.status(409).json({ error: 'You previously declined this document.' });

    const body = req.body || {};
    if (body.consent_accepted !== true) {
      return res.status(400).json({ error: 'You must accept the electronic signature disclosure to sign.' });
    }

    const blockers = getContractSigningBlockers(doc);
    if (!blockers.can_sign) {
      const reasons = [];
      if (blockers.open_notes > 0) reasons.push(`${blockers.open_notes} unresolved review note(s)`);
      if (blockers.unfilled_stubs.length > 0) {
        reasons.push(`unfilled bracketed field(s): ${blockers.unfilled_stubs.join(', ')}`);
      }
      return res.status(409).json({
        error: `This contract cannot be signed yet — please resolve ${reasons.join(' and ')} first.`,
        signing_blockers: blockers,
      });
    }

    const signedName = String(body.signed_name || signer.name).trim();
    if (!signedName) return res.status(400).json({ error: 'Signed name is required.' });

    const sigType = body.signature_type === 'type' ? 'type' : 'draw';
    const dataUrl = String(body.signature_data_url || '').trim();
    const match = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
    if (!match) {
      return res.status(400).json({ error: 'A valid PNG signature image is required.' });
    }

    const pngBuf = Buffer.from(match[1], 'base64');
    if (pngBuf.length < 32 || pngBuf.length > MAX_SIG_PNG_BYTES) {
      return res.status(400).json({ error: 'Signature image is empty or exceeds the 500 KB limit.' });
    }
    if (!pngBuf.subarray(0, 8).equals(PNG_MAGIC)) {
      return res.status(400).json({ error: 'Invalid PNG signature image.' });
    }

    fs.mkdirSync(DOCUMENTS_DIR, { recursive: true });
    const pngName = `sig-${doc.id}-${signer.id}-${crypto.randomBytes(8).toString('hex')}.png`;
    fs.writeFileSync(path.join(DOCUMENTS_DIR, pngName), pngBuf, { mode: 0o600 });
    const sigHash = sha256Hex(pngBuf);

    const ip = clientIp(req);
    const ua = req.get('user-agent') || '';

    const cleanFieldValues = {};
    if (body.field_values && typeof body.field_values === 'object' && !Array.isArray(body.field_values)) {
      const entries = Object.entries(body.field_values).slice(0, 50);
      for (const [k, v] of entries) {
        const cleanK = String(k || '').trim().slice(0, 120);
        if (!cleanK) continue;
        cleanFieldValues[cleanK] = String(v ?? '').trim().slice(0, 500);
      }
    }

    db.prepare(
      `UPDATE document_signers
       SET status = 'signed',
           signature_type = ?,
           signature_png_name = ?,
           signature_sha256 = ?,
           signed_name = ?,
           signed_at = datetime('now'),
           signed_ip = ?,
           signed_ua = ?,
           consent_accepted = 1,
           field_values_json = ?
       WHERE id = ?`
    ).run(sigType, pngName, sigHash, signedName, ip, ua.slice(0, 300), JSON.stringify(cleanFieldValues), signer.id);

    recordDocEvent(doc.id, {
      signerId: signer.id,
      eventType: 'signed',
      actor: signedName,
      ip,
      userAgent: ua,
      details: { signature_type: sigType, signature_sha256: sigHash, field_values: cleanFieldValues },
    });

    const remaining = db
      .prepare("SELECT COUNT(*) AS n FROM document_signers WHERE document_id = ? AND status != 'signed'")
      .get(doc.id).n;

    let finalDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
    if (remaining === 0) {
      const finalized = await finalizeDocument(doc.id, { mailer, cfg, actor: signedName });
      finalDoc = finalized.document;
    } else {
      await syncDocumentPdfToTask(doc.id, { actor: signedName });
      finalDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
    }

    const freshSigner = db.prepare('SELECT * FROM document_signers WHERE id = ?').get(signer.id);
    const allSigners = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);

    const signedCount = allSigners.filter((s) => s.status === 'signed').length;
    void notifyAdminsContractEvent({
      cfg,
      mailer,
      doc: finalDoc,
      title:
        finalDoc.status === 'completed'
          ? `Contract Completed: ${finalDoc.title}`
          : `Contract Signed (${signedCount}/${allSigners.length}): ${finalDoc.title}`,
      description:
        finalDoc.status === 'completed'
          ? `**${signedName}** signed **${finalDoc.title}** (${finalDoc.doc_key}). All parties have signed and the finalized PDF is ready.`
          : `**${signedName}** signed **${finalDoc.title}** (${finalDoc.doc_key}). Waiting on remaining signer(s).`,
      color: finalDoc.status === 'completed' ? 0x10b981 : 0x2563eb,
      fields: [
        { name: 'Document', value: finalDoc.doc_key, inline: true },
        { name: 'Signer', value: `${signedName} (${signer.email})`, inline: true },
        finalDoc.source_task_key ? { name: 'Task', value: finalDoc.source_task_key, inline: true } : null,
      ],
    });

    res.json({
      ok: true,
      completed: finalDoc.status === 'completed',
      document: {
        doc_key: finalDoc.doc_key,
        title: finalDoc.title,
        status: finalDoc.status,
        source_task_key: finalDoc.source_task_key || '',
        task_attachment_id: finalDoc.task_attachment_id || null,
        completed_at: finalDoc.completed_at,
      },
      signer: {
        ...formatSigner(freshSigner, { includeEmail: true }),
        has_signature_image: Boolean(freshSigner.status === 'signed' && freshSigner.signature_png_name),
      },
      signers: allSigners.map((s) => ({
        ...formatSigner(s, { includeEmail: false }),
        has_signature_image: Boolean(s.status === 'signed' && s.signature_png_name),
      })),
    });
  });

  // POST /api/sign/:token/decline
  router.post('/:token/decline', (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Signing link is invalid or has expired.' });
    const { signer, doc } = found;

    if (doc.status !== 'pending') return res.status(409).json({ error: `Document is ${doc.status}.` });
    if (signer.status === 'signed') return res.status(409).json({ error: 'You have already signed this document.' });

    const reason = String(req.body?.reason || '').trim().slice(0, 2000);
    db.transaction(() => {
      db.prepare("UPDATE document_signers SET status = 'declined', decline_reason = ? WHERE id = ?").run(reason, signer.id);
      db.prepare("UPDATE documents SET status = 'voided', voided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(
        doc.id
      );
      db.prepare("UPDATE document_signers SET token_hash = '' WHERE document_id = ?").run(doc.id);
    })();

    recordDocEvent(doc.id, {
      signerId: signer.id,
      eventType: 'declined',
      actor: signer.name,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { reason, voided: true },
    });

    if (doc.source_task_key) {
      const task = db
        .prepare('SELECT id FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL')
        .get(doc.source_task_key);
      if (task) {
        const noteBody = reason
          ? `**${signer.name}** rejected and voided **${doc.doc_key}** (${doc.title}):\n\n${reason}`
          : `**${signer.name}** rejected and voided **${doc.doc_key}** (${doc.title}).`;
        db.prepare(
          `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
           VALUES (?, ?, ?, 'comment', 1)`
        ).run(task.id, signer.name, noteBody);
        db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
      }
    }

    void notifyAdminsContractEvent({
      cfg,
      mailer,
      doc,
      title: `Contract Rejected & Voided: ${doc.title}`,
      description: `**${signer.name}** rejected **${doc.title}** (${doc.doc_key}). The contract has been voided.`,
      color: 0xdc2626,
      fields: [
        { name: 'Signer', value: `${signer.name} (${signer.email})`, inline: true },
        reason ? { name: 'Comment', value: reason.slice(0, 1000), inline: false } : null,
        doc.source_task_key ? { name: 'Task', value: doc.source_task_key, inline: true } : null,
      ],
    });

    res.json({ ok: true, status: 'voided', signer_status: 'declined' });
  });

  // POST /api/sign/:token/request-changes — signer suggests changes or proposes a revised draft before signing
  router.post('/:token/request-changes', (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Signing link is invalid or has expired.' });
    const { signer, doc } = found;

    if (doc.status !== 'pending') return res.status(409).json({ error: `Document is ${doc.status}.` });
    if (isDocumentExpired(doc)) return res.status(410).json({ error: 'This signing link has expired.' });
    if (signer.status === 'signed') return res.status(409).json({ error: 'You have already signed this document.' });

    const message = String(req.body?.message || '').trim().slice(0, 2000);
    const proposedMd = req.body?.proposed_content_md !== undefined ? String(req.body.proposed_content_md) : null;
    if (!message && !proposedMd) {
      return res.status(400).json({ error: 'Please describe the requested changes or provide updated text.' });
    }

    const anySigned =
      db.prepare("SELECT COUNT(*) AS n FROM document_signers WHERE document_id = ? AND status = 'signed'").get(doc.id).n > 0;
    const canProposeEdit = Boolean(doc.allow_signer_edits) && !anySigned && proposedMd !== null && proposedMd !== doc.content_md;

    let newVersion = null;
    if (canProposeEdit) {
      db.transaction(() => {
        db.prepare(
          `UPDATE documents
           SET status = 'draft', content_md = ?, content_sha256 = '', updated_at = datetime('now')
           WHERE id = ?`
        ).run(proposedMd, doc.id);
        db.prepare("UPDATE document_signers SET token_hash = '' WHERE document_id = ?").run(doc.id);
        const rev = recordDocumentRevision(doc.id, {
          title: doc.title,
          contentMd: proposedMd,
          editedBy: signer.name,
          summary: message || `Proposed edits by ${signer.name}`,
        });
        newVersion = rev.version_number;
      })();
    }

    recordDocEvent(doc.id, {
      signerId: signer.id,
      eventType: 'changes_requested',
      actor: signer.name,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { message, proposed_revision: newVersion },
    });

    if (doc.source_task_key) {
      const task = db
        .prepare('SELECT id FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL')
        .get(doc.source_task_key);
      if (task) {
        const noteText = newVersion
          ? `**${signer.name}** proposed changes on **${doc.doc_key}** (saved as **v${newVersion}** draft for review):\n\n${message || '_(See revision diff in contract)_'}`
          : `**${signer.name}** requested changes on **${doc.doc_key}**:\n\n${message}`;
        db.prepare(
          `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
           VALUES (?, ?, ?, 'comment', 1)`
        ).run(task.id, signer.name, noteText);
        db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
      }
    }

    void notifyAdminsContractEvent({
      cfg,
      mailer,
      doc,
      title: `Changes Requested: ${doc.title}`,
      description: newVersion
        ? `**${signer.name}** proposed a new revision (**v${newVersion}**) for **${doc.title}** (${doc.doc_key}). The contract has been returned to draft for review.`
        : `**${signer.name}** requested changes on **${doc.title}** (${doc.doc_key}).`,
      color: 0xd97706,
      fields: [
        { name: 'Signer', value: `${signer.name} (${signer.email})`, inline: true },
        message ? { name: 'Comment', value: message.slice(0, 1000), inline: false } : null,
        doc.source_task_key ? { name: 'Task', value: doc.source_task_key, inline: true } : null,
      ],
    });

    res.json({
      ok: true,
      returned_to_draft: Boolean(newVersion),
      version_number: newVersion,
    });
  });

  // GET /api/sign/:token/signature/:signerKey — serve rendered signature PNG for any signed signer on this document
  router.get('/:token/signature/:signerKey', (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).end();
    const { doc } = found;
    if (doc.status === 'draft' || doc.status === 'voided') return res.status(404).end();

    const targetKey = String(req.params.signerKey || '').trim().toLowerCase();
    const target = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? AND LOWER(signer_key) = ?')
      .get(doc.id, targetKey);
    if (!target || target.status !== 'signed' || !target.signature_png_name) {
      return res.status(404).end();
    }

    const fullPath = path.join(DOCUMENTS_DIR, path.basename(target.signature_png_name));
    if (!fs.existsSync(fullPath)) return res.status(404).end();

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.sendFile(fullPath);
  });

  // GET /api/sign/:token/pdf
  router.get('/:token/pdf', async (req, res) => {
    const found = findSignerByToken(req.params.token);
    if (!found) return res.status(404).json({ error: 'Signing link is invalid or has expired.' });
    const { signer, doc } = found;
    if (doc.status === 'voided' || doc.status === 'draft') {
      return res.status(404).json({ error: 'PDF not available.' });
    }
    try {
      const result = await getDocumentPdfBuffer(doc.id);
      const filename = sanitizePdfFilename(doc.title, doc.doc_key);
      const forceDownload = req.query.download === '1' || req.query.download === 'true';

      recordDocEvent(doc.id, {
        signerId: signer.id,
        eventType: 'pdf_downloaded',
        actor: signer.name,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
        details: { via: 'signer_link', download: forceDownload },
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `${forceDownload ? 'attachment' : 'inline'}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.send(result.buffer);
    } catch (err) {
      console.error('[brivoson] signer PDF generation failed:', err);
      res.status(500).json({ error: 'Failed to generate PDF.' });
    }
  });

  return router;
}

module.exports = createSignPublicRouter;

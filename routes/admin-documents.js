'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db, WIKI_FILES_DIR, DOCUMENTS_DIR } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { logAudit } = require('../lib/tokens');
const {
  sha256Hex,
  generateSigningToken,
  normalizeSignerKey,
  nextDocKey,
  findDocumentByIdOrKey,
  formatSigner,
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
  parseContractSignersFromMd,
  applyStubValues,
  getDocumentPdfBuffer,
  removeDocumentFiles,
} = require('../lib/documents');
const { renderPdfBuffer } = require('../lib/documentPdf');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeContractTitle(title) {
  return String(title || '')
    .replace(/\s*\(copy\)\s*$/i, '')
    .trim()
    .toLowerCase();
}

function findDuplicatePendingContract(doc) {
  const targetTitle = normalizeContractTitle(doc.title);
  if (!targetTitle) return null;
  const taskKey = String(doc.source_task_key || '').trim();
  const candidates = taskKey
    ? db
        .prepare("SELECT id, doc_key, title FROM documents WHERE id != ? AND status = 'pending' AND LOWER(source_task_key) = LOWER(?)")
        .all(doc.id, taskKey)
    : db.prepare("SELECT id, doc_key, title FROM documents WHERE id != ? AND status = 'pending'").all(doc.id);
  return candidates.find((c) => normalizeContractTitle(c.title) === targetTitle) || null;
}

function sanitizeSignersInput(rawSigners) {
  if (!Array.isArray(rawSigners)) return [];
  const usedKeys = new Set();
  const out = [];
  rawSigners.forEach((raw, idx) => {
    const name = String(raw?.name || '').trim();
    const email = String(raw?.email || '').trim().toLowerCase();
    const roleLabel = String(raw?.role_label || '').trim();
    if (!name && !email) return;
    let key = normalizeSignerKey(raw?.signer_key || name.split(/\s+/)[0], idx + 1);
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${normalizeSignerKey(raw?.signer_key || name.split(/\s+/)[0], idx + 1)}-${suffix++}`;
    }
    usedKeys.add(key);
    out.push({
      signer_key: key,
      name,
      email,
      role_label: roleLabel,
      sign_order: idx + 1,
    });
  });
  return out;
}

function createAdminDocumentsRouter({ cfg, mailer }) {
  const router = express.Router();

  router.use(requireAuth);
  router.use((req, res, next) => {
    const isRead =
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      (req.method === 'POST' && req.path === '/preview-pdf');
    const perm = isRead ? 'documents:read' : 'documents:write';
    return requirePermission(perm)(req, res, next);
  });

  // POST /api/portal/admin/documents/preview-pdf — render live PDF preview from unsaved draft content
  router.post('/preview-pdf', async (req, res) => {
    const body = req.body || {};
    const title = String(body.title || '').trim() || 'Untitled Draft';
    const contentMd = String(body.content_md || '');
    const docKey = String(body.doc_key || 'DRAFT-PREVIEW').trim() || 'DRAFT-PREVIEW';
    let signers = sanitizeSignersInput(body.signers);
    if (signers.length === 0 && contentMd) {
      signers = parseContractSignersFromMd(contentMd);
    }

    try {
      const pdfBuf = await renderPdfBuffer({
        document: {
          doc_key: docKey,
          title,
          status: 'draft',
          content_md: contentMd,
          content_sha256: '',
          created_by: req.user.username,
          created_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        },
        signers: signers.map((s) => ({ ...s, status: 'pending' })),
        events: [],
      });
      const filename = sanitizePdfFilename(title, docKey);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
      );
      res.send(pdfBuf);
    } catch (err) {
      console.error('[brivoson] Live PDF preview failed:', err);
      res.status(500).json({ error: 'Failed to generate PDF preview.' });
    }
  });

  // GET /api/portal/admin/documents/wiki-sources — list markdown/text wiki files available to import
  router.get('/wiki-sources', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT f.id, f.label, f.mime_type, f.size_bytes, f.created_at,
                p.space_slug, p.slug AS page_slug, p.title AS page_title
         FROM wiki_page_files f
         JOIN wiki_pages p ON p.id = f.page_id
         WHERE f.kind = 'upload'
           AND (LOWER(f.label) LIKE '%.md' OR LOWER(f.label) LIKE '%.txt' OR f.mime_type LIKE 'text/%')
         ORDER BY f.created_at DESC, f.id DESC
         LIMIT 100`
      )
      .all();
    res.json(rows);
  });

  // GET /api/portal/admin/documents
  router.get('/', (req, res) => {
    const where = [];
    const params = [];
    if (req.query.status && ['draft', 'pending', 'completed', 'voided'].includes(String(req.query.status))) {
      where.push('d.status = ?');
      params.push(String(req.query.status));
    }
    if (req.query.templates === '1' || req.query.templates === 'true') {
      where.push('d.is_template = 1');
    } else if (req.query.templates === '0' || req.query.templates === 'false') {
      where.push('d.is_template = 0');
    }
    if (req.query.q) {
      const q = `%${String(req.query.q).trim()}%`;
      where.push('(d.doc_key LIKE ? OR d.title LIKE ? OR d.source_task_key LIKE ?)');
      params.push(q, q, q);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT d.id, d.doc_key, d.title, d.status, d.is_template, d.allow_signer_edits, d.expires_at, d.last_reminded_at,
                d.source_wiki_file_id, d.source_task_key,
                d.created_by, d.sent_at, d.completed_at, d.voided_at, d.created_at, d.updated_at,
                (SELECT COUNT(*) FROM document_signers s WHERE s.document_id = d.id) AS signer_count,
                (SELECT COUNT(*) FROM document_signers s WHERE s.document_id = d.id AND s.status = 'signed') AS signed_count,
                (SELECT COUNT(*) FROM document_revisions r WHERE r.document_id = d.id) AS revision_count
         FROM documents d
         ${whereSql}
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT 200`
      )
      .all(...params)
      .map((r) => ({
        ...r,
        is_template: Boolean(r.is_template),
        allow_signer_edits: Boolean(r.allow_signer_edits),
        expired: isDocumentExpired(r),
      }));
    res.json(rows);
  });

  // POST /api/portal/admin/documents
  router.post('/', (req, res) => {
    const body = req.body || {};
    let title = String(body.title || '').trim();
    let contentMd = String(body.content_md || '');
    let sourceWikiFileId = null;

    if (body.source_wiki_file_id) {
      const fileId = Number(body.source_wiki_file_id);
      const wf = db.prepare("SELECT * FROM wiki_page_files WHERE id = ? AND kind = 'upload'").get(fileId);
      if (!wf || !wf.storage_name) {
        return res.status(404).json({ error: 'Wiki source file not found.' });
      }
      const fullPath = path.join(WIKI_FILES_DIR, path.basename(wf.storage_name));
      if (!fs.existsSync(fullPath)) {
        return res.status(404).json({ error: 'Wiki source file missing on disk.' });
      }
      contentMd = fs.readFileSync(fullPath, 'utf8');
      sourceWikiFileId = wf.id;
      if (!title) {
        title = wf.label.replace(/\.(md|txt)$/i, '').trim() || 'Imported Document';
      }
    }

    if (!title) return res.status(400).json({ error: 'Document title is required.' });

    let signers = sanitizeSignersInput(body.signers);
    if (signers.length === 0 && contentMd) {
      signers = parseContractSignersFromMd(contentMd);
    }
    for (const s of signers) {
      if (!s.name) return res.status(400).json({ error: 'Each signer must have a name.' });
      if (s.email && !EMAIL_RE.test(s.email)) {
        return res.status(400).json({ error: `Invalid signer email: ${s.email}` });
      }
    }

    const docKey = nextDocKey();
    const isTemplate = body.is_template ? 1 : 0;
    const allowSignerEdits = body.allow_signer_edits === false ? 0 : 1;
    const expiresAt = String(body.expires_at || '').trim() || null;

    const info = db
      .prepare(
        `INSERT INTO documents (doc_key, title, status, content_md, source_wiki_file_id, source_task_key, is_template, allow_signer_edits, expires_at, created_by)
         VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        docKey,
        title,
        contentMd,
        sourceWikiFileId,
        String(body.source_task_key || '').trim(),
        isTemplate,
        allowSignerEdits,
        expiresAt,
        req.user.username
      );

    const docId = info.lastInsertRowid;
    const insSigner = db.prepare(
      `INSERT INTO document_signers (document_id, signer_key, name, email, role_label, sign_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of signers) {
      insSigner.run(docId, s.signer_key, s.name, s.email, s.role_label, s.sign_order);
    }

    recordDocumentRevision(docId, {
      title,
      contentMd,
      editedBy: req.user.username,
      summary: sourceWikiFileId ? 'Imported from Wiki' : isTemplate ? 'Initial template' : 'Initial draft',
    });

    recordDocEvent(docId, {
      eventType: 'created',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { source_wiki_file_id: sourceWikiFileId, is_template: Boolean(isTemplate) },
    });

    res.status(201).json(loadDocumentDetail(docId));
  });

  // GET /api/portal/admin/documents/:id
  router.get('/:id', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    res.json(loadDocumentDetail(doc.id));
  });

  // PATCH /api/portal/admin/documents/:id (draft for content/signers; metadata flags also updatable)
  router.patch('/:id', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const body = req.body || {};
    const touchesContent =
      body.title !== undefined ||
      body.content_md !== undefined ||
      body.signers !== undefined ||
      body.source_task_key !== undefined;

    if (doc.status !== 'draft' && touchesContent) {
      return res.status(409).json({ error: 'Only draft documents can be edited. Duplicate this document to create a new editable draft.' });
    }

    const nextTitle = body.title !== undefined ? String(body.title).trim() : doc.title;
    if (!nextTitle) return res.status(400).json({ error: 'Title cannot be empty.' });
    const nextContent = body.content_md !== undefined ? String(body.content_md) : doc.content_md;
    const nextTaskKey = body.source_task_key !== undefined ? String(body.source_task_key || '').trim() : doc.source_task_key;
    const nextIsTemplate = body.is_template !== undefined ? (body.is_template ? 1 : 0) : doc.is_template || 0;
    const nextAllowEdits =
      body.allow_signer_edits !== undefined ? (body.allow_signer_edits ? 1 : 0) : doc.allow_signer_edits ?? 1;
    const nextExpiresAt =
      body.expires_at !== undefined ? String(body.expires_at || '').trim() || null : doc.expires_at || null;

    let nextSigners = null;
    if (body.signers !== undefined) {
      nextSigners = sanitizeSignersInput(body.signers);
      for (const s of nextSigners) {
        if (!s.name) return res.status(400).json({ error: 'Each signer must have a name.' });
        if (s.email && !EMAIL_RE.test(s.email)) {
          return res.status(400).json({ error: `Invalid signer email: ${s.email}` });
        }
      }
    }

    const contentChanged = nextTitle !== doc.title || nextContent !== doc.content_md;

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE documents
         SET title = ?, content_md = ?, source_task_key = ?, is_template = ?, allow_signer_edits = ?, expires_at = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextTitle, nextContent, nextTaskKey, nextIsTemplate, nextAllowEdits, nextExpiresAt, doc.id);

      if (nextSigners !== null) {
        db.prepare('DELETE FROM document_signers WHERE document_id = ?').run(doc.id);
        const insSigner = db.prepare(
          `INSERT INTO document_signers (document_id, signer_key, name, email, role_label, sign_order)
           VALUES (?, ?, ?, ?, ?, ?)`
        );
        for (const s of nextSigners) {
          insSigner.run(doc.id, s.signer_key, s.name, s.email, s.role_label, s.sign_order);
        }
      }

      if (contentChanged) {
        recordDocumentRevision(doc.id, {
          title: nextTitle,
          contentMd: nextContent,
          editedBy: req.user.username,
          summary: String(body.revision_summary || '').trim() || 'Draft updated',
        });
      }
    });
    tx();

    recordDocEvent(doc.id, {
      eventType: 'edited',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
    });

    res.json(loadDocumentDetail(doc.id));
  });

  // GET /api/portal/admin/documents/:id/revisions — full revision history with content for diffing
  router.get('/:id/revisions', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    res.json(listDocumentRevisions(doc.id, { includeContent: true }));
  });

  // POST /api/portal/admin/documents/:id/revisions/:revId/restore — restore revision into draft
  router.post('/:id/revisions/:revId/restore', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'draft') {
      return res.status(409).json({ error: 'Only draft documents can restore revisions.' });
    }
    const rev = db
      .prepare('SELECT * FROM document_revisions WHERE id = ? AND document_id = ?')
      .get(Number(req.params.revId), doc.id);
    if (!rev) return res.status(404).json({ error: 'Revision not found.' });

    db.transaction(() => {
      db.prepare("UPDATE documents SET title = ?, content_md = ?, updated_at = datetime('now') WHERE id = ?").run(
        rev.title,
        rev.content_md,
        doc.id
      );
      recordDocumentRevision(doc.id, {
        title: rev.title,
        contentMd: rev.content_md,
        editedBy: req.user.username,
        summary: `Restored from v${rev.version_number}`,
      });
    })();

    recordDocEvent(doc.id, {
      eventType: 'revision_restored',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { restored_version: rev.version_number },
    });

    res.json(loadDocumentDetail(doc.id));
  });

  // POST /api/portal/admin/documents/:id/use-template — create a new draft from a template/doc
  router.post('/:id/use-template', (req, res) => {
    const src = findDocumentByIdOrKey(req.params.id);
    if (!src) return res.status(404).json({ error: 'Template document not found.' });
    const srcSigners = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(src.id);

    const body = req.body || {};
    const title = String(body.title || '').trim() || src.title;
    const taskKey = String(body.source_task_key || '').trim();
    const docKey = nextDocKey();

    const info = db
      .prepare(
        `INSERT INTO documents (doc_key, title, status, content_md, source_wiki_file_id, source_task_key, is_template, allow_signer_edits, created_by)
         VALUES (?, ?, 'draft', ?, ?, ?, 0, ?, ?)`
      )
      .run(docKey, title, src.content_md, src.source_wiki_file_id || null, taskKey, src.allow_signer_edits ?? 1, req.user.username);
    const newId = info.lastInsertRowid;

    const insSigner = db.prepare(
      `INSERT INTO document_signers (document_id, signer_key, name, email, role_label, sign_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of srcSigners) {
      insSigner.run(newId, s.signer_key, s.name, s.email, s.role_label, s.sign_order);
    }

    recordDocumentRevision(newId, {
      title,
      contentMd: src.content_md,
      editedBy: req.user.username,
      summary: `Created from template ${src.doc_key}`,
    });
    recordDocEvent(newId, {
      eventType: 'created',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { from_template: src.doc_key },
    });

    res.status(201).json(loadDocumentDetail(newId));
  });

  // POST /api/portal/admin/documents/:id/remind — remind all unsigned signers
  router.post('/:id/remind', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'pending') return res.status(409).json({ error: 'Reminders can only be sent for pending documents.' });
    if (isDocumentExpired(doc)) return res.status(410).json({ error: 'This document has expired. Extend its expiration date first.' });

    const unsigned = db
      .prepare("SELECT * FROM document_signers WHERE document_id = ? AND status NOT IN ('signed', 'declined') ORDER BY sign_order ASC, id ASC")
      .all(doc.id);
    if (!unsigned.length) return res.status(409).json({ error: 'No pending signers to remind.' });

    const base = publicBaseUrl(req);
    const links = [];
    let emailed = 0;

    for (const s of unsigned) {
      const rawToken = generateSigningToken();
      db.prepare("UPDATE document_signers SET token_hash = ?, emailed_at = datetime('now') WHERE id = ?").run(
        sha256Hex(rawToken),
        s.id
      );
      const url = `${base}/sign/${rawToken}`;
      links.push({ signer_id: s.id, signer_key: s.signer_key, name: s.name, email: s.email, url });
      const ok = await sendSignerInviteEmail({ mailer, cfg, doc, signer: s, signingUrl: url });
      if (ok) emailed++;
    }

    db.prepare("UPDATE documents SET last_reminded_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(doc.id);
    recordDocEvent(doc.id, {
      eventType: 'reminder_sent',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { signer_count: unsigned.length, emailed },
    });

    res.json({ ok: true, reminded: unsigned.length, emailed, signing_links: links, smtp_configured: Boolean(mailer) });
  });

  // POST /api/portal/admin/documents/:id/signers/:signerId/magic-link — generate direct customer link without emailing
  router.post('/:id/signers/:signerId/magic-link', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'pending') return res.status(409).json({ error: 'Magic links are available for pending documents.' });
    const signer = db
      .prepare('SELECT * FROM document_signers WHERE id = ? AND document_id = ?')
      .get(Number(req.params.signerId), doc.id);
    if (!signer) return res.status(404).json({ error: 'Signer not found.' });
    if (signer.status === 'signed') return res.status(409).json({ error: 'This signer has already signed.' });

    const rawToken = generateSigningToken();
    db.prepare('UPDATE document_signers SET token_hash = ? WHERE id = ?').run(sha256Hex(rawToken), signer.id);
    const signingUrl = `${publicBaseUrl(req)}/sign/${rawToken}`;

    recordDocEvent(doc.id, {
      signerId: signer.id,
      eventType: 'magic_link_created',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
    });

    res.json({ signing_url: signingUrl, signing_path: `/sign/${rawToken}`, signer: formatSigner(signer, { includeEmail: true }) });
  });

  // DELETE /api/portal/admin/documents/:id (draft or voided only)
  router.delete('/:id', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (!['draft', 'voided'].includes(doc.status)) {
      return res.status(409).json({ error: 'Cannot delete a pending or completed document. Void pending documents first.' });
    }
    removeDocumentFiles(doc.id);
    db.prepare('DELETE FROM documents WHERE id = ?').run(doc.id);
    logAudit(req, { action: 'document.delete', targetType: 'document', targetId: doc.doc_key });
    res.status(204).end();
  });

  // POST /api/portal/admin/documents/:id/send — lock document, generate tokens, email signers
  router.post('/:id/send', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'draft') {
      return res.status(409).json({ error: `Document is already ${doc.status}.` });
    }
    if (!String(doc.content_md || '').trim()) {
      return res.status(400).json({ error: 'Document content cannot be empty before sending.' });
    }
    const dupPending = findDuplicatePendingContract(doc);
    if (dupPending) {
      return res.status(409).json({
        error: `An active pending copy of this contract (${dupPending.doc_key}) is already awaiting signatures. Void ${dupPending.doc_key} first so signers are not asked to sign twice.`,
      });
    }

    const signers = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);
    if (signers.length === 0) {
      return res.status(400).json({ error: 'Add at least one signer before sending.' });
    }
    for (const s of signers) {
      if (!s.name || !EMAIL_RE.test(s.email || '')) {
        return res.status(400).json({ error: `Signer "${s.name || s.signer_key}" requires a valid email address.` });
      }
    }

    const contentHash = sha256Hex(applyStubValues(doc.content_md || '', doc.stub_values_json));
    const base = publicBaseUrl(req);
    const signingLinks = [];

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE documents
         SET status = 'pending', content_sha256 = ?, sent_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(contentHash, doc.id);

      const updSigner = db.prepare(
        `UPDATE document_signers
         SET token_hash = ?, status = 'pending', emailed_at = datetime('now')
         WHERE id = ?`
      );
      for (const s of signers) {
        const rawToken = generateSigningToken();
        updSigner.run(sha256Hex(rawToken), s.id);
        signingLinks.push({
          signer_id: s.id,
          signer_key: s.signer_key,
          name: s.name,
          email: s.email,
          url: `${base}/sign/${rawToken}`,
        });
      }
    });
    tx();

    const updatedDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
    let emailed = 0;
    for (const link of signingLinks) {
      const ok = await sendSignerInviteEmail({
        mailer,
        cfg,
        doc: updatedDoc,
        signer: link,
        signingUrl: link.url,
      });
      if (ok) emailed++;
    }

    recordDocEvent(doc.id, {
      eventType: 'sent',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { signer_count: signers.length, emailed, content_sha256: contentHash },
    });
    logAudit(req, { action: 'document.send', targetType: 'document', targetId: doc.doc_key });

    res.json({
      document: loadDocumentDetail(doc.id),
      signing_links: signingLinks,
      emailed,
      smtp_configured: Boolean(mailer),
    });
  });

  // POST /api/portal/admin/documents/:id/start-signing — lock if draft and return a direct signing URL for the active user/signer
  router.post('/:id/start-signing', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status === 'voided') return res.status(409).json({ error: 'This document has been voided.' });
    if (doc.status === 'completed') return res.status(409).json({ error: 'This document is already completed.' });

    const signers = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);
    if (signers.length === 0) {
      return res.status(400).json({ error: 'Add at least one signer before signing.' });
    }

    const base = publicBaseUrl(req);
    const body = req.body || {};
    const generatedTokens = new Map();

    // If still draft, lock the document and generate signing tokens for all signers.
    if (doc.status === 'draft') {
      if (!String(doc.content_md || '').trim()) {
        return res.status(400).json({ error: 'Document content cannot be empty before signing.' });
      }
      const dupPending = findDuplicatePendingContract(doc);
      if (dupPending) {
        return res.status(409).json({
          error: `An active pending copy of this contract (${dupPending.doc_key}) is already awaiting signatures. Void ${dupPending.doc_key} first so signers are not asked to sign twice.`,
        });
      }
      for (const s of signers) {
        if (!s.name || !EMAIL_RE.test(s.email || '')) {
          return res.status(400).json({ error: `Signer "${s.name || s.signer_key}" requires a valid email address.` });
        }
      }

      const contentHash = sha256Hex(applyStubValues(doc.content_md || '', doc.stub_values_json));
      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE documents
           SET status = 'pending', content_sha256 = ?, sent_at = datetime('now'), updated_at = datetime('now')
           WHERE id = ?`
        ).run(contentHash, doc.id);

        const updSigner = db.prepare(
          `UPDATE document_signers
           SET token_hash = ?, status = 'pending', emailed_at = datetime('now')
           WHERE id = ?`
        );
        for (const s of signers) {
          const rawToken = generateSigningToken();
          updSigner.run(sha256Hex(rawToken), s.id);
          generatedTokens.set(s.id, rawToken);
        }
      });
      tx();

      recordDocEvent(doc.id, {
        eventType: 'sent',
        actor: req.user.username,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
        details: { signer_count: signers.length, content_sha256: contentHash, via: 'start_signing' },
      });
      logAudit(req, { action: 'document.send', targetType: 'document', targetId: doc.doc_key });
    }

    const freshSigners = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);

    let targetSigner = null;
    if (body.signer_id) {
      targetSigner = freshSigners.find((s) => s.id === Number(body.signer_id)) || null;
    } else if (body.signer_key) {
      const k = String(body.signer_key).trim().toLowerCase();
      targetSigner = freshSigners.find((s) => String(s.signer_key).toLowerCase() === k) || null;
    } else {
      const uEmail = String(req.user.email || '').trim().toLowerCase();
      const uName = String(req.user.username || '').trim().toLowerCase();
      targetSigner =
        freshSigners.find((s) => uEmail && String(s.email || '').toLowerCase() === uEmail) ||
        freshSigners.find((s) => uName && String(s.signer_key || '').toLowerCase() === uName) ||
        null;
    }

    if (!targetSigner) {
      const unsigned = freshSigners.filter((s) => s.status !== 'signed');
      if (unsigned.length === 0) {
        return res.status(409).json({ error: 'All signers have already signed this document.' });
      }
      if (unsigned.length === 1) {
        targetSigner = unsigned[0];
      } else {
        return res.json({
          needs_selection: true,
          document: loadDocumentDetail(doc.id),
          signers: unsigned.map((s) => formatSigner(s, { includeEmail: true })),
        });
      }
    }

    if (targetSigner.status === 'signed') {
      return res.status(409).json({ error: `${targetSigner.name} has already signed this document.` });
    }

    let rawToken = generatedTokens.get(targetSigner.id);
    if (!rawToken) {
      rawToken = generateSigningToken();
      db.prepare('UPDATE document_signers SET token_hash = ? WHERE id = ?').run(sha256Hex(rawToken), targetSigner.id);
    }

    // Email other signers if we just locked the draft and SMTP is configured.
    if (generatedTokens.size > 0 && mailer) {
      const updatedDoc = db.prepare('SELECT * FROM documents WHERE id = ?').get(doc.id);
      for (const s of freshSigners) {
        if (s.id === targetSigner.id) continue;
        const tok = generatedTokens.get(s.id);
        if (tok) {
          void sendSignerInviteEmail({ mailer, cfg, doc: updatedDoc, signer: s, signingUrl: `${base}/sign/${tok}` });
        }
      }
    }

    res.json({
      signing_url: `${base}/sign/${rawToken}`,
      signing_path: `/sign/${rawToken}`,
      document: loadDocumentDetail(doc.id),
      signer: formatSigner(targetSigner, { includeEmail: true }),
    });
  });

  // GET /api/portal/admin/documents/:id/verify — cryptographic integrity check
  router.get('/:id/verify', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    const locked = doc.status !== 'draft';
    const currentContentSha = sha256Hex(applyStubValues(doc.content_md || '', doc.stub_values_json));
    const contentMatch = locked ? Boolean(doc.content_sha256) && doc.content_sha256 === currentContentSha : null;
    let pdfMatch = null;
    if (doc.final_pdf_storage_name && doc.final_pdf_sha256) {
      const storedPath = path.join(DOCUMENTS_DIR, path.basename(doc.final_pdf_storage_name));
      if (fs.existsSync(storedPath)) {
        pdfMatch = sha256Hex(fs.readFileSync(storedPath)) === doc.final_pdf_sha256;
      } else {
        pdfMatch = false;
      }
    }
    res.json({
      doc_key: doc.doc_key,
      status: doc.status,
      locked,
      content_sha256: doc.content_sha256 || '',
      content_verified: contentMatch,
      final_pdf_sha256: doc.final_pdf_sha256 || '',
      pdf_verified: pdfMatch,
      verified: locked && contentMatch === true && (pdfMatch === null || pdfMatch === true),
    });
  });

  // POST /api/portal/admin/documents/:id/signers/:signerId/resend
  router.post('/:id/signers/:signerId/resend', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'pending') {
      return res.status(409).json({ error: 'Can only resend links for pending documents.' });
    }
    const signer = db
      .prepare('SELECT * FROM document_signers WHERE id = ? AND document_id = ?')
      .get(Number(req.params.signerId), doc.id);
    if (!signer) return res.status(404).json({ error: 'Signer not found.' });
    if (signer.status === 'signed') {
      return res.status(409).json({ error: 'This signer has already signed.' });
    }

    const rawToken = generateSigningToken();
    db.prepare("UPDATE document_signers SET token_hash = ?, emailed_at = datetime('now') WHERE id = ?").run(
      sha256Hex(rawToken),
      signer.id
    );
    const signingUrl = `${publicBaseUrl(req)}/sign/${rawToken}`;
    const emailed = await sendSignerInviteEmail({ mailer, cfg, doc, signer, signingUrl });

    recordDocEvent(doc.id, {
      signerId: signer.id,
      eventType: 'link_resent',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { email: signer.email, emailed },
    });

    res.json({ signing_url: signingUrl, emailed, smtp_configured: Boolean(mailer) });
  });

  // POST /api/portal/admin/documents/:id/void
  router.post('/:id/void', (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    if (doc.status !== 'pending') {
      return res.status(409).json({ error: 'Only pending documents can be voided.' });
    }
    const reason = String(req.body?.reason || '').trim();
    db.transaction(() => {
      db.prepare("UPDATE documents SET status = 'voided', voided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(
        doc.id
      );
      db.prepare("UPDATE document_signers SET token_hash = '' WHERE document_id = ?").run(doc.id);
    })();

    recordDocEvent(doc.id, {
      eventType: 'voided',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { reason },
    });
    logAudit(req, { action: 'document.void', targetType: 'document', targetId: doc.doc_key });

    res.json(loadDocumentDetail(doc.id));
  });

  // POST /api/portal/admin/documents/:id/duplicate
  router.post('/:id/duplicate', (req, res) => {
    const src = findDocumentByIdOrKey(req.params.id);
    if (!src) return res.status(404).json({ error: 'Document not found.' });
    const srcSigners = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(src.id);

    const docKey = nextDocKey();
    const info = db
      .prepare(
        `INSERT INTO documents (doc_key, title, status, content_md, source_wiki_file_id, source_task_key, created_by)
         VALUES (?, ?, 'draft', ?, ?, ?, ?)`
      )
      .run(
        docKey,
        `${src.title} (Copy)`,
        src.content_md,
        src.source_wiki_file_id || null,
        src.source_task_key || '',
        req.user.username
      );
    const newId = info.lastInsertRowid;
    const insSigner = db.prepare(
      `INSERT INTO document_signers (document_id, signer_key, name, email, role_label, sign_order)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const s of srcSigners) {
      insSigner.run(newId, s.signer_key, s.name, s.email, s.role_label, s.sign_order);
    }

    recordDocEvent(newId, {
      eventType: 'created',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { duplicated_from: src.doc_key },
    });

    res.status(201).json(loadDocumentDetail(newId));
  });

  // GET /api/portal/admin/documents/:id/pdf
  router.get('/:id/pdf', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    try {
      const result = await getDocumentPdfBuffer(doc.id);
      if (!result) return res.status(404).json({ error: 'Document not found.' });
      const filename = sanitizePdfFilename(doc.title, doc.doc_key);
      const forceDownload = req.query.download === '1' || req.query.download === 'true';

      recordDocEvent(doc.id, {
        eventType: 'pdf_downloaded',
        actor: req.user.username,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
        details: { download: forceDownload },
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
      console.error('[brivoson] PDF generation failed:', err);
      res.status(500).json({ error: 'Failed to generate PDF.' });
    }
  });

  // POST /api/portal/admin/documents/:id/email-pdf
  router.post('/:id/email-pdf', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const signers = db.prepare('SELECT email FROM document_signers WHERE document_id = ?').all(doc.id);
    const extra = Array.isArray(req.body?.extra_emails)
      ? req.body.extra_emails
      : String(req.body?.extra_emails || '')
          .split(/[,\s]+/)
          .filter(Boolean);
    const recipients = Array.from(
      new Set([...signers.map((s) => s.email), ...extra].map((e) => String(e || '').trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))
    );
    if (!recipients.length) {
      return res.status(400).json({ error: 'No valid recipient email addresses found.' });
    }

    const result = await getDocumentPdfBuffer(doc.id);
    const mailRes = await emailExecutedPdf({ mailer, cfg, doc, recipients, pdfBuffer: result.buffer });
    if (mailRes.error) {
      return res.status(503).json({ error: mailRes.error });
    }

    recordDocEvent(doc.id, {
      eventType: 'pdf_emailed',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { recipients, sent: mailRes.sent },
    });

    res.json({ ok: true, sent: mailRes.sent, recipients });
  });

  // POST /api/portal/admin/documents/:id/save-to-wiki
  router.post('/:id/save-to-wiki', async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });

    const spaceSlug = String(req.body?.space_slug || 'brivoson').trim();
    const pageSlug = String(req.body?.page_slug || 'brivoson-llc').trim();
    const page = db.prepare('SELECT id, title FROM wiki_pages WHERE space_slug = ? AND slug = ?').get(spaceSlug, pageSlug);
    if (!page) {
      return res.status(404).json({ error: `Wiki page "${spaceSlug}/${pageSlug}" not found.` });
    }

    const result = await getDocumentPdfBuffer(doc.id);
    fs.mkdirSync(WIKI_FILES_DIR, { recursive: true });
    const storageName = `${crypto.randomBytes(16).toString('hex')}.pdf`;
    fs.writeFileSync(path.join(WIKI_FILES_DIR, storageName), result.buffer);

    const label = String(req.body?.label || '').trim() || sanitizePdfFilename(`${doc.title} (Signed)`, doc.doc_key);
    const info = db
      .prepare(
        `INSERT INTO wiki_page_files (page_id, kind, label, url, storage_name, mime_type, size_bytes, uploaded_by)
         VALUES (?, 'upload', ?, '', ?, 'application/pdf', ?, ?)`
      )
      .run(page.id, label, storageName, result.buffer.length, req.user.username);

    recordDocEvent(doc.id, {
      eventType: 'saved_to_wiki',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { space_slug: spaceSlug, page_slug: pageSlug, wiki_file_id: info.lastInsertRowid, label },
    });

    res.status(201).json({
      id: info.lastInsertRowid,
      label,
      href: `/api/portal/admin/wiki/files/${info.lastInsertRowid}`,
      space_slug: spaceSlug,
      page_slug: pageSlug,
    });
  });

  return router;
}

module.exports = createAdminDocumentsRouter;

'use strict';

const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requireAdmin, canAccessProject } = require('../lib/auth');
const {
  sha256Hex,
  generateSigningToken,
  findDocumentByIdOrKey,
  recordDocEvent,
  clientIp,
  publicBaseUrl,
  recordDocumentRevision,
  listDocumentRevisions,
  getDocumentPdfBuffer,
  sanitizePdfFilename,
  parseStubValues,
  extractBracketStubs,
  applyStubValues,
  getContractSigningBlockers,
} = require('../lib/documents');
const {
  isStripeConfigured,
  getStripeClient,
  ensureStripeCustomerForProject,
  formatInvoiceSummary,
} = require('../lib/stripeClient');

function resolveProjectForDocument(doc) {
  const taskKey = String(doc?.source_task_key || '').trim();
  if (!taskKey) return null;
  const task = db
    .prepare('SELECT id, task_key, project_slug, client_visible FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL')
    .get(taskKey);
  if (!task) return null;
  const project = db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(task.project_slug);
  return project ? { project, task } : null;
}

function checkContractAccess(user, doc) {
  if (!user || !doc) return { allowed: false };
  const resolved = resolveProjectForDocument(doc);
  if (user.role === 'admin') {
    return { allowed: true, isAdmin: true, project: resolved?.project || null, task: resolved?.task || null };
  }
  if (!resolved || !resolved.task.client_visible) return { allowed: false };
  if (doc.status === 'voided' || !doc.client_visible) return { allowed: false };
  const accessible = canAccessProject(user, resolved.project.slug);
  if (!accessible) return { allowed: false };
  return { allowed: true, isAdmin: false, project: resolved.project, task: resolved.task };
}

async function createAndAttachStripeInvoice({ doc, project, amountCents, description, billingKind = 'deposit', daysUntilDue = 15, actor = 'system', email = '' }) {
  if (!isStripeConfigured()) {
    const err = new Error('Stripe is not configured on this server.');
    err.status = 503;
    throw err;
  }
  if (!project) {
    const err = new Error('This contract is not linked to a client project yet (set Linked Task Key first).');
    err.status = 400;
    throw err;
  }
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    const err = new Error('Invoice amount must be greater than $0.00.');
    err.status = 400;
    throw err;
  }

  const stripe = getStripeClient();
  const customerId = await ensureStripeCustomerForProject({ db, project, email });

  const draft = await stripe.invoices.create({
    customer: customerId,
    collection_method: 'send_invoice',
    days_until_due: Math.max(1, Math.min(90, Number(daysUntilDue) || 15)),
    description,
    auto_advance: true,
    metadata: {
      brivoson_project_slug: project.slug,
      brivoson_doc_key: doc.doc_key,
      billing_kind: billingKind,
      created_by: actor,
    },
  });

  await stripe.invoiceItems.create({
    customer: customerId,
    invoice: draft.id,
    amount: Math.round(amountCents),
    currency: 'usd',
    description,
  });

  const finalized = await stripe.invoices.finalizeInvoice(draft.id);
  if (finalized.customer_email) {
    await stripe.invoices.sendInvoice(finalized.id).catch((e) => {
      console.warn('Contract invoice email warning (still finalized):', e.message);
    });
  }

  const summary = formatInvoiceSummary(finalized);
  const info = db
    .prepare(
      `INSERT INTO document_invoices
        (document_id, project_slug, stripe_invoice_id, invoice_number, description, amount_cents, billing_kind, status, hosted_invoice_url, invoice_pdf, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      doc.id,
      project.slug,
      summary.id,
      summary.number,
      summary.description,
      summary.total || Math.round(amountCents),
      billingKind,
      summary.status,
      summary.hosted_invoice_url,
      summary.invoice_pdf,
      actor
    );

  return db.prepare('SELECT * FROM document_invoices WHERE id = ?').get(info.lastInsertRowid);
}

async function autoCreateContractDepositInvoice(doc) {
  if (!doc || !doc.billing_auto_invoice) return null;
  if (!isStripeConfigured()) return null;
  const totalCents = Number(doc.billing_total_cents || 0);
  const pct = Math.max(1, Math.min(100, Number(doc.billing_deposit_pct || 50)));
  const depositCents = Math.round((totalCents * pct) / 100);
  if (depositCents <= 0) return null;

  // Avoid duplicate auto-invoice if one already exists for this contract.
  const existing = db
    .prepare("SELECT id FROM document_invoices WHERE document_id = ? AND billing_kind = 'deposit' LIMIT 1")
    .get(doc.id);
  if (existing) return null;

  const resolved = resolveProjectForDocument(doc);
  if (!resolved?.project) return null;

  const clientSigner = db
    .prepare("SELECT email FROM document_signers WHERE document_id = ? AND LOWER(signer_key) != 'brivoson' ORDER BY sign_order ASC LIMIT 1")
    .get(doc.id);

  return createAndAttachStripeInvoice({
    doc,
    project: resolved.project,
    amountCents: depositCents,
    description: `${doc.title} — ${pct}% Upfront Deposit (${doc.doc_key})`,
    billingKind: 'deposit',
    daysUntilDue: 15,
    actor: 'auto-contract-approval',
    email: clientSigner?.email || '',
  });
}

function createContractStudioRouter() {
  const router = express.Router();

  // GET /api/contracts/:key — full contract detail for Contract Studio (admins & authorized clients)
  router.get('/:key', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });

    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });

    const signers = db
      .prepare('SELECT id, signer_key, name, email, role_label, sign_order, status, signed_at, signed_name, signed_ip, signature_type, signature_png_name, signature_sha256, field_values_json FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id)
      .map((s) => {
        let fieldValues = {};
        try {
          if (s.field_values_json) fieldValues = JSON.parse(s.field_values_json);
        } catch {}
        return { ...s, field_values: fieldValues };
      });
    const events = db
      .prepare('SELECT id, event_type, actor, ip, created_at FROM document_events WHERE document_id = ? ORDER BY id ASC')
      .all(doc.id);
    const comments = db
      .prepare('SELECT * FROM document_line_comments WHERE document_id = ? ORDER BY id ASC')
      .all(doc.id);
    const invoices = db
      .prepare('SELECT * FROM document_invoices WHERE document_id = ? ORDER BY id DESC')
      .all(doc.id);
    const revisions = access.isAdmin ? listDocumentRevisions(doc.id) : [];

    const stubValues = parseStubValues(doc.stub_values_json);
    const stubs = extractBracketStubs(doc.content_md || '');
    const signingBlockers = getContractSigningBlockers(doc);

    res.json({
      document: {
        id: doc.id,
        doc_key: doc.doc_key,
        title: doc.title,
        status: doc.status,
        content_md: doc.content_md || '',
        source_task_key: doc.source_task_key || '',
        client_visible: Boolean(doc.client_visible),
        billing_total_cents: Number(doc.billing_total_cents || 0),
        billing_deposit_pct: Number(doc.billing_deposit_pct ?? 50),
        billing_monthly_cents: Number(doc.billing_monthly_cents || 0),
        billing_auto_invoice: Boolean(doc.billing_auto_invoice),
        stub_values: stubValues,
        stubs,
        content_sha256: doc.content_sha256 || '',
        final_pdf_sha256: doc.final_pdf_sha256 || '',
        sent_at: doc.sent_at || null,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        completed_at: doc.completed_at,
      },
      signing_blockers: signingBlockers,
      signers,
      events,
      comments,
      invoices,
      revisions,
      project: access.project ? { slug: access.project.slug, name: access.project.name, stripe_customer_id: access.project.stripe_customer_id } : null,
      is_admin: access.isAdmin,
      stripe_configured: isStripeConfigured(),
    });
  });

  // PATCH /api/contracts/:key/stubs — BOTH customers & admins can fill bracketed placeholders.
  // If the contract is pending signature, requires confirm_reset=true and resets the contract to draft
  // (clearing any existing signatures/tokens) so all parties re-sign the exact same text.
  router.patch('/:key/stubs', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });

    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });
    if (doc.status === 'completed' || doc.status === 'voided') {
      return res.status(409).json({ error: 'Completed or voided contracts cannot be modified.' });
    }

    const incoming = req.body?.stub_values;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      return res.status(400).json({ error: 'stub_values object is required.' });
    }

    const allowedStubs = new Set(extractBracketStubs(doc.content_md || ''));
    const prev = parseStubValues(doc.stub_values_json);
    const merged = { ...prev };
    let changed = false;
    for (const [k, v] of Object.entries(incoming)) {
      if (!allowedStubs.has(k)) continue;
      const cleanVal = String(v ?? '').trim().slice(0, 400);
      if (merged[k] !== cleanVal) changed = true;
      merged[k] = cleanVal;
    }

    const isPending = doc.status === 'pending';
    if (isPending && changed && !req.body?.confirm_reset) {
      return res.status(409).json({
        error: 'This contract is pending signature. Saving changes to required details will void existing signatures and reset the contract to a Draft so all parties can re-sign.',
        requires_reset_confirm: true,
      });
    }

    const nextJson = JSON.stringify(merged);
    let wasReset = false;

    db.transaction(() => {
      if (isPending && changed) {
        wasReset = true;
        db.prepare(
          `UPDATE documents
           SET stub_values_json = ?, status = 'draft', sent_at = NULL, voided_at = NULL,
               content_sha256 = '', updated_at = datetime('now')
           WHERE id = ?`
        ).run(nextJson, doc.id);
        db.prepare(
          `UPDATE document_signers
           SET status = 'pending', token_hash = '', signed_at = NULL, signed_name = '',
               signature_type = '', signature_png_name = '', signature_sha256 = '',
               signed_ip = '', signed_ua = '', consent_accepted = 0, viewed_at = NULL,
               decline_reason = '', field_values_json = '{}'
           WHERE document_id = ?`
        ).run(doc.id);
      } else {
        db.prepare("UPDATE documents SET stub_values_json = ?, updated_at = datetime('now') WHERE id = ?").run(nextJson, doc.id);
      }
    })();

    if (wasReset) {
      const actor = req.user.display_name || req.user.username || 'User';
      recordDocEvent(doc.id, {
        eventType: 'details_changed_reset_to_draft',
        actor,
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
        details: { previous_status: 'pending' },
      });
      if (access.task) {
        db.prepare(
          `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
           VALUES (?, ?, ?, 'comment', 1)`
        ).run(
          access.task.id,
          actor,
          `**${actor}** updated required details on **${doc.doc_key}** while pending signature. Previous signatures were voided and the contract was reopened as a Draft so all parties can re-sign the updated version.`
        );
      }
    }

    const updatedDoc = { ...doc, stub_values_json: nextJson, status: wasReset ? 'draft' : doc.status };
    res.json({
      ok: true,
      reset_to_draft: wasReset,
      stub_values: merged,
      signing_blockers: getContractSigningBlockers(updatedDoc),
    });
  });

  // PATCH /api/contracts/:key — admin save markdown, visibility, or billing terms
  router.patch('/:key', requireAuth, requireAdmin, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });

    const body = req.body || {};
    const nextTitle = body.title !== undefined ? String(body.title).trim() || doc.title : doc.title;
    const nextMd = body.content_md !== undefined ? String(body.content_md) : doc.content_md;
    const nextTaskKey = body.source_task_key !== undefined ? String(body.source_task_key || '').trim() : doc.source_task_key;
    const nextVisible = body.client_visible !== undefined ? (body.client_visible ? 1 : 0) : doc.client_visible;
    const nextTotal = body.billing_total_cents !== undefined ? Math.max(0, Math.round(Number(body.billing_total_cents) || 0)) : doc.billing_total_cents;
    const nextPct = body.billing_deposit_pct !== undefined ? Math.max(0, Math.min(100, Math.round(Number(body.billing_deposit_pct) || 50))) : doc.billing_deposit_pct;
    const nextMonthly = body.billing_monthly_cents !== undefined ? Math.max(0, Math.round(Number(body.billing_monthly_cents) || 0)) : doc.billing_monthly_cents;
    const nextAuto = body.billing_auto_invoice !== undefined ? (body.billing_auto_invoice ? 1 : 0) : doc.billing_auto_invoice;

    if (body.content_md !== undefined && doc.status !== 'draft') {
      return res.status(409).json({ error: 'Only draft contracts can have their Markdown text edited.' });
    }

    db.prepare(
      `UPDATE documents
       SET title = ?, content_md = ?, source_task_key = ?, client_visible = ?,
           billing_total_cents = ?, billing_deposit_pct = ?, billing_monthly_cents = ?, billing_auto_invoice = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextTitle, nextMd, nextTaskKey, nextVisible, nextTotal, nextPct, nextMonthly, nextAuto, doc.id);

    if (Array.isArray(body.signers) && doc.status === 'draft') {
      db.prepare('DELETE FROM document_signers WHERE document_id = ?').run(doc.id);
      const ins = db.prepare(
        `INSERT INTO document_signers (document_id, signer_key, name, email, role_label, sign_order, status)
         VALUES (?, ?, ?, ?, ?, ?, 'pending')`
      );
      body.signers.forEach((s, idx) => {
        const name = String(s?.name || '').trim();
        const email = String(s?.email || '').trim().toLowerCase();
        const roleLabel = String(s?.role_label || '').trim();
        const key = String(s?.signer_key || `signer-${idx + 1}`).trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || `signer-${idx + 1}`;
        if (name || email) ins.run(doc.id, key, name || email, email, roleLabel, idx + 1);
      });
    }

    if (body.content_md !== undefined && nextMd !== doc.content_md) {
      recordDocumentRevision(doc.id, {
        title: nextTitle,
        content_md: nextMd,
        saved_by: req.user.username,
        note: 'Edited in Full-Screen Contract Studio',
      });
    }

    res.json({
      ok: true,
      doc_key: doc.doc_key,
      client_visible: Boolean(nextVisible),
      billing_total_cents: nextTotal,
      billing_deposit_pct: nextPct,
      billing_monthly_cents: nextMonthly,
      billing_auto_invoice: Boolean(nextAuto),
    });
  });

  // POST /api/contracts/:key/comments — line-specific disagreement / review note
  router.post('/:key/comments', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });

    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });

    const parentId = req.body?.parent_id ? Number(req.body.parent_id) : null;
    let sectionIndex = Math.max(0, Number(req.body?.section_index) || 0);
    let lineExcerpt = String(req.body?.line_excerpt || '').trim().slice(0, 220);
    const commentBody = String(req.body?.body || '').trim();
    if (!commentBody) return res.status(400).json({ error: 'Comment text is required.' });

    if (parentId) {
      const parent = db.prepare('SELECT id, section_index, line_excerpt FROM document_line_comments WHERE id = ? AND document_id = ?').get(parentId, doc.id);
      if (!parent) return res.status(404).json({ error: 'Parent note not found.' });
      sectionIndex = parent.section_index;
      lineExcerpt = parent.line_excerpt;
    }

    const authorName = req.user.display_name || req.user.username || 'Client';
    const authorRole = access.isAdmin ? 'admin' : 'client';

    const info = db
      .prepare(
        `INSERT INTO document_line_comments (document_id, parent_id, section_index, line_excerpt, author_name, author_role, body, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open')`
      )
      .run(doc.id, parentId, sectionIndex, lineExcerpt, authorName, authorRole, commentBody);

    // Mirror client disagreement note onto the linked task so admins see it in Activity immediately
    if (access.task) {
      db.prepare(
        `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
         VALUES (?, ?, ?, 'comment', 1)`
      ).run(
        access.task.id,
        authorName,
        `Contract line note on ${doc.doc_key}${lineExcerpt ? ` ("${lineExcerpt.slice(0, 90)}…")` : ''}: ${commentBody}`
      );
    }

    const created = db.prepare('SELECT * FROM document_line_comments WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json(created);
  });

  // PATCH /api/contracts/:key/comments/:commentId — customers & admins can resolve/reopen line notes
  router.patch('/:key/comments/:commentId', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });
    const commentId = Number(req.params.commentId);
    const nextStatus = req.body?.status === 'resolved' ? 'resolved' : 'open';
    db.prepare('UPDATE document_line_comments SET status = ? WHERE id = ? AND document_id = ?').run(nextStatus, commentId, doc.id);
    res.json({ ok: true, id: commentId, status: nextStatus });
  });

  // DELETE /api/contracts/:key/comments/:commentId — customers & admins can delete comments (and child replies)
  router.delete('/:key/comments/:commentId', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });
    if (doc.status === 'completed') {
      return res.status(409).json({ error: 'Comments on a completed contract cannot be deleted.' });
    }
    const commentId = Number(req.params.commentId);
    db.transaction(() => {
      db.prepare('DELETE FROM document_line_comments WHERE parent_id = ? AND document_id = ?').run(commentId, doc.id);
      db.prepare('DELETE FROM document_line_comments WHERE id = ? AND document_id = ?').run(commentId, doc.id);
    })();
    res.status(204).end();
  });

  // POST /api/contracts/:key/sign-url — customers & admins get a direct /sign/:token link once all checks pass
  router.post('/:key/sign-url', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });
    if (doc.status === 'completed' || doc.status === 'voided') {
      return res.status(409).json({ error: `This contract is already ${doc.status}.` });
    }

    const blockers = getContractSigningBlockers(doc);
    if (!blockers.can_sign) {
      const reasons = [];
      if (blockers.open_notes_count > 0) {
        reasons.push(`${blockers.open_notes_count} unresolved review note${blockers.open_notes_count === 1 ? '' : 's'}`);
      }
      if (blockers.unfilled_stubs.length > 0) {
        reasons.push(`${blockers.unfilled_stubs.length} unfilled detail${blockers.unfilled_stubs.length === 1 ? '' : 's'}`);
      }
      return res.status(409).json({ error: `Resolve all checks before signing: ${reasons.join(' and ')}.` });
    }

    const signers = db
      .prepare('SELECT * FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);
    if (!signers.length) {
      return res.status(400).json({ error: 'No signers are configured on this contract yet.' });
    }

    // If still in draft, lock it to pending and mint tokens for all signers
    const generated = new Map();
    if (doc.status === 'draft') {
      const contentSha = sha256Hex(applyStubValues(doc.content_md || '', doc.stub_values_json));
      db.transaction(() => {
        db.prepare(
          "UPDATE documents SET status = 'pending', content_sha256 = ?, sent_at = datetime('now'), updated_at = datetime('now') WHERE id = ?"
        ).run(contentSha, doc.id);
        for (const s of signers) {
          const tok = generateSigningToken();
          generated.set(s.id, tok);
          db.prepare("UPDATE document_signers SET token_hash = ?, status = 'pending' WHERE id = ?").run(sha256Hex(tok), s.id);
        }
      })();
      recordDocEvent(doc.id, {
        eventType: 'sent',
        actor: req.user.username || 'client',
        ip: clientIp(req),
        userAgent: req.get('user-agent') || '',
        details: { initiated_from: 'contract_studio' },
      });
    }

    const uEmail = String(req.user.email || '').trim().toLowerCase();
    const uName = String(req.user.username || '').trim().toLowerCase();
    const preferClient = !access.isAdmin || Boolean(req.body?.as_customer);

    let targetSigner = null;
    if (preferClient) {
      targetSigner =
        signers.find((s) => uEmail && String(s.email || '').toLowerCase() === uEmail && s.status !== 'signed') ||
        signers.find((s) => String(s.signer_key || '').toLowerCase() !== 'brivoson' && s.status !== 'signed') ||
        signers.find((s) => s.status !== 'signed') ||
        null;
    } else {
      targetSigner =
        signers.find((s) => uEmail && String(s.email || '').toLowerCase() === uEmail && s.status !== 'signed') ||
        signers.find((s) => uName && String(s.signer_key || '').toLowerCase() === uName && s.status !== 'signed') ||
        signers.find((s) => String(s.signer_key || '').toLowerCase() === 'brivoson' && s.status !== 'signed') ||
        signers.find((s) => s.status !== 'signed') ||
        null;
    }

    if (!targetSigner) {
      return res.status(409).json({ error: 'All signers have already signed this contract.' });
    }

    let rawToken = generated.get(targetSigner.id);
    if (!rawToken) {
      rawToken = generateSigningToken();
      db.prepare('UPDATE document_signers SET token_hash = ? WHERE id = ?').run(sha256Hex(rawToken), targetSigner.id);
    }

    const base = publicBaseUrl(req);
    res.json({
      ok: true,
      signing_path: `/sign/${rawToken}`,
      signing_url: `${base}/sign/${rawToken}`,
      signer_name: targetSigner.name,
    });
  });

  // POST /api/contracts/:key/void — customer (reject/decline pending) or admin (void pending)
  router.post('/:key/void', requireAuth, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });
    if (doc.status === 'completed') {
      return res.status(409).json({ error: 'Completed contracts cannot be voided.' });
    }
    if (doc.status === 'voided') {
      return res.status(409).json({ error: 'This contract is already voided.' });
    }
    if (!access.isAdmin && doc.status !== 'pending') {
      return res.status(409).json({ error: 'Draft contracts can be edited with review notes; only pending contracts can be rejected.' });
    }

    const reason = String(req.body?.reason || '').trim().slice(0, 500);
    const actor = req.user.display_name || req.user.username || 'User';

    db.transaction(() => {
      db.prepare("UPDATE documents SET status = 'voided', voided_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(doc.id);
      db.prepare("UPDATE document_signers SET token_hash = '' WHERE document_id = ?").run(doc.id);
      if (!access.isAdmin) {
        db.prepare("UPDATE document_signers SET status = 'declined', decline_reason = ? WHERE document_id = ? AND LOWER(signer_key) != 'brivoson'").run(
          reason,
          doc.id
        );
      }
    })();

    recordDocEvent(doc.id, {
      eventType: access.isAdmin ? 'voided' : 'declined',
      actor,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { reason, voided: true },
    });

    if (access.task) {
      db.prepare(
        `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
         VALUES (?, ?, ?, 'comment', 1)`
      ).run(
        access.task.id,
        actor,
        `**${actor}** ${access.isAdmin ? 'voided' : 'rejected and voided'} **${doc.doc_key}** (${doc.title})${reason ? `:\n\n${reason}` : '.'}`
      );
    }

    res.json({ ok: true, status: 'voided' });
  });

  // POST /api/contracts/:key/reopen — admin unlocks a pending or voided contract back to draft for editing
  router.post('/:key/reopen', requireAuth, requireAdmin, (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    if (doc.status === 'completed') {
      return res.status(409).json({ error: 'Completed contracts cannot be reopened. Duplicate it as a new draft instead.' });
    }
    if (doc.status === 'draft') {
      return res.status(409).json({ error: 'This contract is already an editable draft.' });
    }

    db.transaction(() => {
      db.prepare(
        `UPDATE documents
         SET status = 'draft', sent_at = NULL, voided_at = NULL, content_sha256 = '', updated_at = datetime('now')
         WHERE id = ?`
      ).run(doc.id);
      db.prepare(
        `UPDATE document_signers
         SET status = 'pending', token_hash = '', signed_at = NULL, signed_name = '',
             signature_type = '', signature_png_name = '', signature_sha256 = '',
             signed_ip = '', signed_ua = '', consent_accepted = 0, viewed_at = NULL,
             decline_reason = '', field_values_json = '{}'
         WHERE document_id = ?`
      ).run(doc.id);
    })();

    recordDocEvent(doc.id, {
      eventType: 'reopened_for_editing',
      actor: req.user.username,
      ip: clientIp(req),
      userAgent: req.get('user-agent') || '',
      details: { previous_status: doc.status },
    });

    res.json({ ok: true, status: 'draft' });
  });

  // POST /api/contracts/:key/invoices — 1-click generate & attach Stripe invoice directly from contract
  router.post('/:key/invoices', requireAuth, requireAdmin, async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const resolved = resolveProjectForDocument(doc);
    if (!resolved?.project) {
      return res.status(400).json({ error: 'Link this contract to a client task first (e.g. salas-1) before generating an invoice.' });
    }

    const kind = ['deposit', 'balance', 'full', 'monthly'].includes(req.body?.billing_kind)
      ? req.body.billing_kind
      : 'deposit';
    const rawUsd = Number(req.body?.amount_usd);
    let amountCents = Number.isFinite(rawUsd) && rawUsd > 0 ? Math.round(rawUsd * 100) : 0;
    if (!amountCents && doc.billing_total_cents > 0) {
      const pct = kind === 'deposit' ? Number(doc.billing_deposit_pct || 50) : kind === 'balance' ? 100 - Number(doc.billing_deposit_pct || 50) : 100;
      amountCents = Math.round((Number(doc.billing_total_cents) * pct) / 100);
    }

    const description =
      String(req.body?.description || '').trim() ||
      `${doc.title} — ${kind === 'deposit' ? `${doc.billing_deposit_pct || 50}% Upfront Deposit` : kind === 'balance' ? 'Final Balance' : 'Project Invoice'} (${doc.doc_key})`;

    const clientSigner = db
      .prepare("SELECT email FROM document_signers WHERE document_id = ? AND LOWER(signer_key) != 'brivoson' ORDER BY sign_order ASC LIMIT 1")
      .get(doc.id);

    try {
      const attached = await createAndAttachStripeInvoice({
        doc,
        project: resolved.project,
        amountCents,
        description,
        billingKind: kind,
        daysUntilDue: Number(req.body?.days_until_due) || 15,
        actor: req.user.username,
        email: String(req.body?.email || clientSigner?.email || '').trim(),
      });
      res.status(201).json({ ok: true, invoice: attached });
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message });
    }
  });

  // POST /api/contracts/:key/subscription — 1-click Monthly Subscription checkout link from contract
  router.post('/:key/subscription', requireAuth, requireAdmin, async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });
    const resolved = resolveProjectForDocument(doc);
    if (!resolved?.project) return res.status(400).json({ error: 'Link this contract to a client task first.' });
    if (!isStripeConfigured()) return res.status(503).json({ error: 'Stripe is not configured on this server.' });

    const amountUsd = Number(req.body?.amount_usd) || Number(doc.billing_monthly_cents || 0) / 100;
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      return res.status(400).json({ error: 'Monthly fee must be greater than $0.00.' });
    }
    const planName = String(req.body?.plan_name || '').trim() || 'Monthly AI & Hosting Plan';
    const trialDays = Math.max(0, Math.min(90, Math.round(Number(req.body?.trial_days) || 0)));

    try {
      const stripe = getStripeClient();
      const clientSigner = db
        .prepare("SELECT email FROM document_signers WHERE document_id = ? AND LOWER(signer_key) != 'brivoson' ORDER BY sign_order ASC LIMIT 1")
        .get(doc.id);
      const customerId = await ensureStripeCustomerForProject({
        db,
        project: resolved.project,
        email: String(req.body?.email || clientSigner?.email || '').trim(),
      });
      const returnBase = (process.env.STRIPE_PORTAL_RETURN_URL || 'https://brivoson.com/portal').replace(/\/+$/, '');
      const projectUrl = `${returnBase}/${encodeURIComponent(resolved.project.slug)}`;

      const subData = {
        metadata: {
          brivoson_project_slug: resolved.project.slug,
          brivoson_doc_key: doc.doc_key,
          plan_name: planName,
        },
      };
      if (trialDays > 0) subData.trial_period_days = trialDays;

      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        line_items: [
          {
            price_data: {
              currency: 'usd',
              unit_amount: Math.round(amountUsd * 100),
              recurring: { interval: 'month' },
              product_data: { name: `${resolved.project.name} — ${planName}` },
            },
            quantity: 1,
          },
        ],
        subscription_data: subData,
        metadata: { brivoson_project_slug: resolved.project.slug, brivoson_doc_key: doc.doc_key },
        success_url: `${projectUrl}?billing=subscribed`,
        cancel_url: `${projectUrl}?billing=canceled`,
      });

      res.status(201).json({ ok: true, url: session.url, session_id: session.id, trial_days: trialDays });
    } catch (err) {
      res.status(502).json({ error: `Stripe subscription checkout failed: ${err.message}` });
    }
  });

  // GET /api/contracts/:key/pdf — stream Brivoson-branded PDF inline
  router.get('/:key/pdf', requireAuth, async (req, res) => {
    const doc = findDocumentByIdOrKey(req.params.key);
    if (!doc) return res.status(404).json({ error: 'contract not found' });

    const access = checkContractAccess(req.user, doc);
    if (!access.allowed) return res.status(403).json({ error: 'you do not have access to this contract' });

    try {
      const rendered = await getDocumentPdfBuffer(doc.id);
      if (!rendered || !rendered.buffer) return res.status(404).json({ error: 'contract PDF not found' });
      const filename = sanitizePdfFilename(doc.title, doc.doc_key);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(rendered.buffer);
    } catch (err) {
      console.error('Contract Studio PDF error:', err.message);
      res.status(500).json({ error: 'Unable to render contract PDF.' });
    }
  });

  return router;
}

module.exports = {
  createContractStudioRouter,
  autoCreateContractDepositInvoice,
};

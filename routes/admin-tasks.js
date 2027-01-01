const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { db, TASK_FILES_DIR } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { logAudit } = require('../lib/tokens');

const router = express.Router();

const VALID_TYPES = ['task', 'bug', 'feature', 'work_request'];
const VALID_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const VALID_APPROVAL_STATES = ['none', 'quoted', 'approved', 'declined'];
const VALID_ATTACHMENT_KINDS = ['file', 'report', 'deliverable', 'contract'];
const DATE_RE = /^(\d{4}-\d{2}-\d{2})?$/;

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const ALLOWED_EXT_MIMES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/plain',
  csv: 'text/csv',
  log: 'text/plain',
  json: 'application/json',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
};
const INLINE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf', 'md', 'txt', 'log', 'json', 'csv']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

function parseLabels(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function normalizeLabels(input) {
  if (Array.isArray(input)) {
    return Array.from(new Set(input.map((s) => String(s).trim()).filter(Boolean)));
  }
  if (typeof input === 'string') {
    return Array.from(
      new Set(
        input
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    );
  }
  return [];
}

function parseBool(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

function formatTask(row) {
  if (!row) return null;
  const out = {
    id: row.id,
    task_key: row.task_key,
    project_slug: row.project_slug,
    title: row.title,
    description: row.description,
    type: row.type,
    status: row.status,
    priority: row.priority,
    assignee: row.assignee,
    due_date: row.due_date,
    labels: parseLabels(row.labels_json),
    epic_key: row.epic_key || '',
    estimate_hours: row.estimate_hours ?? null,
    quote_cents: row.quote_cents ?? null,
    approval_state: row.approval_state || 'none',
    source: row.source || 'staff',
    client_visible: Boolean(row.client_visible),
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    closed_at: row.closed_at || null,
  };
  if (row.note_count !== undefined) out.note_count = Number(row.note_count) || 0;
  if (row.attachment_count !== undefined) out.attachment_count = Number(row.attachment_count) || 0;
  if (row.contract_status !== undefined) out.contract_status = row.contract_status || 'none';
  return out;
}

function formatNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    task_id: row.task_id,
    author: row.author,
    body: row.body,
    kind: row.kind,
    client_visible: Boolean(row.client_visible),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function formatAttachment(row) {
  if (!row) return null;
  return {
    id: row.id,
    task_id: row.task_id,
    note_id: row.note_id ?? null,
    kind: row.kind,
    original_name: row.original_name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    sha256: row.sha256,
    client_visible: Boolean(row.client_visible),
    uploaded_by: row.uploaded_by,
    created_at: row.created_at,
    url: `/api/portal/admin/tasks/attachments/${row.id}`,
  };
}

function formatEvent(row) {
  let detail = {};
  try {
    detail = JSON.parse(row.detail_json || '{}');
  } catch {
    detail = {};
  }
  return {
    id: row.id,
    task_id: row.task_id,
    actor: row.actor,
    action: row.action,
    detail,
    created_at: row.created_at,
  };
}

function recordEvent(taskId, actor, action, detail = {}) {
  db.prepare(
    `INSERT INTO task_events (task_id, actor, action, detail_json)
     VALUES (?, ?, ?, ?)`
  ).run(taskId, actor || 'system', action, JSON.stringify(detail || {}));
}

function removeDiskFiles(storedNames) {
  for (const name of storedNames) {
    if (!name) continue;
    const base = path.basename(name);
    const full = path.join(TASK_FILES_DIR, base);
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch (err) {
      console.error('[brivoson] failed to remove task attachment:', full, err.message);
    }
  }
}

function nextTaskKey(projectSlug) {
  const prefix = String(projectSlug || 'brivoson')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '') || 'task';
  const rows = db.prepare('SELECT task_key FROM tasks WHERE task_key LIKE ?').all(`${prefix}-%`);
  let max = 0;
  for (const r of rows) {
    const m = r.task_key.match(new RegExp(`^${prefix}-(\\d+)$`));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}-${max + 1}`;
}

function findTaskByKeyOrId(keyOrId) {
  const raw = String(keyOrId || '').trim();
  if (!raw) return null;
  const byKey = db.prepare('SELECT * FROM tasks WHERE LOWER(task_key) = LOWER(?) AND deleted_at IS NULL').get(raw);
  if (byKey) return byKey;
  if (/^\d+$/.test(raw)) {
    return db.prepare('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL').get(Number(raw)) || null;
  }
  return null;
}

function loadTaskDetail(taskRow) {
  const notes = db
    .prepare('SELECT * FROM task_notes WHERE task_id = ? ORDER BY created_at ASC, id ASC')
    .all(taskRow.id)
    .map(formatNote);
  const attachments = db
    .prepare('SELECT * FROM task_attachments WHERE task_id = ? ORDER BY created_at ASC, id ASC')
    .all(taskRow.id)
    .map(formatAttachment);
  const events = db
    .prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 100')
    .all(taskRow.id)
    .map(formatEvent);
  const docRows = db
    .prepare(
      `SELECT d.id, d.doc_key, d.title, d.status, d.client_visible, d.content_sha256, d.final_pdf_sha256,
              d.task_attachment_id, d.updated_at, d.completed_at,
              (SELECT COUNT(*) FROM document_line_comments c WHERE c.document_id = d.id AND c.parent_id IS NULL AND c.status = 'open') AS open_notes_count
       FROM documents d
       WHERE LOWER(d.source_task_key) = LOWER(?)
       ORDER BY d.updated_at DESC, d.id DESC`
    )
    .all(taskRow.task_key);
  const signerStmt = db.prepare(
    'SELECT id, signer_key, name, email, role_label, status, signed_at FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC'
  );
  const documents = docRows.map((d) => ({
    ...d,
    client_visible: Boolean(d.client_visible),
    open_notes_count: Number(d.open_notes_count || 0),
    signers: signerStmt.all(d.id),
  }));
  return {
    ...formatTask(taskRow),
    notes,
    attachments,
    documents,
    events,
  };
}

router.use(requireAuth);
router.use((req, res, next) => {
  const perm = req.method === 'GET' || req.method === 'HEAD' ? 'tasks:read' : 'tasks:write';
  return requirePermission(perm)(req, res, next);
});

// GET /api/portal/admin/tasks/meta
router.get('/meta', (_req, res) => {
  const portalProjects = db.prepare('SELECT slug, name FROM portal_projects ORDER BY name COLLATE NOCASE').all();
  const baseProjects = [
    { slug: 'brivoson', name: 'Brivoson Platform' },
    { slug: 'story', name: 'Story / Unbounded Tales' },
  ];
  const seen = new Set(baseProjects.map((p) => p.slug));
  const projects = [...baseProjects];
  for (const p of portalProjects) {
    if (!seen.has(p.slug)) {
      projects.push(p);
      seen.add(p.slug);
    }
  }
  const existingTaskProjects = db
    .prepare('SELECT DISTINCT project_slug FROM tasks WHERE deleted_at IS NULL ORDER BY project_slug')
    .all();
  for (const r of existingTaskProjects) {
    if (r.project_slug && !seen.has(r.project_slug)) {
      projects.push({ slug: r.project_slug, name: r.project_slug });
      seen.add(r.project_slug);
    }
  }
  const staff = db
    .prepare("SELECT username, display_name FROM users WHERE status = 'active' AND role = 'admin' ORDER BY username")
    .all()
    .map((u) => ({ username: u.username, name: u.display_name || u.username }));

  res.json({
    projects,
    staff,
    types: VALID_TYPES,
    statuses: VALID_STATUSES,
    priorities: VALID_PRIORITIES,
    approval_states: VALID_APPROVAL_STATES,
    attachment_kinds: VALID_ATTACHMENT_KINDS,
  });
});

// ---------- Notes by ID ----------

// PATCH /api/portal/admin/tasks/notes/:id
router.patch('/notes/:id', (req, res) => {
  const note = db.prepare('SELECT * FROM task_notes WHERE id = ?').get(Number(req.params.id));
  if (!note) return res.status(404).json({ error: 'note not found' });
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(note.task_id);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const { body, kind, client_visible } = req.body || {};
  const nextBody = body !== undefined ? String(body).trim() : note.body;
  if (!nextBody) return res.status(400).json({ error: 'note body cannot be empty' });

  const nextKind = kind !== undefined ? String(kind) : note.kind;
  if (!['comment', 'ai_instruction'].includes(nextKind)) {
    return res.status(400).json({ error: 'invalid note kind' });
  }

  let nextVisible = client_visible !== undefined ? (parseBool(client_visible) ? 1 : 0) : note.client_visible;
  if (nextKind === 'ai_instruction') nextVisible = 0;

  db.prepare(
    `UPDATE task_notes
     SET body = ?, kind = ?, client_visible = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextBody, nextKind, nextVisible, note.id);

  if (nextVisible !== note.client_visible) {
    db.prepare('UPDATE task_attachments SET client_visible = ? WHERE note_id = ?').run(nextVisible, note.id);
  }

  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(note.task_id);
  recordEvent(note.task_id, req.user.username, 'note_edited', { note_id: note.id });

  const updated = db.prepare('SELECT * FROM task_notes WHERE id = ?').get(note.id);
  res.json(formatNote(updated));
});

// DELETE /api/portal/admin/tasks/notes/:id
router.delete('/notes/:id', (req, res) => {
  const note = db.prepare('SELECT * FROM task_notes WHERE id = ?').get(Number(req.params.id));
  if (!note) return res.status(404).json({ error: 'note not found' });
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(note.task_id);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const files = db.prepare('SELECT stored_name FROM task_attachments WHERE note_id = ?').all(note.id);
  db.prepare('DELETE FROM task_notes WHERE id = ?').run(note.id);
  removeDiskFiles(files.map((f) => f.stored_name));

  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(note.task_id);
  recordEvent(note.task_id, req.user.username, 'note_deleted', { note_id: note.id });
  res.status(204).end();
});

// ---------- Attachments by ID ----------

// GET /api/portal/admin/tasks/attachments/:id
router.get('/attachments/:id', (req, res) => {
  const att = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(Number(req.params.id));
  if (!att) return res.status(404).json({ error: 'attachment not found' });
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(att.task_id);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const fullPath = path.resolve(TASK_FILES_DIR, path.basename(att.stored_name));
  if (!fs.existsSync(fullPath)) return res.status(404).json({ error: 'attachment file missing on disk' });

  const ext = path.extname(att.original_name).slice(1).toLowerCase();
  const forceDownload = req.query.download === '1' || req.query.download === 'true';
  const disposition = !forceDownload && INLINE_EXTS.has(ext) ? 'inline' : 'attachment';

  res.set({
    'Content-Type': att.mime_type || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cache-Control': 'private, no-store',
    'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(att.original_name)}`,
  });
  res.sendFile(fullPath);
});

// PATCH /api/portal/admin/tasks/attachments/:id
router.patch('/attachments/:id', (req, res) => {
  const att = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(Number(req.params.id));
  if (!att) return res.status(404).json({ error: 'attachment not found' });
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(att.task_id);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const { kind, client_visible } = req.body || {};
  if (kind !== undefined && !VALID_ATTACHMENT_KINDS.includes(kind)) {
    return res.status(400).json({ error: `invalid attachment kind: ${kind}` });
  }

  const nextVisible = client_visible !== undefined ? (parseBool(client_visible) ? 1 : 0) : att.client_visible;
  const nextKind = kind !== undefined ? kind : att.kind;

  db.prepare('UPDATE task_attachments SET client_visible = ?, kind = ? WHERE id = ?').run(
    nextVisible,
    nextKind,
    att.id
  );
  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(att.task_id);
  recordEvent(att.task_id, req.user.username, 'attachment_updated', {
    id: att.id,
    kind: nextKind,
    client_visible: Boolean(nextVisible),
  });

  const updated = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(att.id);
  res.json(formatAttachment(updated));
});

// DELETE /api/portal/admin/tasks/attachments/:id
router.delete('/attachments/:id', (req, res) => {
  const att = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(Number(req.params.id));
  if (!att) return res.status(404).json({ error: 'attachment not found' });
  const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND deleted_at IS NULL').get(att.task_id);
  if (!task) return res.status(404).json({ error: 'task not found' });

  db.prepare('DELETE FROM task_attachments WHERE id = ?').run(att.id);
  removeDiskFiles([att.stored_name]);
  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(att.task_id);
  recordEvent(att.task_id, req.user.username, 'attachment_deleted', {
    id: att.id,
    name: att.original_name,
  });
  res.status(204).end();
});

// ---------- Tasks Collection & Item Routes ----------

// GET /api/portal/admin/tasks
router.get('/', (req, res) => {
  const baseWhere = ['t.deleted_at IS NULL'];
  const baseParams = [];

  if (req.query.project) {
    baseWhere.push('t.project_slug = ?');
    baseParams.push(String(req.query.project).trim().toLowerCase());
  }
  if (req.query.type) {
    baseWhere.push('t.type = ?');
    baseParams.push(String(req.query.type).trim());
  }
  if (req.query.client_visible === '1' || req.query.client_visible === 'true') {
    baseWhere.push('t.client_visible = 1');
  }
  if (req.query.q) {
    const q = `%${String(req.query.q).trim()}%`;
    baseWhere.push('(t.task_key LIKE ? OR t.title LIKE ? OR t.description LIKE ?)');
    baseParams.push(q, q, q);
  }

  const scope = String(req.query.scope || '').trim().toLowerCase();
  const scopedWhere = [...baseWhere];
  const scopedParams = [...baseParams];
  if (scope === 'mine') {
    scopedWhere.push('LOWER(t.assignee) = LOWER(?)');
    scopedParams.push(req.user.username);
  } else if (scope === 'pool') {
    scopedWhere.push("(t.assignee IS NULL OR TRIM(t.assignee) = '')");
  } else if (req.query.assignee) {
    scopedWhere.push('LOWER(t.assignee) = LOWER(?)');
    scopedParams.push(String(req.query.assignee).trim());
  }

  const where = [...scopedWhere];
  const params = [...scopedParams];
  const view = String(req.query.view || '').trim().toLowerCase();
  if (view === 'board') {
    where.push("t.status IN ('todo', 'in_progress', 'in_review')");
  } else if (view === 'backlog') {
    where.push("t.status = 'backlog'");
  } else if (view === 'completed') {
    where.push("t.status = 'done'");
  } else {
    if (req.query.status) {
      where.push('t.status = ?');
      params.push(String(req.query.status).trim());
    }
    if (req.query.open === '1' || req.query.open === 'true') {
      where.push("t.status != 'done'");
    }
  }

  const paginated = req.query.paginated === '1' || req.query.paginated === 'true';
  const defaultLimit = paginated && view !== 'board' ? 50 : view === 'board' ? 250 : 100;
  const limit = Math.min(Math.max(Number(req.query.limit) || defaultLimit, 1), 250);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const orderBy =
    view === 'completed'
      ? 'COALESCE(t.closed_at, t.updated_at) DESC, t.id DESC'
      : `(t.status = 'done') ASC,
         CASE t.priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END ASC,
         t.updated_at DESC, t.id DESC`;

  const rows = db
    .prepare(
      `SELECT t.*,
              (SELECT COUNT(*) FROM task_notes n WHERE n.task_id = t.id) AS note_count,
              (SELECT COUNT(*) FROM task_attachments a WHERE a.task_id = t.id) AS attachment_count,
              COALESCE((
                SELECT d.status
                FROM documents d
                WHERE LOWER(d.source_task_key) = LOWER(t.task_key)
                  AND d.status != 'voided'
                ORDER BY CASE d.status
                           WHEN 'completed' THEN 1
                           WHEN 'pending' THEN 2
                           WHEN 'draft' THEN 3
                           ELSE 4
                         END ASC,
                         d.updated_at DESC, d.id DESC
                LIMIT 1
              ), 'none') AS contract_status
       FROM tasks t
       WHERE ${where.join(' AND ')}
       ORDER BY ${orderBy}
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  if (!paginated) {
    return res.json(rows.map(formatTask));
  }

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE ${where.join(' AND ')}`)
    .get(...params).n;

  const viewCountsRow = db
    .prepare(
      `SELECT
         SUM(CASE WHEN t.status IN ('todo', 'in_progress', 'in_review') THEN 1 ELSE 0 END) AS board,
         SUM(CASE WHEN t.status = 'backlog' THEN 1 ELSE 0 END) AS backlog,
         SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS completed
       FROM tasks t
       WHERE ${scopedWhere.join(' AND ')}`
    )
    .get(...scopedParams);

  const poolCountRow = db
    .prepare(
      `SELECT COUNT(*) AS n
       FROM tasks t
       WHERE ${baseWhere.join(' AND ')}
         AND t.status IN ('todo', 'in_progress', 'in_review')
         AND (t.assignee IS NULL OR TRIM(t.assignee) = '')`
    )
    .get(...baseParams);

  res.json({
    tasks: rows.map(formatTask),
    total: Number(total) || 0,
    limit,
    offset,
    counts: {
      board: Number(viewCountsRow?.board) || 0,
      backlog: Number(viewCountsRow?.backlog) || 0,
      completed: Number(viewCountsRow?.completed) || 0,
      pool: Number(poolCountRow?.n) || 0,
    },
  });
});

// GET /api/portal/admin/tasks/:key
router.get('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });
  res.json(loadTaskDetail(task));
});

// POST /api/portal/admin/tasks
router.post('/', (req, res) => {
  const {
    project_slug = 'brivoson',
    title = '',
    description = '',
    type = 'task',
    status = 'todo',
    priority = 'normal',
    assignee = '',
    due_date = '',
    labels = [],
    epic_key = '',
    estimate_hours = null,
    quote_cents = null,
    approval_state = 'none',
    client_visible = false,
  } = req.body || {};

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return res.status(400).json({ error: 'title is required' });
  if (!VALID_TYPES.includes(type)) return res.status(400).json({ error: `invalid type: ${type}` });
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ error: `invalid status: ${status}` });
  if (!VALID_PRIORITIES.includes(priority)) return res.status(400).json({ error: `invalid priority: ${priority}` });
  if (!VALID_APPROVAL_STATES.includes(approval_state)) {
    return res.status(400).json({ error: `invalid approval_state: ${approval_state}` });
  }
  const cleanDue = String(due_date || '').trim();
  if (!DATE_RE.test(cleanDue)) return res.status(400).json({ error: 'due_date must be YYYY-MM-DD' });

  const cleanEstimate = estimate_hours === '' || estimate_hours === null || estimate_hours === undefined
    ? null
    : Number(estimate_hours);
  if (cleanEstimate !== null && !Number.isFinite(cleanEstimate)) {
    return res.status(400).json({ error: 'estimate_hours must be a number' });
  }

  const cleanQuote = quote_cents === '' || quote_cents === null || quote_cents === undefined
    ? null
    : Math.round(Number(quote_cents));
  if (cleanQuote !== null && !Number.isFinite(cleanQuote)) {
    return res.status(400).json({ error: 'quote_cents must be a number' });
  }

  const nextApproval =
    cleanQuote !== null && approval_state === 'none' ? 'quoted' : approval_state;

  const cleanProject = String(project_slug || 'brivoson').trim().toLowerCase() || 'brivoson';
  const taskKey = nextTaskKey(cleanProject);
  const closedAt = status === 'done' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;

  const info = db
    .prepare(
      `INSERT INTO tasks
        (task_key, project_slug, title, description, type, status, priority, assignee, due_date,
         labels_json, epic_key, estimate_hours, quote_cents, approval_state, client_visible,
         created_by, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      taskKey,
      cleanProject,
      cleanTitle,
      String(description || ''),
      type,
      status,
      priority,
      String(assignee || '').trim(),
      cleanDue,
      JSON.stringify(normalizeLabels(labels)),
      String(epic_key || '').trim(),
      cleanEstimate,
      cleanQuote,
      nextApproval,
      parseBool(client_visible) ? 1 : 0,
      req.user.username,
      closedAt
    );

  recordEvent(info.lastInsertRowid, req.user.username, 'created', { type, status, priority });
  const created = db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(loadTaskDetail(created));
});

// PATCH /api/portal/admin/tasks/:key
router.patch('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const {
    title,
    description,
    type,
    status,
    priority,
    assignee,
    due_date,
    labels,
    epic_key,
    estimate_hours,
    quote_cents,
    approval_state,
    client_visible,
    project_slug,
    reason,
  } = req.body || {};

  if (type !== undefined && !VALID_TYPES.includes(type)) return res.status(400).json({ error: `invalid type: ${type}` });
  if (status !== undefined && !VALID_STATUSES.includes(status)) return res.status(400).json({ error: `invalid status: ${status}` });
  if (priority !== undefined && !VALID_PRIORITIES.includes(priority)) return res.status(400).json({ error: `invalid priority: ${priority}` });
  if (approval_state !== undefined && !VALID_APPROVAL_STATES.includes(approval_state)) {
    return res.status(400).json({ error: `invalid approval_state: ${approval_state}` });
  }

  const nextTitle = title !== undefined ? String(title).trim() : task.title;
  if (!nextTitle) return res.status(400).json({ error: 'title cannot be empty' });

  const nextDue = due_date !== undefined ? String(due_date).trim() : task.due_date;
  if (!DATE_RE.test(nextDue)) return res.status(400).json({ error: 'due_date must be YYYY-MM-DD' });

  let nextEstimate = task.estimate_hours ?? null;
  if (estimate_hours !== undefined) {
    nextEstimate = estimate_hours === '' || estimate_hours === null ? null : Number(estimate_hours);
    if (nextEstimate !== null && !Number.isFinite(nextEstimate)) {
      return res.status(400).json({ error: 'estimate_hours must be a number' });
    }
  }

  let nextQuote = task.quote_cents ?? null;
  if (quote_cents !== undefined) {
    nextQuote = quote_cents === '' || quote_cents === null ? null : Math.round(Number(quote_cents));
    if (nextQuote !== null && !Number.isFinite(nextQuote)) {
      return res.status(400).json({ error: 'quote_cents must be a number' });
    }
  }

  let nextApproval = approval_state !== undefined ? approval_state : task.approval_state || 'none';
  if (quote_cents !== undefined && nextQuote !== null && (task.approval_state || 'none') === 'none' && approval_state === undefined) {
    nextApproval = 'quoted';
  }

  const nextProject =
    project_slug !== undefined ? String(project_slug).trim().toLowerCase() || task.project_slug : task.project_slug;
  const nextDesc = description !== undefined ? String(description) : task.description;
  const nextType = type ?? task.type;
  const nextStatus = status ?? task.status;
  const nextPriority = priority ?? task.priority;
  const nextAssignee = assignee !== undefined ? String(assignee).trim() : task.assignee;
  const nextLabelsJson = labels !== undefined ? JSON.stringify(normalizeLabels(labels)) : task.labels_json;
  const nextEpic = epic_key !== undefined ? String(epic_key || '').trim() : task.epic_key || '';
  const nextClientVisible = client_visible !== undefined ? (parseBool(client_visible) ? 1 : 0) : task.client_visible;

  let nextClosedAt = task.closed_at || null;
  if (nextStatus !== task.status) {
    nextClosedAt = nextStatus === 'done' ? new Date().toISOString().replace('T', ' ').slice(0, 19) : null;
  }

  const changes = {};
  if (nextProject !== task.project_slug) changes.project_slug = [task.project_slug, nextProject];
  if (nextTitle !== task.title) changes.title = [task.title, nextTitle];
  if (nextDesc !== task.description) changes.description = true;
  if (nextType !== task.type) changes.type = [task.type, nextType];
  if (nextStatus !== task.status) changes.status = [task.status, nextStatus];
  if (nextPriority !== task.priority) changes.priority = [task.priority, nextPriority];
  if (nextAssignee !== task.assignee) changes.assignee = [task.assignee, nextAssignee];
  if (nextDue !== task.due_date) changes.due_date = [task.due_date, nextDue];
  if (nextLabelsJson !== task.labels_json) changes.labels = true;
  if (nextEpic !== (task.epic_key || '')) changes.epic_key = [task.epic_key || '', nextEpic];
  if (nextEstimate !== (task.estimate_hours ?? null)) changes.estimate_hours = [task.estimate_hours ?? null, nextEstimate];
  if (nextQuote !== (task.quote_cents ?? null)) changes.quote_cents = [task.quote_cents ?? null, nextQuote];
  if (nextApproval !== (task.approval_state || 'none')) changes.approval_state = [task.approval_state || 'none', nextApproval];
  if (nextClientVisible !== task.client_visible) changes.client_visible = [Boolean(task.client_visible), Boolean(nextClientVisible)];

  db.prepare(
    `UPDATE tasks
     SET project_slug = ?, title = ?, description = ?, type = ?, status = ?, priority = ?,
         assignee = ?, due_date = ?, labels_json = ?, epic_key = ?, estimate_hours = ?,
         quote_cents = ?, approval_state = ?, client_visible = ?, closed_at = ?,
         updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextProject,
    nextTitle,
    nextDesc,
    nextType,
    nextStatus,
    nextPriority,
    nextAssignee,
    nextDue,
    nextLabelsJson,
    nextEpic,
    nextEstimate,
    nextQuote,
    nextApproval,
    nextClientVisible,
    nextClosedAt,
    task.id
  );

  if (Object.keys(changes).length > 0) {
    const cleanReason = reason ? String(reason).trim().slice(0, 300) : '';
    if (cleanReason) changes.reason = cleanReason;
    recordEvent(task.id, req.user.username, 'updated', changes);
  }

  res.json(loadTaskDetail(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)));
});

// POST /api/portal/admin/tasks/:key/claim — claim a task from the unassigned pool
router.post('/:key/claim', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const startWork = parseBool(req.body?.start);
  const nextAssignee = req.user.username;
  const nextStatus =
    startWork && (task.status === 'backlog' || task.status === 'todo')
      ? 'in_progress'
      : task.status;

  db.prepare(
    `UPDATE tasks
     SET assignee = ?, status = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextAssignee, nextStatus, task.id);

  const detail = { assignee: [task.assignee || '', nextAssignee] };
  if (nextStatus !== task.status) detail.status = [task.status, nextStatus];
  recordEvent(task.id, req.user.username, 'claimed', detail);

  res.json(loadTaskDetail(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)));
});

// DELETE /api/portal/admin/tasks/:key (soft delete)
router.delete('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });
  db.prepare("UPDATE tasks SET deleted_at = datetime('now') WHERE id = ?").run(task.id);
  recordEvent(task.id, req.user.username, 'deleted');
  logAudit(req, { action: 'task.delete', targetType: 'task', targetId: task.task_key });
  res.status(204).end();
});

// POST /api/portal/admin/tasks/:key/notes
router.post('/:key/notes', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const { body = '', kind = 'comment', client_visible = false } = req.body || {};
  const cleanBody = String(body || '').trim();
  if (!cleanBody) return res.status(400).json({ error: 'note body is required' });
  if (!['comment', 'ai_instruction'].includes(kind)) return res.status(400).json({ error: 'invalid note kind' });

  const vis = kind === 'ai_instruction' ? 0 : parseBool(client_visible) ? 1 : 0;
  const info = db
    .prepare(
      `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(task.id, req.user.username, cleanBody, kind, vis);

  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
  recordEvent(task.id, req.user.username, 'note_added', {
    note_id: info.lastInsertRowid,
    kind,
    client_visible: Boolean(vis),
  });
  const note = db.prepare('SELECT * FROM task_notes WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(formatNote(note));
});

// POST /api/portal/admin/tasks/:key/attachments
router.post('/:key/attachments', (req, res) => {
  upload.single('file')(req, res, (uploadErr) => {
    if (uploadErr) {
      const status = uploadErr.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      return res.status(status).json({ error: uploadErr.message || 'upload failed' });
    }

    const task = findTaskByKeyOrId(req.params.key);
    if (!task) return res.status(404).json({ error: 'task not found' });
    if (!req.file) return res.status(400).json({ error: 'file is required' });

    const originalName = path.basename(req.file.originalname || 'file').slice(0, 200);
    const ext = path.extname(originalName).slice(1).toLowerCase();
    if (!ALLOWED_EXT_MIMES[ext]) {
      return res.status(415).json({ error: `file type .${ext || '?'} is not allowed` });
    }

    let noteId = null;
    let vis = 0;
    if (req.body && req.body.note_id) {
      const note = db
        .prepare('SELECT * FROM task_notes WHERE id = ? AND task_id = ?')
        .get(Number(req.body.note_id), task.id);
      if (!note) return res.status(400).json({ error: 'unknown note_id' });
      noteId = note.id;
      vis = note.client_visible ? 1 : 0;
    } else if (req.body && req.body.client_visible !== undefined) {
      vis = parseBool(req.body.client_visible) ? 1 : 0;
    }

    let kind = 'file';
    if (req.body && req.body.kind) {
      if (!VALID_ATTACHMENT_KINDS.includes(req.body.kind)) {
        return res.status(400).json({ error: `invalid attachment kind: ${req.body.kind}` });
      }
      kind = req.body.kind;
    }

    fs.mkdirSync(TASK_FILES_DIR, { recursive: true });
    const storedName = crypto.randomUUID();
    const dest = path.join(TASK_FILES_DIR, storedName);
    fs.writeFileSync(dest, req.file.buffer, { flag: 'wx', mode: 0o600 });

    const sha256 = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
    const info = db
      .prepare(
        `INSERT INTO task_attachments
          (task_id, note_id, kind, original_name, stored_name, mime_type, size_bytes, sha256, client_visible, uploaded_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        task.id,
        noteId,
        kind,
        originalName,
        storedName,
        ALLOWED_EXT_MIMES[ext],
        req.file.size,
        sha256,
        vis,
        req.user.username
      );

    db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
    recordEvent(task.id, req.user.username, 'attachment_added', {
      id: info.lastInsertRowid,
      name: originalName,
      kind,
      note_id: noteId,
    });

    const created = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json(formatAttachment(created));
  });
});

module.exports = router;

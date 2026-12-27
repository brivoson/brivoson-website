const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { logAudit } = require('../lib/tokens');

const router = express.Router();

const VALID_TYPES = ['task', 'bug', 'feature', 'work_request'];
const VALID_STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];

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

function formatTask(row) {
  if (!row) return null;
  return {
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
    client_visible: Boolean(row.client_visible),
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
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
  });
});

// GET /api/portal/admin/tasks
router.get('/', (req, res) => {
  const where = ['deleted_at IS NULL'];
  const params = [];

  if (req.query.project) {
    where.push('project_slug = ?');
    params.push(String(req.query.project).trim().toLowerCase());
  }
  if (req.query.status) {
    where.push('status = ?');
    params.push(String(req.query.status).trim());
  }
  if (req.query.open === '1' || req.query.open === 'true') {
    where.push("status != 'done'");
  }
  if (req.query.type) {
    where.push('type = ?');
    params.push(String(req.query.type).trim());
  }
  if (req.query.assignee) {
    where.push('LOWER(assignee) = LOWER(?)');
    params.push(String(req.query.assignee).trim());
  }
  if (req.query.q) {
    const q = `%${String(req.query.q).trim()}%`;
    where.push('(task_key LIKE ? OR title LIKE ? OR description LIKE ?)');
    params.push(q, q, q);
  }

  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 250);
  const rows = db
    .prepare(
      `SELECT * FROM tasks
       WHERE ${where.join(' AND ')}
       ORDER BY (status = 'done') ASC,
                CASE priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'normal' THEN 3 ELSE 4 END ASC,
                updated_at DESC, id DESC
       LIMIT ?`
    )
    .all(...params, limit);

  res.json(rows.map(formatTask));
});

// GET /api/portal/admin/tasks/:key
router.get('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });
  const notes = db
    .prepare('SELECT * FROM task_notes WHERE task_id = ? ORDER BY created_at ASC, id ASC')
    .all(task.id)
    .map((n) => ({ ...n, client_visible: Boolean(n.client_visible) }));
  res.json({ ...formatTask(task), notes });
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
    client_visible = false,
  } = req.body || {};

  const cleanTitle = String(title || '').trim();
  if (!cleanTitle) return res.status(400).json({ error: 'title is required' });
  if (!VALID_TYPES.includes(type)) return res.status(400).json({ error: `invalid type: ${type}` });
  if (!VALID_STATUSES.includes(status)) return res.status(400).json({ error: `invalid status: ${status}` });
  if (!VALID_PRIORITIES.includes(priority)) return res.status(400).json({ error: `invalid priority: ${priority}` });

  const cleanProject = String(project_slug || 'brivoson').trim().toLowerCase() || 'brivoson';
  const taskKey = nextTaskKey(cleanProject);

  const info = db
    .prepare(
      `INSERT INTO tasks
        (task_key, project_slug, title, description, type, status, priority, assignee, due_date, labels_json, client_visible, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
      String(due_date || '').trim(),
      JSON.stringify(normalizeLabels(labels)),
      client_visible ? 1 : 0,
      req.user.username
    );

  const created = db.prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(formatTask(created));
});

// PATCH /api/portal/admin/tasks/:key
router.patch('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });

  const { title, description, type, status, priority, assignee, due_date, labels, client_visible, project_slug } = req.body || {};
  if (type !== undefined && !VALID_TYPES.includes(type)) return res.status(400).json({ error: `invalid type: ${type}` });
  if (status !== undefined && !VALID_STATUSES.includes(status)) return res.status(400).json({ error: `invalid status: ${status}` });
  if (priority !== undefined && !VALID_PRIORITIES.includes(priority)) return res.status(400).json({ error: `invalid priority: ${priority}` });

  const nextTitle = title !== undefined ? String(title).trim() : task.title;
  if (!nextTitle) return res.status(400).json({ error: 'title cannot be empty' });

  db.prepare(
    `UPDATE tasks
     SET project_slug = ?, title = ?, description = ?, type = ?, status = ?, priority = ?,
         assignee = ?, due_date = ?, labels_json = ?, client_visible = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    project_slug !== undefined ? String(project_slug).trim().toLowerCase() || task.project_slug : task.project_slug,
    nextTitle,
    description !== undefined ? String(description) : task.description,
    type ?? task.type,
    status ?? task.status,
    priority ?? task.priority,
    assignee !== undefined ? String(assignee).trim() : task.assignee,
    due_date !== undefined ? String(due_date).trim() : task.due_date,
    labels !== undefined ? JSON.stringify(normalizeLabels(labels)) : task.labels_json,
    client_visible !== undefined ? (client_visible ? 1 : 0) : task.client_visible,
    task.id
  );

  res.json(formatTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id)));
});

// DELETE /api/portal/admin/tasks/:key (soft delete)
router.delete('/:key', (req, res) => {
  const task = findTaskByKeyOrId(req.params.key);
  if (!task) return res.status(404).json({ error: 'task not found' });
  db.prepare("UPDATE tasks SET deleted_at = datetime('now') WHERE id = ?").run(task.id);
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

  const info = db
    .prepare(
      `INSERT INTO task_notes (task_id, author, body, kind, client_visible)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(task.id, req.user.username, cleanBody, kind, kind === 'ai_instruction' ? 0 : client_visible ? 1 : 0);

  db.prepare("UPDATE tasks SET updated_at = datetime('now') WHERE id = ?").run(task.id);
  const note = db.prepare('SELECT * FROM task_notes WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ...note, client_visible: Boolean(note.client_visible) });
});

module.exports = router;

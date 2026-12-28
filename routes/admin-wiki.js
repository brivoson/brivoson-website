const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const { db, WIKI_FILES_DIR } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { logAudit } = require('../lib/tokens');

const router = express.Router();

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const INLINE_SAFE_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);
const INLINE_SAFE_EXTS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'md', 'csv', 'log', 'json', 'mp4', 'mov', 'webm']);
const TEXT_INLINE_EXTS = new Set(['md', 'txt', 'log', 'csv', 'json']);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(WIKI_FILES_DIR, { recursive: true });
      cb(null, WIKI_FILES_DIR);
    },
    filename: (_req, file, cb) => {
      const rawExt = path.extname(file.originalname || '').toLowerCase();
      const safeExt = /^\.[a-z0-9]{1,12}$/.test(rawExt) ? rawExt : '';
      cb(null, `${crypto.randomBytes(16).toString('hex')}${safeExt}`);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

function formatFileRow(row) {
  const isUpload = row.kind === 'upload';
  return {
    id: row.id,
    page_id: row.page_id,
    kind: row.kind,
    label: row.label,
    url: isUpload ? '' : row.url,
    href: isUpload ? `/api/portal/admin/wiki/files/${row.id}` : row.url,
    mime_type: row.mime_type || '',
    size_bytes: row.size_bytes || 0,
    uploaded_by: row.uploaded_by,
    created_at: row.created_at,
  };
}

function listPageFiles(pageId) {
  return db
    .prepare(
      `SELECT id, page_id, kind, label, url, storage_name, mime_type, size_bytes, uploaded_by, created_at
       FROM wiki_page_files
       WHERE page_id = ?
       ORDER BY created_at DESC, id DESC`
    )
    .all(pageId)
    .map(formatFileRow);
}

function removeDiskFiles(storageNames) {
  for (const name of storageNames) {
    if (!name) continue;
    const base = path.basename(name);
    const full = path.join(WIKI_FILES_DIR, base);
    try {
      if (fs.existsSync(full)) fs.unlinkSync(full);
    } catch (err) {
      console.error('[brivoson] failed to remove wiki file:', full, err.message);
    }
  }
}

function sanitizeHeaderFilename(name) {
  const cleaned = String(name || 'file')
    .replace(/[\r\n"]/g, '_')
    .replace(/[\\/]/g, '_')
    .trim();
  return cleaned || 'file';
}

function slugify(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function seedSpaceStarterPages(spaceSlug, spaceName, actor) {
  const starterPages = [
    {
      slug: 'overview',
      title: 'Overview',
      category: 'General',
      sort_order: 10,
      content: `# ${spaceName}\n\nInternal Brivoson documentation for **${spaceName}**.\n\n- **Owner:** \n- **Key Links:** \n- **Notes:** \n`,
    },
  ];
  const ins = db.prepare(
    `INSERT OR IGNORE INTO wiki_pages (space_slug, slug, title, content, category, sort_order, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const p of starterPages) {
    ins.run(spaceSlug, p.slug, p.title, p.content, p.category, p.sort_order, actor || 'system');
  }
}

router.use(requireAuth);

// Require wiki:read for GET/HEAD, and wiki:write for all mutations.
router.use((req, res, next) => {
  const perm = req.method === 'GET' || req.method === 'HEAD' ? 'wiki:read' : 'wiki:write';
  return requirePermission(perm)(req, res, next);
});

// GET /api/portal/admin/wiki/spaces
router.get('/spaces', (_req, res) => {
  const spaces = db
    .prepare(
      `SELECT s.slug, s.name, s.description, s.created_at,
              (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
       FROM wiki_spaces s
       ORDER BY (s.slug = 'brivoson') DESC, s.name COLLATE NOCASE`
    )
    .all();
  res.json(spaces);
});

// POST /api/portal/admin/wiki/spaces
router.post('/spaces', (req, res) => {
  const { name, slug: rawSlug, description = '', seedTemplate = true } = req.body || {};
  const slug = slugify(rawSlug || name);
  if (!slug) return res.status(400).json({ error: 'valid space name or slug is required' });
  if (db.prepare('SELECT 1 FROM wiki_spaces WHERE slug = ?').get(slug)) {
    return res.status(409).json({ error: `wiki space "${slug}" already exists` });
  }
  const spaceName = String(name || slug).trim();
  db.prepare('INSERT INTO wiki_spaces (slug, name, description, is_admin_only) VALUES (?, ?, ?, 1)').run(
    slug,
    spaceName,
    String(description || '').trim()
  );
  if (seedTemplate) {
    seedSpaceStarterPages(slug, spaceName, req.user.username);
  }
  const created = db
    .prepare(
      `SELECT s.slug, s.name, s.description, s.created_at,
              (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
       FROM wiki_spaces s WHERE s.slug = ?`
    )
    .get(slug);
  res.status(201).json(created);
});

// PATCH /api/portal/admin/wiki/spaces/:space
router.patch('/spaces/:space', (req, res) => {
  const existing = db.prepare('SELECT * FROM wiki_spaces WHERE slug = ?').get(req.params.space);
  if (!existing) return res.status(404).json({ error: 'space not found' });
  const { name, description } = req.body || {};
  db.prepare('UPDATE wiki_spaces SET name = ?, description = ? WHERE slug = ?').run(
    name !== undefined ? String(name).trim() || existing.name : existing.name,
    description !== undefined ? String(description).trim() : existing.description,
    existing.slug
  );
  res.json(db.prepare('SELECT slug, name, description, created_at FROM wiki_spaces WHERE slug = ?').get(existing.slug));
});

// DELETE /api/portal/admin/wiki/spaces/:space — protects 'brivoson'.
router.delete('/spaces/:space', (req, res) => {
  if (req.params.space === 'brivoson') {
    return res.status(400).json({ error: 'cannot delete the primary internal brivoson space' });
  }
  const files = db
    .prepare(
      `SELECT f.storage_name
       FROM wiki_page_files f
       JOIN wiki_pages p ON p.id = f.page_id
       WHERE p.space_slug = ? AND f.kind = 'upload' AND f.storage_name != ''`
    )
    .all(req.params.space);
  const info = db.prepare('DELETE FROM wiki_spaces WHERE slug = ?').run(req.params.space);
  if (!info.changes) return res.status(404).json({ error: 'space not found' });
  removeDiskFiles(files.map((f) => f.storage_name));
  logAudit(req, { action: 'wiki.space.delete', targetType: 'wiki_space', targetId: req.params.space });
  res.status(204).end();
});

// GET /api/portal/admin/wiki/spaces/:space/pages
router.get('/spaces/:space/pages', (req, res) => {
  const space = db
    .prepare('SELECT slug, name, description, created_at FROM wiki_spaces WHERE slug = ?')
    .get(req.params.space);
  if (!space) return res.status(404).json({ error: 'wiki space not found' });

  const pages = db
    .prepare(
      `SELECT id, space_slug, slug, title, category, sort_order, updated_by, updated_at, created_at
       FROM wiki_pages WHERE space_slug = ?
       ORDER BY category COLLATE NOCASE, sort_order, title COLLATE NOCASE`
    )
    .all(space.slug);

  res.json({ space, pages });
});

// GET /api/portal/admin/wiki/spaces/:space/pages/:slug
router.get('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT * FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });
  res.json({ ...page, files: listPageFiles(page.id) });
});

// POST /api/portal/admin/wiki/spaces/:space/pages
router.post('/spaces/:space/pages', (req, res) => {
  const space = db.prepare('SELECT slug FROM wiki_spaces WHERE slug = ?').get(req.params.space);
  if (!space) return res.status(404).json({ error: 'wiki space not found' });

  const { title, slug: rawSlug, content = '', category = 'General', sort_order = 100 } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const slug = slugify(rawSlug || cleanTitle);
  if (!cleanTitle || !slug) return res.status(400).json({ error: 'title is required' });

  const exists = db.prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?').get(space.slug, slug);
  if (exists) return res.status(409).json({ error: `page "${slug}" already exists in this space` });

  const info = db
    .prepare(
      `INSERT INTO wiki_pages (space_slug, slug, title, content, category, sort_order, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      space.slug,
      slug,
      cleanTitle,
      String(content || ''),
      String(category || 'General').trim() || 'General',
      Number(sort_order) || 100,
      req.user.username
    );

  res.status(201).json({
    ...db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(info.lastInsertRowid),
    files: [],
  });
});

// PUT /api/portal/admin/wiki/spaces/:space/pages/:slug
router.put('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT * FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const { title, content, category, sort_order } = req.body || {};
  const nextTitle = title !== undefined ? String(title).trim() : page.title;
  if (!nextTitle) return res.status(400).json({ error: 'title cannot be empty' });

  db.prepare(
    `UPDATE wiki_pages
     SET title = ?, content = ?, category = ?, sort_order = ?, updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextTitle,
    content !== undefined ? String(content) : page.content,
    category !== undefined ? String(category).trim() || 'General' : page.category,
    sort_order !== undefined ? Number(sort_order) || 100 : page.sort_order,
    req.user.username,
    page.id
  );

  res.json({
    ...db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(page.id),
    files: listPageFiles(page.id),
  });
});

// DELETE /api/portal/admin/wiki/spaces/:space/pages/:slug
router.delete('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const files = db
    .prepare("SELECT storage_name FROM wiki_page_files WHERE page_id = ? AND kind = 'upload' AND storage_name != ''")
    .all(page.id);
  db.prepare('DELETE FROM wiki_pages WHERE id = ?').run(page.id);
  removeDiskFiles(files.map((f) => f.storage_name));
  logAudit(req, {
    action: 'wiki.page.delete',
    targetType: 'wiki_page',
    targetId: `${req.params.space}/${req.params.slug}`,
  });
  res.status(204).end();
});

// GET /api/portal/admin/wiki/spaces/:space/pages/:slug/files
router.get('/spaces/:space/pages/:slug/files', (req, res) => {
  const page = db
    .prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });
  res.json(listPageFiles(page.id));
});

// POST /api/portal/admin/wiki/spaces/:space/pages/:slug/files/upload
router.post('/spaces/:space/pages/:slug/files/upload', (req, res) => {
  const page = db
    .prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'File exceeds the 25 MB limit.' });
      }
      return res.status(400).json({ error: err.message || 'Upload failed.' });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'No file provided.' });
    }

    const customLabel = String(req.body?.label || '').trim();
    const label = customLabel || path.basename(req.file.originalname || 'file');
    const info = db
      .prepare(
        `INSERT INTO wiki_page_files (page_id, kind, label, url, storage_name, mime_type, size_bytes, uploaded_by)
         VALUES (?, 'upload', ?, '', ?, ?, ?, ?)`
      )
      .run(
        page.id,
        label,
        req.file.filename,
        req.file.mimetype || 'application/octet-stream',
        req.file.size || 0,
        req.user.username
      );

    const created = db.prepare('SELECT * FROM wiki_page_files WHERE id = ?').get(info.lastInsertRowid);
    res.status(201).json(formatFileRow(created));
  });
});

// POST /api/portal/admin/wiki/spaces/:space/pages/:slug/files/link
router.post('/spaces/:space/pages/:slug/files/link', (req, res) => {
  const page = db
    .prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const label = String(req.body?.label || '').trim();
  const rawUrl = String(req.body?.url || '').trim();
  if (!label) return res.status(400).json({ error: 'Link label is required.' });
  if (!/^https?:\/\/\S+$/i.test(rawUrl)) {
    return res.status(400).json({ error: 'A valid http:// or https:// URL is required.' });
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'URL must use http:// or https://.' });
    }
  } catch {
    return res.status(400).json({ error: 'Invalid URL format.' });
  }

  const info = db
    .prepare(
      `INSERT INTO wiki_page_files (page_id, kind, label, url, storage_name, mime_type, size_bytes, uploaded_by)
       VALUES (?, 'link', ?, ?, '', '', 0, ?)`
    )
    .run(page.id, label, rawUrl, req.user.username);

  const created = db.prepare('SELECT * FROM wiki_page_files WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json(formatFileRow(created));
});

// GET /api/portal/admin/wiki/files/:id — serve an uploaded wiki file (admin-only).
router.get('/files/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid file id' });

  const file = db.prepare('SELECT * FROM wiki_page_files WHERE id = ?').get(id);
  if (!file || file.kind !== 'upload' || !file.storage_name) {
    return res.status(404).json({ error: 'file not found' });
  }

  const fullPath = path.join(WIKI_FILES_DIR, path.basename(file.storage_name));
  if (!fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'file missing on disk' });
  }

  const forceDownload = req.query.download === '1' || req.query.download === 'true';
  const ext = path.extname(file.label || file.storage_name || '').slice(1).toLowerCase();
  const canInline = INLINE_SAFE_MIMES.has(file.mime_type) || INLINE_SAFE_EXTS.has(ext);
  const disposition = !forceDownload && canInline ? 'inline' : 'attachment';
  const safeName = sanitizeHeaderFilename(file.label);
  const contentType =
    disposition === 'inline' && (file.mime_type === 'text/markdown' || TEXT_INLINE_EXTS.has(ext))
      ? 'text/plain; charset=utf-8'
      : file.mime_type || 'application/octet-stream';

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', contentType);
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
  );
  res.sendFile(fullPath);
});

// DELETE /api/portal/admin/wiki/files/:id
router.delete('/files/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid file id' });

  const file = db.prepare('SELECT * FROM wiki_page_files WHERE id = ?').get(id);
  if (!file) return res.status(404).json({ error: 'file not found' });

  db.prepare('DELETE FROM wiki_page_files WHERE id = ?').run(file.id);
  if (file.kind === 'upload' && file.storage_name) {
    removeDiskFiles([file.storage_name]);
  }
  res.status(204).end();
});

// GET /api/portal/admin/wiki/search?q=...
router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  const pattern = `%${q}%`;

  const hits = db
    .prepare(
      `SELECT p.id, p.space_slug, p.slug, p.title, p.category, p.updated_at, s.name AS space_name
       FROM wiki_pages p
       JOIN wiki_spaces s ON s.slug = p.space_slug
       WHERE p.title LIKE ? OR p.content LIKE ?
       ORDER BY p.updated_at DESC
       LIMIT 50`
    )
    .all(pattern, pattern);

  res.json(hits);
});

module.exports = router;

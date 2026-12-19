const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requireAdmin } = require('../lib/auth');

const router = express.Router();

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

router.use(requireAuth, requireAdmin);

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
  const info = db.prepare('DELETE FROM wiki_spaces WHERE slug = ?').run(req.params.space);
  if (!info.changes) return res.status(404).json({ error: 'space not found' });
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
  res.json(page);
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

  res.status(201).json(db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(info.lastInsertRowid));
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

  res.json(db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(page.id));
});

// DELETE /api/portal/admin/wiki/spaces/:space/pages/:slug
router.delete('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  db.prepare('DELETE FROM wiki_pages WHERE id = ?').run(page.id);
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

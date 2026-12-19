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

function getSpaceAccess(user, spaceSlug) {
  if (!user || !spaceSlug) return null;
  const space = db.prepare('SELECT * FROM wiki_spaces WHERE slug = ?').get(spaceSlug);
  if (!space) return null;
  if (user.role === 'admin') return 'write';
  if (space.is_admin_only) return null;
  const perm = db
    .prepare('SELECT access FROM wiki_space_permissions WHERE space_slug = ? AND user_id = ?')
    .get(spaceSlug, user.id);
  return perm ? perm.access : null;
}

function getPageAccess(user, page) {
  if (!user || !page) return null;
  if (user.role === 'admin') return 'write';
  const space = db.prepare('SELECT is_admin_only FROM wiki_spaces WHERE slug = ?').get(page.space_slug);
  if (!space || space.is_admin_only) return null;

  const sp = db
    .prepare('SELECT access FROM wiki_space_permissions WHERE space_slug = ? AND user_id = ?')
    .get(page.space_slug, user.id);
  const pp = db
    .prepare('SELECT access FROM wiki_page_permissions WHERE page_id = ? AND user_id = ?')
    .get(page.id, user.id);

  if ((sp && sp.access === 'write') || (pp && pp.access === 'write')) return 'write';
  if (sp || pp) return 'read';
  return null;
}

function seedClientSpaceTemplate(spaceSlug, spaceName, actor) {
  const starterPages = [
    {
      slug: 'overview',
      title: 'Overview',
      category: 'General',
      sort_order: 10,
      content: `# ${spaceName}\n\nWelcome to the **${spaceName}** wiki space.\n\n- **Primary Contact:** \n- **Website:** \n- **Key Links:** \n`,
    },
    {
      slug: 'services-and-notes',
      title: 'Services & Notes',
      category: 'General',
      sort_order: 20,
      content: `# Services & Notes\n\nDocument key workflows, pricing, FAQs, or project notes here.\n`,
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

// GET /api/wiki/spaces — spaces accessible to the logged-in user.
router.get('/spaces', (req, res) => {
  const user = req.user;
  if (user.role === 'admin') {
    const spaces = db
      .prepare(
        `SELECT s.*, 'write' AS access,
                (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
         FROM wiki_spaces s
         ORDER BY (s.slug = 'brivoson') DESC, s.name COLLATE NOCASE`
      )
      .all()
      .map((s) => ({ ...s, is_admin_only: !!s.is_admin_only, can_edit: true }));
    return res.json(spaces);
  }

  // Customers see spaces they have space-level access to OR spaces containing individually-assigned pages.
  const spaceLevel = db
    .prepare(
      `SELECT s.*, sp.access,
              (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
       FROM wiki_space_permissions sp
       JOIN wiki_spaces s ON s.slug = sp.space_slug
       WHERE sp.user_id = ? AND s.is_admin_only = 0`
    )
    .all(user.id);

  const map = new Map();
  for (const s of spaceLevel) {
    map.set(s.slug, { ...s, is_admin_only: false, can_edit: s.access === 'write' });
  }

  const pageLevelSpaces = db
    .prepare(
      `SELECT s.*,
              MAX(CASE WHEN pp.access = 'write' THEN 1 ELSE 0 END) AS any_write,
              COUNT(DISTINCT p.id) AS page_count
       FROM wiki_page_permissions pp
       JOIN wiki_pages p ON p.id = pp.page_id
       JOIN wiki_spaces s ON s.slug = p.space_slug
       WHERE pp.user_id = ? AND s.is_admin_only = 0
       GROUP BY s.slug`
    )
    .all(user.id);

  for (const s of pageLevelSpaces) {
    if (!map.has(s.slug)) {
      map.set(s.slug, {
        slug: s.slug,
        name: s.name,
        description: s.description,
        is_admin_only: false,
        created_at: s.created_at,
        access: s.any_write ? 'write' : 'read',
        can_edit: !!s.any_write,
        page_count: s.page_count,
        partial: true,
      });
    }
  }

  const list = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  res.json(list);
});

// POST /api/wiki/spaces — create space (admin only).
router.post('/spaces', requireAdmin, (req, res) => {
  const { name, slug: rawSlug, description = '', is_admin_only = false, seedTemplate = true } = req.body || {};
  const slug = slugify(rawSlug || name);
  if (!slug) return res.status(400).json({ error: 'valid space name or slug is required' });
  if (db.prepare('SELECT 1 FROM wiki_spaces WHERE slug = ?').get(slug)) {
    return res.status(409).json({ error: `wiki space "${slug}" already exists` });
  }
  const spaceName = String(name || slug).trim();
  db.prepare('INSERT INTO wiki_spaces (slug, name, description, is_admin_only) VALUES (?, ?, ?, ?)').run(
    slug,
    spaceName,
    String(description || '').trim(),
    is_admin_only ? 1 : 0
  );
  if (seedTemplate) {
    seedClientSpaceTemplate(slug, spaceName, req.user.username);
  }
  const created = db
    .prepare(
      `SELECT s.*, (SELECT COUNT(*) FROM wiki_pages p WHERE p.space_slug = s.slug) AS page_count
       FROM wiki_spaces s WHERE s.slug = ?`
    )
    .get(slug);
  res.status(201).json({ ...created, is_admin_only: !!created.is_admin_only, access: 'write', can_edit: true });
});

// PATCH /api/wiki/spaces/:space — edit space metadata (admin only).
router.patch('/spaces/:space', requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM wiki_spaces WHERE slug = ?').get(req.params.space);
  if (!existing) return res.status(404).json({ error: 'space not found' });
  const { name, description, is_admin_only } = req.body || {};
  db.prepare('UPDATE wiki_spaces SET name = ?, description = ?, is_admin_only = ? WHERE slug = ?').run(
    name !== undefined ? String(name).trim() || existing.name : existing.name,
    description !== undefined ? String(description).trim() : existing.description,
    is_admin_only !== undefined ? (is_admin_only ? 1 : 0) : existing.is_admin_only,
    existing.slug
  );
  const updated = db.prepare('SELECT * FROM wiki_spaces WHERE slug = ?').get(existing.slug);
  res.json({ ...updated, is_admin_only: !!updated.is_admin_only });
});

// DELETE /api/wiki/spaces/:space — delete space (admin only; protects 'brivoson').
router.delete('/spaces/:space', requireAdmin, (req, res) => {
  if (req.params.space === 'brivoson') {
    return res.status(400).json({ error: 'cannot delete the primary internal brivoson space' });
  }
  const info = db.prepare('DELETE FROM wiki_spaces WHERE slug = ?').run(req.params.space);
  if (!info.changes) return res.status(404).json({ error: 'space not found' });
  res.status(204).end();
});

// GET /api/wiki/all-pages — admin helper for assigning individual pages to users/invites.
router.get('/all-pages', requireAdmin, (_req, res) => {
  const pages = db
    .prepare(
      `SELECT p.id, p.space_slug, p.slug, p.title, p.category, s.name AS space_name, s.is_admin_only
       FROM wiki_pages p
       JOIN wiki_spaces s ON s.slug = p.space_slug
       ORDER BY s.name COLLATE NOCASE, p.sort_order, p.title COLLATE NOCASE`
    )
    .all()
    .map((p) => ({ ...p, is_admin_only: !!p.is_admin_only }));
  res.json(pages);
});

// GET /api/wiki/spaces/:space/pages — list readable pages in a space.
router.get('/spaces/:space/pages', (req, res) => {
  const space = db.prepare('SELECT * FROM wiki_spaces WHERE slug = ?').get(req.params.space);
  if (!space) return res.status(404).json({ error: 'wiki space not found' });

  const spaceAccess = getSpaceAccess(req.user, space.slug);
  if (spaceAccess) {
    const pages = db
      .prepare(
        `SELECT id, space_slug, slug, title, category, sort_order, updated_by, updated_at, created_at
         FROM wiki_pages WHERE space_slug = ?
         ORDER BY category COLLATE NOCASE, sort_order, title COLLATE NOCASE`
      )
      .all(space.slug)
      .map((p) => ({ ...p, access: spaceAccess, can_edit: spaceAccess === 'write' }));
    return res.json({
      space: { ...space, is_admin_only: !!space.is_admin_only, access: spaceAccess, can_edit: spaceAccess === 'write' },
      pages,
    });
  }

  // Fallback: check individual page grants in this space (only if not admin-only).
  if (space.is_admin_only) {
    return res.status(403).json({ error: 'administrator access required for this wiki space' });
  }
  const grantedPages = db
    .prepare(
      `SELECT p.id, p.space_slug, p.slug, p.title, p.category, p.sort_order, p.updated_by, p.updated_at, p.created_at,
              pp.access
       FROM wiki_page_permissions pp
       JOIN wiki_pages p ON p.id = pp.page_id
       WHERE pp.user_id = ? AND p.space_slug = ?
       ORDER BY p.category COLLATE NOCASE, p.sort_order, p.title COLLATE NOCASE`
    )
    .all(req.user.id, space.slug)
    .map((p) => ({ ...p, can_edit: p.access === 'write' }));

  if (!grantedPages.length) {
    return res.status(403).json({ error: 'you do not have access to this wiki space' });
  }

  res.json({
    space: { ...space, is_admin_only: false, access: 'read', can_edit: false, partial: true },
    pages: grantedPages,
  });
});

// GET /api/wiki/spaces/:space/pages/:slug — read one page.
router.get('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT * FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const access = getPageAccess(req.user, page);
  if (!access) return res.status(403).json({ error: 'you do not have access to this page' });

  res.json({ ...page, access, can_edit: access === 'write' });
});

// POST /api/wiki/spaces/:space/pages — create a page (requires write access on space).
router.post('/spaces/:space/pages', (req, res) => {
  const spaceAccess = getSpaceAccess(req.user, req.params.space);
  if (spaceAccess !== 'write') {
    return res.status(403).json({ error: 'write access to this wiki space is required' });
  }

  const { title, slug: rawSlug, content = '', category = 'General', sort_order = 100 } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const slug = slugify(rawSlug || cleanTitle);
  if (!cleanTitle || !slug) return res.status(400).json({ error: 'title is required' });

  const exists = db.prepare('SELECT id FROM wiki_pages WHERE space_slug = ? AND slug = ?').get(req.params.space, slug);
  if (exists) return res.status(409).json({ error: `page "${slug}" already exists in this space` });

  const info = db
    .prepare(
      `INSERT INTO wiki_pages (space_slug, slug, title, content, category, sort_order, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.params.space,
      slug,
      cleanTitle,
      String(content || ''),
      String(category || 'General').trim() || 'General',
      Number(sort_order) || 100,
      req.user.username
    );

  const created = db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ...created, access: 'write', can_edit: true });
});

// PUT /api/wiki/spaces/:space/pages/:slug — update a page (requires write access on page or space).
router.put('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT * FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const access = getPageAccess(req.user, page);
  if (access !== 'write') return res.status(403).json({ error: 'write access is required to edit this page' });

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

  const updated = db.prepare('SELECT * FROM wiki_pages WHERE id = ?').get(page.id);
  res.json({ ...updated, access: 'write', can_edit: true });
});

// DELETE /api/wiki/spaces/:space/pages/:slug — delete a page (requires write access).
router.delete('/spaces/:space/pages/:slug', (req, res) => {
  const page = db
    .prepare('SELECT * FROM wiki_pages WHERE space_slug = ? AND slug = ?')
    .get(req.params.space, req.params.slug);
  if (!page) return res.status(404).json({ error: 'page not found' });

  const access = getPageAccess(req.user, page);
  if (access !== 'write') return res.status(403).json({ error: 'write access is required to delete this page' });

  db.prepare('DELETE FROM wiki_pages WHERE id = ?').run(page.id);
  res.status(204).end();
});

// GET /api/wiki/search?q=... — search pages the user can access.
router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json([]);
  const pattern = `%${q}%`;

  const candidates = db
    .prepare(
      `SELECT p.id, p.space_slug, p.slug, p.title, p.category, p.updated_at, s.name AS space_name
       FROM wiki_pages p
       JOIN wiki_spaces s ON s.slug = p.space_slug
       WHERE p.title LIKE ? OR p.content LIKE ?
       ORDER BY p.updated_at DESC
       LIMIT 50`
    )
    .all(pattern, pattern);

  const visible = candidates.filter((p) => Boolean(getPageAccess(req.user, p)));
  res.json(visible);
});

module.exports = router;

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.BRIVOSON_DB_PATH || path.join(DATA_DIR, 'brivoson.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL DEFAULT '',
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS invite_tokens (
    token TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    username_hint TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'customer',
    space_grants_json TEXT NOT NULL DEFAULT '[]',
    page_grants_json TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    used_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS wiki_spaces (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_admin_only INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS wiki_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    space_slug TEXT NOT NULL REFERENCES wiki_spaces(slug) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'General',
    sort_order INTEGER NOT NULL DEFAULT 100,
    updated_by TEXT NOT NULL DEFAULT 'system',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(space_slug, slug)
  );

  CREATE TABLE IF NOT EXISTS wiki_space_permissions (
    space_slug TEXT NOT NULL REFERENCES wiki_spaces(slug) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    access TEXT NOT NULL DEFAULT 'read',
    PRIMARY KEY (space_slug, user_id)
  );

  CREATE TABLE IF NOT EXISTS wiki_page_permissions (
    page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    access TEXT NOT NULL DEFAULT 'read',
    PRIMARY KEY (page_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS portal_projects (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '',
    umami_website_id TEXT NOT NULL DEFAULT '',
    wiki_space_slug TEXT NOT NULL DEFAULT '',
    stripe_customer_id TEXT NOT NULL DEFAULT '',
    plan_label TEXT NOT NULL DEFAULT 'Managed Site & Support',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS portal_project_members (
    project_slug TEXT NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (project_slug, user_id)
  );

  CREATE TABLE IF NOT EXISTS portal_wiki_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_slug TEXT NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
    slug TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'General',
    sort_order INTEGER NOT NULL DEFAULT 100,
    updated_by TEXT NOT NULL DEFAULT 'system',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(project_slug, slug)
  );
`);

// Safe migration: add project_grants_json column to invite_tokens if missing.
const inviteCols = db.prepare('PRAGMA table_info(invite_tokens)').all();
if (!inviteCols.some((c) => c.name === 'project_grants_json')) {
  db.exec("ALTER TABLE invite_tokens ADD COLUMN project_grants_json TEXT NOT NULL DEFAULT '[]'");
}

// Seed default client project (Salas Mobile Mechanic) on boot if not already present.
db.prepare(
  `INSERT OR IGNORE INTO portal_projects (slug, name, domain, umami_website_id, wiki_space_slug, plan_label)
   VALUES (
     'salas',
     'Salas Mobile Mechanic',
     'salasmobilemechanic.com',
     '816979c3-cfe7-4632-a9bb-50e8e639d09b',
     '',
     'Managed Website & Support'
   )`
).run();

// Seed starter portal wiki page for Salas if none exist yet.
const hasSalasWiki = db.prepare("SELECT COUNT(*) AS n FROM portal_wiki_pages WHERE project_slug = 'salas'").get().n > 0;
if (!hasSalasWiki) {
  db.prepare(
    `INSERT OR IGNORE INTO portal_wiki_pages (project_slug, slug, title, content, category, sort_order, updated_by)
     VALUES (
       'salas',
       'overview',
       'Project Overview',
       '# Salas Mobile Mechanic\n\nWelcome to your project wiki inside the Brivoson Client Portal.\n\n## Key Links\n\n- **Live Website:** https://salasmobilemechanic.com\n- **Service Request Admin:** https://salasmobilemechanic.com/admin\n- **Support Contact:** phil@brivoson.com\n\n## What Lives Here\n\nUse this space for website documentation, service-area notes, onboarding guides, and upcoming roadmap items.\n',
       'General',
       10,
       'system'
     )`
  ).run();
}

// Seed default internal Brivoson admin wiki space on first boot.
const hasSpaces = db.prepare('SELECT COUNT(*) AS n FROM wiki_spaces').get().n > 0;
if (!hasSpaces) {
  db.prepare(
    `INSERT OR IGNORE INTO wiki_spaces (slug, name, description, is_admin_only)
     VALUES ('brivoson', 'Brivoson Internal', 'Internal company documentation, runbooks, and operations (administrators only).', 1)`
  ).run();
  db.prepare(
    `INSERT OR IGNORE INTO wiki_pages (space_slug, slug, title, content, category, sort_order, updated_by)
     VALUES (
       'brivoson',
       'welcome',
       'Welcome to the Brivoson Wiki',
       '# Brivoson Internal Wiki\n\nThis is the central knowledge base for Brivoson.\n\n## How Spaces & Permissions Work\n\n- **Administrators** have full read and write access to all wiki spaces, including internal spaces like \`/wiki/brivoson\`.\n- **Client Spaces** (for example, \`/wiki/salas\`) group pages for a specific customer.\n- From the **Account → Admin** panel, admins can:\n  - Create new spaces and pages\n  - Assign entire spaces or individual pages to users with **Read** or **Write** access\n  - Generate one-click **Customer Invite Links** that register the customer and grant their assigned wikis automatically\n',
       'General',
       10,
       'system'
     )`
  ).run();
}

module.exports = { db, DATA_DIR, DB_PATH };

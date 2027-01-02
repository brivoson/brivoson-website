const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.BRIVOSON_DB_PATH || path.join(DATA_DIR, 'brivoson.db');
const WIKI_FILES_DIR = process.env.BRIVOSON_WIKI_FILES_DIR || path.join(DATA_DIR, 'wiki-files');
const TASK_FILES_DIR = process.env.BRIVOSON_TASK_FILES_DIR || path.join(DATA_DIR, 'task-files');
const DOCUMENTS_DIR = process.env.BRIVOSON_DOCUMENTS_DIR || path.join(DATA_DIR, 'documents');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
fs.mkdirSync(WIKI_FILES_DIR, { recursive: true });
fs.mkdirSync(TASK_FILES_DIR, { recursive: true });
fs.mkdirSync(DOCUMENTS_DIR, { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL DEFAULT '',
    email_verified INTEGER NOT NULL DEFAULT 0,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'customer',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS oauth_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_sub TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT '',
    email_verified INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(provider, provider_sub)
  );
  CREATE INDEX IF NOT EXISTS idx_oauth_identities_user_id ON oauth_identities(user_id);

  CREATE TABLE IF NOT EXISTS user_app_grants (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_slug TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, app_slug)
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
    project_grants_json TEXT NOT NULL DEFAULT '[]',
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
    is_admin_only INTEGER NOT NULL DEFAULT 1,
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

  CREATE TABLE IF NOT EXISTS wiki_page_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'upload',
    label TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    storage_name TEXT NOT NULL DEFAULT '',
    mime_type TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT NOT NULL DEFAULT 'system',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_wiki_page_files_page_id ON wiki_page_files(page_id);

  DROP TABLE IF EXISTS wiki_space_permissions;
  DROP TABLE IF EXISTS wiki_page_permissions;

  CREATE TABLE IF NOT EXISTS portal_projects (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '',
    umami_website_id TEXT NOT NULL DEFAULT '',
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

  CREATE TABLE IF NOT EXISTS groups (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    is_system INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS group_permissions (
    group_slug TEXT NOT NULL REFERENCES groups(slug) ON DELETE CASCADE,
    permission TEXT NOT NULL,
    PRIMARY KEY (group_slug, permission)
  );

  CREATE TABLE IF NOT EXISTS user_groups (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_slug TEXT NOT NULL REFERENCES groups(slug) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, group_slug)
  );

  CREATE TABLE IF NOT EXISTS api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL CHECK (kind IN ('personal', 'project')),
    name TEXT NOT NULL,
    token_prefix TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    project_slug TEXT REFERENCES portal_projects(slug) ON DELETE CASCADE,
    scopes_json TEXT NOT NULL DEFAULT '[]',
    allowed_origins_json TEXT NOT NULL DEFAULT '[]',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT,
    last_used_at TEXT,
    last_used_ip TEXT NOT NULL DEFAULT '',
    revoked_at TEXT,
    rotated_from_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
  CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id ON api_tokens(user_id);
  CREATE INDEX IF NOT EXISTS idx_api_tokens_project_slug ON api_tokens(project_slug);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_username TEXT NOT NULL DEFAULT '',
    actor_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);

  -- Unified Tasks module (replaces standalone task.brivoson.com)
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_key TEXT NOT NULL UNIQUE,
    project_slug TEXT NOT NULL DEFAULT 'brivoson',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'task' CHECK (type IN ('task', 'bug', 'feature', 'work_request')),
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('backlog', 'todo', 'in_progress', 'in_review', 'done')),
    priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
    assignee TEXT NOT NULL DEFAULT '',
    due_date TEXT NOT NULL DEFAULT '',
    labels_json TEXT NOT NULL DEFAULT '[]',
    client_visible INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL DEFAULT 'system',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tasks_project_status ON tasks(project_slug, status);

  CREATE TABLE IF NOT EXISTS task_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    author TEXT NOT NULL DEFAULT 'system',
    body TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment', 'ai_instruction')),
    client_visible INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_task_notes_task_id ON task_notes(task_id);

  CREATE TABLE IF NOT EXISTS task_attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    note_id INTEGER REFERENCES task_notes(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT 'file' CHECK (kind IN ('file', 'report', 'deliverable', 'contract')),
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL DEFAULT '',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL DEFAULT '',
    client_visible INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT NOT NULL DEFAULT 'system',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_task_attachments_task_id ON task_attachments(task_id);
  CREATE INDEX IF NOT EXISTS idx_task_attachments_note_id ON task_attachments(note_id);

  CREATE TABLE IF NOT EXISTS task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    actor TEXT NOT NULL DEFAULT 'system',
    action TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_task_events_task_id ON task_events(task_id);

  -- Encrypted LLM provider keys (AES-256-GCM ciphertext, write-only via API)
  CREATE TABLE IF NOT EXISTS provider_secrets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    provider TEXT NOT NULL CHECK (provider IN ('openrouter', 'openai', 'anthropic', 'gemini')),
    encrypted_key TEXT NOT NULL,
    key_hint TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    expires_at TEXT NOT NULL DEFAULT '',
    spend_limit_usd REAL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Outbound external third-party API secrets (AES-256-GCM ciphertext, write-only via UI)
  CREATE TABLE IF NOT EXISTS external_secrets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    service TEXT NOT NULL,
    project_slug TEXT REFERENCES portal_projects(slug) ON DELETE SET NULL,
    environment TEXT NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'sandbox', 'staging', 'development')),
    metadata_json TEXT NOT NULL DEFAULT '{}',
    encrypted_secret TEXT NOT NULL,
    secret_hint TEXT NOT NULL DEFAULT '',
    expires_at TEXT,
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    last_rotated_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_external_secrets_service ON external_secrets(service);
  CREATE INDEX IF NOT EXISTS idx_external_secrets_project_slug ON external_secrets(project_slug);

  -- Customer Chatbot Accounts (1-to-1 per portal_project: tier, 5x credit balance, billing status, customer notes)
  CREATE TABLE IF NOT EXISTS chatbot_accounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_slug TEXT NOT NULL UNIQUE REFERENCES portal_projects(slug) ON DELETE CASCADE,
    tier TEXT NOT NULL DEFAULT 'pro' CHECK (tier IN ('starter', 'pro', 'business', 'scale', 'custom')),
    billing_status TEXT NOT NULL DEFAULT 'active' CHECK (billing_status IN ('active', 'past_due', 'paused', 'suspended')),
    default_provider_secret_id INTEGER REFERENCES provider_secrets(id) ON DELETE SET NULL,
    markup_multiplier REAL NOT NULL DEFAULT 5.0,
    monthly_credit_allowance INTEGER NOT NULL DEFAULT 10000,
    monthly_credits_used INTEGER NOT NULL DEFAULT 0,
    topup_credits_balance INTEGER NOT NULL DEFAULT 0,
    overage_policy TEXT NOT NULL DEFAULT 'use_topup_then_stop' CHECK (overage_policy IN ('use_topup_then_stop', 'fallback_model', 'hard_stop')),
    fallback_model_id TEXT NOT NULL DEFAULT 'google/gemini-2.5-flash-lite',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Immutable AI credit ledger (monthly resets, usage debits, top-ups, admin adjustments)
  CREATE TABLE IF NOT EXISTS chatbot_credit_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_slug TEXT NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
    chatbot_id INTEGER REFERENCES chatbots(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('monthly_reset', 'usage_debit', 'topup_purchase', 'admin_adjustment')),
    delta_credits INTEGER NOT NULL,
    bucket TEXT NOT NULL DEFAULT 'monthly' CHECK (bucket IN ('monthly', 'topup')),
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_chatbot_ledger_project ON chatbot_credit_ledger(project_slug, id);

  -- Customer Website Chatbot Service (one or more bots per portal_project)
  CREATE TABLE IF NOT EXISTS chatbots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_slug TEXT NOT NULL REFERENCES portal_projects(slug) ON DELETE CASCADE,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    provider_secret_id INTEGER REFERENCES provider_secrets(id) ON DELETE SET NULL,
    model_id TEXT NOT NULL DEFAULT 'google/gemini-2.5-flash',
    system_prompt TEXT NOT NULL DEFAULT 'You are a helpful customer support assistant.',
    include_project_wiki INTEGER NOT NULL DEFAULT 1,
    monthly_message_limit INTEGER NOT NULL DEFAULT 2000,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_chatbots_project_slug ON chatbots(project_slug);

  -- Per-bot custom skills (e.g. tekmetric, lead_capture) with encrypted credential JSON
  CREATE TABLE IF NOT EXISTS chatbot_skills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chatbot_id INTEGER NOT NULL REFERENCES chatbots(id) ON DELETE CASCADE,
    skill_key TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    encrypted_config TEXT NOT NULL DEFAULT '',
    config_summary_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(chatbot_id, skill_key)
  );

  CREATE TABLE IF NOT EXISTS chatbot_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    public_id TEXT NOT NULL UNIQUE,
    chatbot_id INTEGER NOT NULL REFERENCES chatbots(id) ON DELETE CASCADE,
    visitor_ip TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS chatbot_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES chatbot_conversations(id) ON DELETE CASCADE,
    chatbot_id INTEGER NOT NULL REFERENCES chatbots(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
    content TEXT NOT NULL,
    model_id TEXT NOT NULL DEFAULT '',
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    provider_cost_usd REAL NOT NULL DEFAULT 0,
    credits_charged INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_chatbot_messages_conv ON chatbot_messages(conversation_id, id);
  CREATE INDEX IF NOT EXISTS idx_chatbot_messages_bot_created ON chatbot_messages(chatbot_id, created_at);

  CREATE TABLE IF NOT EXISTS chatbot_leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chatbot_id INTEGER NOT NULL REFERENCES chatbots(id) ON DELETE CASCADE,
    project_slug TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    vehicle TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Native Documents & Digital Signatures (DocuSign replacement)
  CREATE TABLE IF NOT EXISTS documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    doc_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'completed', 'voided')),
    content_md TEXT NOT NULL DEFAULT '',
    content_sha256 TEXT NOT NULL DEFAULT '',
    source_wiki_file_id INTEGER,
    source_task_key TEXT NOT NULL DEFAULT '',
    final_pdf_storage_name TEXT NOT NULL DEFAULT '',
    final_pdf_sha256 TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT 'system',
    sent_at TEXT,
    completed_at TEXT,
    voided_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);

  CREATE TABLE IF NOT EXISTS document_signers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    signer_key TEXT NOT NULL,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role_label TEXT NOT NULL DEFAULT '',
    sign_order INTEGER NOT NULL DEFAULT 1,
    token_hash TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'viewed', 'signed', 'declined')),
    signature_type TEXT NOT NULL DEFAULT '',
    signature_png_name TEXT NOT NULL DEFAULT '',
    signature_sha256 TEXT NOT NULL DEFAULT '',
    signed_name TEXT NOT NULL DEFAULT '',
    signed_at TEXT,
    signed_ip TEXT NOT NULL DEFAULT '',
    signed_ua TEXT NOT NULL DEFAULT '',
    consent_accepted INTEGER NOT NULL DEFAULT 0,
    viewed_at TEXT,
    decline_reason TEXT NOT NULL DEFAULT '',
    emailed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(document_id, signer_key)
  );
  CREATE INDEX IF NOT EXISTS idx_document_signers_doc_id ON document_signers(document_id);
  CREATE INDEX IF NOT EXISTS idx_document_signers_token_hash ON document_signers(token_hash);

  CREATE TABLE IF NOT EXISTS document_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    signer_id INTEGER REFERENCES document_signers(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL,
    actor TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_document_events_doc_id ON document_events(document_id);

  CREATE TABLE IF NOT EXISTS document_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    content_md TEXT NOT NULL DEFAULT '',
    edited_by TEXT NOT NULL DEFAULT 'system',
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(document_id, version_number)
  );
  CREATE INDEX IF NOT EXISTS idx_document_revisions_doc_id ON document_revisions(document_id);
`);

// Seed system RBAC groups and permissions idempotently.
const SYSTEM_GROUPS = [
  {
    slug: 'super_admin',
    name: 'Super Admin',
    description: 'Full platform ownership, infrastructure secrets, RBAC groups, and all admin capabilities.',
    permissions: [
      'wiki:read',
      'wiki:write',
      'tasks:read',
      'tasks:write',
      'documents:read',
      'documents:write',
      'chat:manage',
      'billing:read',
      'billing:write',
      'deploy:trigger',
      'tokens:manage_own',
      'tokens:manage_all',
      'tokens:manage_project',
      'users:manage',
      'groups:manage',
      'secrets:manage',
      'audit:read',
    ],
  },
  {
    slug: 'admin',
    name: 'Admin',
    description: 'Deploy all sites, manage projects, users, wiki, tasks, chatbots, and API tokens.',
    permissions: [
      'wiki:read',
      'wiki:write',
      'tasks:read',
      'tasks:write',
      'documents:read',
      'documents:write',
      'chat:manage',
      'billing:read',
      'billing:write',
      'deploy:trigger',
      'tokens:manage_own',
      'tokens:manage_all',
      'tokens:manage_project',
      'users:manage',
      'audit:read',
    ],
  },
  {
    slug: 'developer',
    name: 'Developer',
    description: 'Read/write internal wiki and tasks, and manage own personal API tokens.',
    permissions: ['wiki:read', 'wiki:write', 'tasks:read', 'tasks:write', 'tokens:manage_own'],
  },
  {
    slug: 'support',
    name: 'Support',
    description: 'Read internal wiki, manage tasks, and manage own personal API tokens.',
    permissions: ['wiki:read', 'tasks:read', 'tasks:write', 'tokens:manage_own'],
  },
  {
    slug: 'customer',
    name: 'Customer',
    description: 'Client portal access to assigned projects only.',
    permissions: [],
  },
];

const insGroup = db.prepare(
  'INSERT OR IGNORE INTO groups (slug, name, description, is_system) VALUES (?, ?, ?, 1)'
);
const insGroupPerm = db.prepare(
  'INSERT OR IGNORE INTO group_permissions (group_slug, permission) VALUES (?, ?)'
);
for (const g of SYSTEM_GROUPS) {
  insGroup.run(g.slug, g.name, g.description);
  for (const perm of g.permissions) {
    insGroupPerm.run(g.slug, perm);
  }
}

// Curated DB-backed catalog of active chatbot models (synced periodically with OpenRouter).
db.exec(`
  CREATE TABLE IF NOT EXISTS chatbot_models (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    model_id TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'openrouter',
    tier_tag TEXT NOT NULL DEFAULT 'sweet_spot',
    input_per_m REAL NOT NULL DEFAULT 0,
    output_per_m REAL NOT NULL DEFAULT 0,
    supports_tools INTEGER NOT NULL DEFAULT 1,
    supports_vision INTEGER NOT NULL DEFAULT 1,
    is_active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 50,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const SEED_CHATBOT_MODELS = [
  ['qwen/qwen3.7-flash', 'Qwen 3.7 Flash — Fast & Ultra-Cheap', 'openrouter', 'ultra_cheap', 0.03, 0.13, 1, 1, 10],
  ['openai/gpt-5-nano', 'OpenAI GPT-5 Nano — Fast & Ultra-Cheap', 'openrouter', 'ultra_cheap', 0.05, 0.4, 1, 1, 20],
  ['deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash — Ultra-Cheap Vision', 'openrouter', 'ultra_cheap', 0.05, 0.24, 1, 1, 30],
  ['mistralai/mistral-5-flash', 'Mistral 5 Flash — Fast Budget', 'openrouter', 'ultra_cheap', 0.084, 0.24, 1, 1, 40],
  ['anthropic/claude-haiku-5.5', 'Claude Haiku 5.5 — Best Value & Strict Rules', 'openrouter', 'sweet_spot', 0.1, 0.5, 1, 1, 50],
  ['openai/gpt-4o-mini', 'OpenAI GPT-4o-mini — Proven & Predictable', 'openrouter', 'sweet_spot', 0.15, 0.6, 1, 1, 60],
  ['openai/gpt-5-mini', 'OpenAI GPT-5 Mini — Strong Tools & Vision', 'openrouter', 'sweet_spot', 0.25, 2.0, 1, 1, 70],
  ['google/gemini-3.5-flash-lite', 'Gemini 3.5 Flash Lite — Fast Google Flash', 'openrouter', 'sweet_spot', 0.3, 2.5, 1, 1, 80],
  ['google/gemini-3.7-flash', 'Gemini 3.7 Flash — Step-Up Quality', 'openrouter', 'step_up', 0.75, 3.75, 1, 1, 90],
  ['openai/gpt-5.4-mini', 'OpenAI GPT-5.4 Mini — Step-Up Reasoning', 'openrouter', 'step_up', 0.75, 4.5, 1, 1, 100],
];
const insModel = db.prepare(
  `INSERT OR IGNORE INTO chatbot_models
    (model_id, label, provider, tier_tag, input_per_m, output_per_m, supports_tools, supports_vision, sort_order)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
);
for (const m of SEED_CHATBOT_MODELS) {
  insModel.run(...m);
}

// Backfill existing admin users who have no user_groups rows yet (first admin -> super_admin, others -> admin).
const adminsWithoutGroup = db
  .prepare(
    `SELECT u.id FROM users u
     WHERE u.role = 'admin'
       AND NOT EXISTS (SELECT 1 FROM user_groups ug WHERE ug.user_id = u.id)
     ORDER BY u.id ASC`
  )
  .all();
if (adminsWithoutGroup.length > 0) {
  const hasSuperAdmin =
    db.prepare("SELECT 1 FROM user_groups WHERE group_slug = 'super_admin' LIMIT 1").get() != null;
  const insUg = db.prepare('INSERT OR IGNORE INTO user_groups (user_id, group_slug) VALUES (?, ?)');
  adminsWithoutGroup.forEach((row, idx) => {
    const groupSlug = !hasSuperAdmin && idx === 0 ? 'super_admin' : 'admin';
    insUg.run(row.id, groupSlug);
  });
}

// Safe migrations for existing DBs.
const userCols = db.prepare('PRAGMA table_info(users)').all();
if (!userCols.some((c) => c.name === 'email_verified')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0');
}

const inviteCols = db.prepare('PRAGMA table_info(invite_tokens)').all();
if (!inviteCols.some((c) => c.name === 'project_grants_json')) {
  db.exec("ALTER TABLE invite_tokens ADD COLUMN project_grants_json TEXT NOT NULL DEFAULT '[]'");
}

const skillCols = db.prepare('PRAGMA table_info(chatbot_skills)').all();
if (!skillCols.some((c) => c.name === 'external_secret_id')) {
  db.exec('ALTER TABLE chatbot_skills ADD COLUMN external_secret_id INTEGER REFERENCES external_secrets(id) ON DELETE SET NULL');
}

const providerSecretCols = db.prepare('PRAGMA table_info(provider_secrets)').all();
if (!providerSecretCols.some((c) => c.name === 'notes')) {
  db.exec("ALTER TABLE provider_secrets ADD COLUMN notes TEXT NOT NULL DEFAULT ''");
}
if (!providerSecretCols.some((c) => c.name === 'expires_at')) {
  db.exec("ALTER TABLE provider_secrets ADD COLUMN expires_at TEXT NOT NULL DEFAULT ''");
}
if (!providerSecretCols.some((c) => c.name === 'spend_limit_usd')) {
  db.exec('ALTER TABLE provider_secrets ADD COLUMN spend_limit_usd REAL');
}

const chatbotMsgCols = db.prepare('PRAGMA table_info(chatbot_messages)').all();
if (!chatbotMsgCols.some((c) => c.name === 'model_id')) {
  db.exec("ALTER TABLE chatbot_messages ADD COLUMN model_id TEXT NOT NULL DEFAULT ''");
}
if (!chatbotMsgCols.some((c) => c.name === 'prompt_tokens')) {
  db.exec('ALTER TABLE chatbot_messages ADD COLUMN prompt_tokens INTEGER NOT NULL DEFAULT 0');
}
if (!chatbotMsgCols.some((c) => c.name === 'completion_tokens')) {
  db.exec('ALTER TABLE chatbot_messages ADD COLUMN completion_tokens INTEGER NOT NULL DEFAULT 0');
}
if (!chatbotMsgCols.some((c) => c.name === 'provider_cost_usd')) {
  db.exec('ALTER TABLE chatbot_messages ADD COLUMN provider_cost_usd REAL NOT NULL DEFAULT 0');
}
if (!chatbotMsgCols.some((c) => c.name === 'credits_charged')) {
  db.exec('ALTER TABLE chatbot_messages ADD COLUMN credits_charged INTEGER NOT NULL DEFAULT 0');
}

const taskCols = db.prepare('PRAGMA table_info(tasks)').all();
if (!taskCols.some((c) => c.name === 'epic_key')) {
  db.exec("ALTER TABLE tasks ADD COLUMN epic_key TEXT NOT NULL DEFAULT ''");
}
if (!taskCols.some((c) => c.name === 'estimate_hours')) {
  db.exec('ALTER TABLE tasks ADD COLUMN estimate_hours REAL');
}
if (!taskCols.some((c) => c.name === 'quote_cents')) {
  db.exec('ALTER TABLE tasks ADD COLUMN quote_cents INTEGER');
}
if (!taskCols.some((c) => c.name === 'approval_state')) {
  db.exec("ALTER TABLE tasks ADD COLUMN approval_state TEXT NOT NULL DEFAULT 'none'");
}
if (!taskCols.some((c) => c.name === 'source')) {
  db.exec("ALTER TABLE tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'staff'");
}
if (!taskCols.some((c) => c.name === 'closed_at')) {
  db.exec('ALTER TABLE tasks ADD COLUMN closed_at TEXT');
}

const docCols = db.prepare('PRAGMA table_info(documents)').all();
if (!docCols.some((c) => c.name === 'task_attachment_id')) {
  db.exec('ALTER TABLE documents ADD COLUMN task_attachment_id INTEGER');
}
if (!docCols.some((c) => c.name === 'is_template')) {
  db.exec('ALTER TABLE documents ADD COLUMN is_template INTEGER NOT NULL DEFAULT 0');
}
if (!docCols.some((c) => c.name === 'allow_signer_edits')) {
  db.exec('ALTER TABLE documents ADD COLUMN allow_signer_edits INTEGER NOT NULL DEFAULT 1');
}
if (!docCols.some((c) => c.name === 'expires_at')) {
  db.exec('ALTER TABLE documents ADD COLUMN expires_at TEXT');
}
if (!docCols.some((c) => c.name === 'last_reminded_at')) {
  db.exec('ALTER TABLE documents ADD COLUMN last_reminded_at TEXT');
}
if (!docCols.some((c) => c.name === 'client_visible')) {
  db.exec('ALTER TABLE documents ADD COLUMN client_visible INTEGER NOT NULL DEFAULT 1');
}
if (!docCols.some((c) => c.name === 'billing_total_cents')) {
  db.exec('ALTER TABLE documents ADD COLUMN billing_total_cents INTEGER NOT NULL DEFAULT 0');
}
if (!docCols.some((c) => c.name === 'billing_deposit_pct')) {
  db.exec('ALTER TABLE documents ADD COLUMN billing_deposit_pct INTEGER NOT NULL DEFAULT 50');
}
if (!docCols.some((c) => c.name === 'billing_monthly_cents')) {
  db.exec('ALTER TABLE documents ADD COLUMN billing_monthly_cents INTEGER NOT NULL DEFAULT 0');
}
if (!docCols.some((c) => c.name === 'billing_auto_invoice')) {
  db.exec('ALTER TABLE documents ADD COLUMN billing_auto_invoice INTEGER NOT NULL DEFAULT 0');
}
if (!docCols.some((c) => c.name === 'stub_values_json')) {
  db.exec("ALTER TABLE documents ADD COLUMN stub_values_json TEXT NOT NULL DEFAULT '{}'");
}

db.exec(`
  CREATE TABLE IF NOT EXISTS document_line_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    parent_id INTEGER REFERENCES document_line_comments(id) ON DELETE CASCADE,
    section_index INTEGER NOT NULL DEFAULT 0,
    line_excerpt TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL DEFAULT 'client',
    body TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_doc_line_comments_doc ON document_line_comments(document_id);

  CREATE TABLE IF NOT EXISTS document_invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    project_slug TEXT NOT NULL DEFAULT '',
    stripe_invoice_id TEXT NOT NULL,
    invoice_number TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    amount_cents INTEGER NOT NULL DEFAULT 0,
    billing_kind TEXT NOT NULL DEFAULT 'deposit' CHECK (billing_kind IN ('deposit', 'balance', 'full', 'monthly')),
    status TEXT NOT NULL DEFAULT 'open',
    hosted_invoice_url TEXT NOT NULL DEFAULT '',
    invoice_pdf TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_doc_invoices_doc ON document_invoices(document_id);
`);
const commentCols = db.prepare('PRAGMA table_info(document_line_comments)').all();
if (!commentCols.some((c) => c.name === 'parent_id')) {
  db.exec('ALTER TABLE document_line_comments ADD COLUMN parent_id INTEGER REFERENCES document_line_comments(id) ON DELETE CASCADE');
}
const docSignerCols = db.prepare('PRAGMA table_info(document_signers)').all();
if (!docSignerCols.some((c) => c.name === 'field_values_json')) {
  db.exec("ALTER TABLE document_signers ADD COLUMN field_values_json TEXT NOT NULL DEFAULT '{}'");
}

const chatbotAccCols = db.prepare('PRAGMA table_info(chatbot_accounts)').all();
if (!chatbotAccCols.some((c) => c.name === 'client_knowledge')) {
  db.exec("ALTER TABLE chatbot_accounts ADD COLUMN client_knowledge TEXT NOT NULL DEFAULT ''");
}

const chatbotCols = db.prepare('PRAGMA table_info(chatbots)').all();
if (!chatbotCols.some((c) => c.name === 'client_instructions')) {
  db.exec("ALTER TABLE chatbots ADD COLUMN client_instructions TEXT NOT NULL DEFAULT ''");
}

// Seed default client project (Salas Mobile Mechanic) and Brivoson platform project on boot if not already present.
db.prepare(
  `INSERT OR IGNORE INTO portal_projects (slug, name, domain, umami_website_id, plan_label)
   VALUES (
     'brivoson',
     'Brivoson',
     'brivoson.com',
     '',
     'Internal Platform'
   )`
).run();

db.prepare(
  `INSERT OR IGNORE INTO portal_projects (slug, name, domain, umami_website_id, plan_label)
   VALUES (
     'salas',
     'Salas Mobile Mechanic',
     'salasmobilemechanic.com',
     '816979c3-cfe7-4632-a9bb-50e8e639d09b',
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
       'Welcome to the Brivoson Internal Wiki',
       '# Brivoson Internal Wiki\n\nThis is the internal knowledge base for Brivoson administrators at \`/portal/admin/wiki\`.\n\n- Use **Internal Wiki** spaces here for company runbooks, onboarding checklists, and operations.\n- Client-facing documentation lives inside each client project in **Portal Admin** (\`/portal/admin\`).\n',
       'General',
       10,
       'system'
     )`
  ).run();
}

// Seed Brivoson LLC company documentation page in the internal brivoson space if not yet present.
const hasBrivosonSpace = db.prepare("SELECT 1 FROM wiki_spaces WHERE slug = 'brivoson'").get();
if (hasBrivosonSpace) {
  db.prepare(
    `INSERT OR IGNORE INTO wiki_pages (space_slug, slug, title, content, category, sort_order, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'brivoson',
    'brivoson-llc',
    'Brivoson LLC',
    [
      '# Brivoson LLC',
      '',
      'Central record for **Brivoson LLC** formation, legal filings, tax IDs, and key company documents.',
      '',
      '## Entity Details',
      '',
      '| Field | Value |',
      '| --- | --- |',
      '| Legal Name | Brivoson LLC |',
      '| Entity Type | Texas Domestic Limited Liability Company (Member-Managed) |',
      '| State of Formation | Texas |',
      '| Formation Status | Approved by Texas Secretary of State (Dec 14, 2026) |',
      '| Managing Member | Phillip Breedlove |',
      '| Registered Agent | Northwest Registered Agent LLC |',
      '| Registered Office | 5900 Balcones Drive, Ste 100, Austin, TX 78731 |',
      '| Business Category | Professional, Scientific, and Technical Services |',
      '| Primary Email | phil@brivoson.com |',
      '',
      '## Key Documents & Checklist',
      '',
      'Upload PDFs directly in the **Files & Links** section below, or link canonical copies stored in Google Drive (`phil@brivoson.com`). Use **Insert Link** while editing to embed Markdown links here.',
      '',
      '- [x] Texas Certificate of Formation (Form 205) — Approved Dec 14, 2026 *(attach stamped PDF below)*',
      '- [ ] Operating Agreement — Ready in Northwest Registered Agent account *(download, sign, and attach)*',
      '- [ ] IRS EIN Confirmation Letter (CP 575)',
      '- [ ] Business Bank Account Documentation',
      '- [ ] Google Drive Canonical Archive (`Brivoson LLC/`)',
      '',
      '## Notes',
      '',
      '- Filed via Northwest Registered Agent (Order `#33GB477`, Dec 13, 2026; approved Dec 14, 2026).',
      '- Keep off-site backups of all irreplaceable legal and tax PDFs in Google Drive (`phil@brivoson.com`).',
      '',
    ].join('\n'),
    'Business & Legal',
    20,
    'system'
  );
}

module.exports = { db, DATA_DIR, DB_PATH, WIKI_FILES_DIR, TASK_FILES_DIR, DOCUMENTS_DIR };

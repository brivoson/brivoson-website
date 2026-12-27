const { db } = require('./db');
const { encryptSecret, decryptSecret, maskKeyHint } = require('./cryptoSecrets');

const EXTERNAL_SERVICE_CATALOG = [
  {
    key: 'meta_facebook',
    label: 'Facebook / Meta Graph API',
    secretLabel: 'System User Access Token',
    secretPlaceholder: 'EAA… (stored encrypted at rest)',
    rotationGuide: 'Meta Business Settings → System Users → Generate New Token',
    metadataFields: [
      { key: 'page_id', label: 'Meta Page ID', placeholder: 'e.g. 1584567291401355' },
      { key: 'page_url', label: 'Facebook Page URL', placeholder: 'https://www.facebook.com/brivoson' },
      { key: 'app_name', label: 'Meta App Name', placeholder: 'e.g. Brivoson Page Agent' },
    ],
  },
  {
    key: 'tekmetric',
    label: 'Tekmetric Shop API',
    secretLabel: 'OAuth Client Secret',
    secretPlaceholder: 'Tekmetric Client Secret (encrypted at rest)',
    rotationGuide: 'Tekmetric Integrations / Developer Portal → Regenerate Client Secret',
    metadataFields: [
      { key: 'base_url', label: 'API Base URL', placeholder: 'https://shop.tekmetric.com', defaultValue: 'https://shop.tekmetric.com' },
      { key: 'shop_id', label: 'Shop ID', placeholder: 'e.g. 1234' },
      { key: 'client_id', label: 'OAuth Client ID', placeholder: 'Tekmetric Client ID' },
    ],
  },
  {
    key: 'stripe',
    label: 'Stripe',
    secretLabel: 'Secret Key (sk_live_… / sk_test_…)',
    secretPlaceholder: 'sk_live_…',
    rotationGuide: 'Stripe Dashboard → Developers → API Keys → Roll key',
    metadataFields: [
      { key: 'account_label', label: 'Account / Mode Note', placeholder: 'e.g. Brivoson Live' },
    ],
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    secretLabel: 'API Key',
    secretPlaceholder: 'sk-or-v1-…',
    rotationGuide: 'OpenRouter Dashboard → Keys',
    metadataFields: [],
  },
  {
    key: 'openai',
    label: 'OpenAI',
    secretLabel: 'API Key',
    secretPlaceholder: 'sk-…',
    rotationGuide: 'OpenAI Platform → API Keys',
    metadataFields: [],
  },
  {
    key: 'anthropic',
    label: 'Anthropic',
    secretLabel: 'API Key',
    secretPlaceholder: 'sk-ant-…',
    rotationGuide: 'Anthropic Console → API Keys',
    metadataFields: [],
  },
  {
    key: 'gemini',
    label: 'Google Gemini / AI Studio',
    secretLabel: 'API Key',
    secretPlaceholder: 'AIza…',
    rotationGuide: 'Google AI Studio → API Keys',
    metadataFields: [],
  },
  {
    key: 'custom',
    label: 'Custom External Service',
    secretLabel: 'API Key / Secret',
    secretPlaceholder: 'Secret value (encrypted at rest)',
    rotationGuide: 'Regenerate at external provider and paste the new key here',
    metadataFields: [
      { key: 'endpoint_url', label: 'Base URL (optional)', placeholder: 'https://api.example.com' },
      { key: 'identifier', label: 'Account / Client ID (optional)', placeholder: 'Non-secret ID or username' },
    ],
  },
];

const EXTERNAL_SERVICE_KEYS = new Set(EXTERNAL_SERVICE_CATALOG.map((s) => s.key));
const VALID_ENVIRONMENTS = new Set(['production', 'sandbox', 'staging', 'development']);

const rotationListeners = [];

function onExternalSecretRotated(fn) {
  if (typeof fn === 'function') rotationListeners.push(fn);
}

function parseJsonObject(raw) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeMetadata(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const clean = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = String(k || '').trim().slice(0, 64);
    if (!key) continue;
    const val = String(v ?? '').trim().slice(0, 500);
    if (val !== '') clean[key] = val;
  }
  return clean;
}

function normalizeExpiresAt(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  // Accept YYYY-MM-DD or full ISO / SQLite UTC timestamps
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return `${s} 23:59:59`;
  }
  const ms = Date.parse(s.includes('T') ? s : s.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

function computeSecretStatus(row) {
  if (!row.expires_at) return 'active';
  const expMs = Date.parse(row.expires_at.replace(' ', 'T') + 'Z');
  if (!Number.isFinite(expMs)) return 'active';
  const now = Date.now();
  if (expMs <= now) return 'expired';
  if (expMs - now <= 14 * 24 * 60 * 60 * 1000) return 'expiring';
  return 'active';
}

function formatExternalSecretRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    service: row.service,
    project_slug: row.project_slug || null,
    project_name: row.project_name || null,
    environment: row.environment || 'production',
    metadata: parseJsonObject(row.metadata_json),
    secret_hint: row.secret_hint || '••••',
    expires_at: row.expires_at || null,
    notes: row.notes || '',
    created_by: row.created_by || null,
    created_by_username: row.created_by_username || null,
    updated_by: row.updated_by || null,
    updated_by_username: row.updated_by_username || null,
    last_rotated_at: row.last_rotated_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    status: computeSecretStatus(row),
  };
}

const BASE_SELECT = `
  SELECT s.*,
         p.name AS project_name,
         c.username AS created_by_username,
         u.username AS updated_by_username
  FROM external_secrets s
  LEFT JOIN portal_projects p ON p.slug = s.project_slug
  LEFT JOIN users c ON c.id = s.created_by
  LEFT JOIN users u ON u.id = s.updated_by
`;

function getExternalSecretRecordById(id) {
  const row = db.prepare(`${BASE_SELECT} WHERE s.id = ?`).get(id);
  return formatExternalSecretRow(row);
}

function listExternalSecrets({ service = null, projectSlug = null } = {}) {
  const clauses = [];
  const params = [];
  if (service) {
    clauses.push('s.service = ?');
    params.push(service);
  }
  if (projectSlug) {
    clauses.push('s.project_slug = ?');
    params.push(projectSlug);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`${BASE_SELECT} ${where} ORDER BY s.service ASC, s.name COLLATE NOCASE ASC, s.id DESC`)
    .all(...params);
  return rows.map(formatExternalSecretRow);
}

function createExternalSecret({
  name,
  service,
  projectSlug = null,
  environment = 'production',
  metadata = {},
  secretValue,
  expiresAt = null,
  notes = '',
  actorUserId = null,
}) {
  const cleanName = String(name || '').trim();
  const cleanSecret = String(secretValue || '').trim();
  const encrypted = encryptSecret(cleanSecret);
  const hint = maskKeyHint(cleanSecret);
  const cleanMeta = sanitizeMetadata(metadata);
  const normExp = normalizeExpiresAt(expiresAt);

  const info = db
    .prepare(
      `INSERT INTO external_secrets
        (name, service, project_slug, environment, metadata_json, encrypted_secret, secret_hint, expires_at, notes, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cleanName,
      service,
      projectSlug || null,
      environment,
      JSON.stringify(cleanMeta),
      encrypted,
      hint,
      normExp,
      String(notes || '').trim(),
      actorUserId,
      actorUserId
    );

  return getExternalSecretRecordById(info.lastInsertRowid);
}

function updateExternalSecretMetadata(
  id,
  { name, service, projectSlug, environment, metadata, expiresAt, notes, actorUserId = null } = {}
) {
  const existing = db.prepare('SELECT * FROM external_secrets WHERE id = ?').get(id);
  if (!existing) return null;

  const nextName = name !== undefined ? String(name || '').trim() || existing.name : existing.name;
  const nextService = service !== undefined ? service : existing.service;
  const nextProject = projectSlug !== undefined ? projectSlug || null : existing.project_slug;
  const nextEnv = environment !== undefined ? environment : existing.environment;
  const nextMeta = metadata !== undefined ? JSON.stringify(sanitizeMetadata(metadata)) : existing.metadata_json;
  const nextExp = expiresAt !== undefined ? normalizeExpiresAt(expiresAt) : existing.expires_at;
  const nextNotes = notes !== undefined ? String(notes || '').trim() : existing.notes;

  db.prepare(
    `UPDATE external_secrets
     SET name = ?, service = ?, project_slug = ?, environment = ?, metadata_json = ?,
         expires_at = ?, notes = ?, updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(nextName, nextService, nextProject, nextEnv, nextMeta, nextExp, nextNotes, actorUserId, id);

  const updated = getExternalSecretRecordById(id);
  for (const fn of rotationListeners) {
    try {
      fn(updated);
    } catch {
      // ignore listener errors
    }
  }
  return updated;
}

function rotateExternalSecret(id, { secretValue, expiresAt, notes, actorUserId = null } = {}) {
  const existing = db.prepare('SELECT * FROM external_secrets WHERE id = ?').get(id);
  if (!existing) return null;

  const cleanSecret = String(secretValue || '').trim();
  const encrypted = encryptSecret(cleanSecret);
  const hint = maskKeyHint(cleanSecret);
  const nextExp = expiresAt !== undefined ? normalizeExpiresAt(expiresAt) : existing.expires_at;
  const nextNotes = notes !== undefined ? String(notes || '').trim() : existing.notes;

  db.prepare(
    `UPDATE external_secrets
     SET encrypted_secret = ?, secret_hint = ?, expires_at = ?, notes = ?,
         updated_by = ?, last_rotated_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(encrypted, hint, nextExp, nextNotes, actorUserId, id);

  const updated = getExternalSecretRecordById(id);
  for (const fn of rotationListeners) {
    try {
      fn(updated);
    } catch {
      // ignore listener errors
    }
  }
  return updated;
}

function deleteExternalSecret(id) {
  const existing = getExternalSecretRecordById(id);
  if (!existing) return null;
  db.prepare('DELETE FROM external_secrets WHERE id = ?').run(id);
  for (const fn of rotationListeners) {
    try {
      fn(existing);
    } catch {
      // ignore listener errors
    }
  }
  return existing;
}

// SERVER-SIDE ONLY — never expose decrypted secret values over HTTP responses.
function getDecryptedExternalSecretById(id) {
  const row = db.prepare(`${BASE_SELECT} WHERE s.id = ?`).get(id);
  if (!row) return null;
  return {
    ...formatExternalSecretRow(row),
    secret: decryptSecret(row.encrypted_secret),
  };
}

// SERVER-SIDE ONLY — lookup active secret by service (+ optional projectSlug & environment).
function getDecryptedExternalSecret({ service, projectSlug = null, environment = 'production' } = {}) {
  const row = projectSlug
    ? db
        .prepare(
          `${BASE_SELECT}
           WHERE s.service = ? AND s.project_slug = ? AND s.environment = ?
           ORDER BY s.updated_at DESC, s.id DESC LIMIT 1`
        )
        .get(service, projectSlug, environment)
    : db
        .prepare(
          `${BASE_SELECT}
           WHERE s.service = ? AND s.project_slug IS NULL AND s.environment = ?
           ORDER BY s.updated_at DESC, s.id DESC LIMIT 1`
        )
        .get(service, environment);
  if (!row) return null;
  return {
    ...formatExternalSecretRow(row),
    secret: decryptSecret(row.encrypted_secret),
  };
}

module.exports = {
  EXTERNAL_SERVICE_CATALOG,
  EXTERNAL_SERVICE_KEYS,
  VALID_ENVIRONMENTS,
  onExternalSecretRotated,
  getExternalSecretRecordById,
  listExternalSecrets,
  createExternalSecret,
  updateExternalSecretMetadata,
  rotateExternalSecret,
  deleteExternalSecret,
  getDecryptedExternalSecretById,
  getDecryptedExternalSecret,
};

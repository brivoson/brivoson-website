const crypto = require('crypto');
const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { logAudit } = require('../lib/tokens');
const { encryptSecret, decryptSecret, maskKeyHint } = require('../lib/cryptoSecrets');
const { listExternalSecrets } = require('../lib/externalSecrets');
const { SKILL_CATALOG, SKILL_BY_KEY, summarizeSkillConfig } = require('../lib/chatbotSkills');
const { runChatbotTurn } = require('../lib/chatbotRunner');

const VALID_PROVIDERS = ['openrouter', 'openai', 'anthropic', 'gemini'];

function slugify(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function hydrateChatbot(bot) {
  if (!bot) return null;
  const skillRows = db
    .prepare(
      `SELECT cs.skill_key, cs.enabled, cs.config_summary_json, cs.external_secret_id, cs.updated_at,
              es.name AS external_secret_name, es.secret_hint AS external_secret_hint
       FROM chatbot_skills cs
       LEFT JOIN external_secrets es ON es.id = cs.external_secret_id
       WHERE cs.chatbot_id = ?`
    )
    .all(bot.id);
  const skills = {};
  for (const r of skillRows) {
    let summary = {};
    try {
      summary = JSON.parse(r.config_summary_json || '{}');
    } catch {
      summary = {};
    }
    skills[r.skill_key] = {
      enabled: Boolean(r.enabled),
      config: summary,
      external_secret_id: r.external_secret_id || null,
      external_secret_name: r.external_secret_name || null,
      external_secret_hint: r.external_secret_hint || null,
      updated_at: r.updated_at,
    };
  }
  const monthUsage = db
    .prepare(
      `SELECT COUNT(*) AS n FROM chatbot_messages
       WHERE chatbot_id = ? AND role = 'user' AND created_at >= datetime('now', 'start of month')`
    )
    .get(bot.id).n;

  return {
    ...bot,
    include_project_wiki: Boolean(bot.include_project_wiki),
    enabled: Boolean(bot.enabled),
    month_messages_used: monthUsage,
    skills,
  };
}

function createAdminChatbotsRouter(cfg = {}) {
  const router = express.Router();
  const fetchFn = cfg.fetchImpl || fetch;

  router.use(requireAuth, requirePermission('chat:manage'));

  // GET /api/portal/admin/chatbots/meta
  router.get('/meta', (_req, res) => {
    const projects = db.prepare('SELECT slug, name, domain FROM portal_projects ORDER BY name COLLATE NOCASE').all();
    const providers = db
      .prepare('SELECT id, label, provider, key_hint, created_at, updated_at FROM provider_secrets ORDER BY label COLLATE NOCASE')
      .all();
    res.json({
      projects,
      providers,
      externalSecrets: listExternalSecrets(),
      providerTypes: VALID_PROVIDERS,
      skillCatalog: SKILL_CATALOG.map((s) => ({
        key: s.key,
        name: s.name,
        description: s.description,
        fields: s.fields,
      })),
    });
  });

  // --- Encrypted LLM Provider Keys ---
  router.get('/providers', (_req, res) => {
    res.json(
      db
        .prepare('SELECT id, label, provider, key_hint, created_at, updated_at FROM provider_secrets ORDER BY label COLLATE NOCASE')
        .all()
    );
  });

  router.post('/providers', (req, res) => {
    const { label = '', provider = 'openrouter', api_key = '' } = req.body || {};
    const cleanLabel = String(label || '').trim();
    const cleanKey = String(api_key || '').trim();
    if (!cleanLabel) return res.status(400).json({ error: 'label is required' });
    if (!VALID_PROVIDERS.includes(provider)) return res.status(400).json({ error: `invalid provider: ${provider}` });
    if (!cleanKey || cleanKey.length < 8) return res.status(400).json({ error: 'valid api_key is required' });

    const encrypted = encryptSecret(cleanKey);
    const hint = maskKeyHint(cleanKey);
    const info = db
      .prepare('INSERT INTO provider_secrets (label, provider, encrypted_key, key_hint, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(cleanLabel, provider, encrypted, hint, req.user.id);

    logAudit(req, {
      action: 'provider_secret.create',
      targetType: 'provider_secret',
      targetId: String(info.lastInsertRowid),
      details: { label: cleanLabel, provider },
    });

    res.status(201).json(
      db.prepare('SELECT id, label, provider, key_hint, created_at, updated_at FROM provider_secrets WHERE id = ?').get(info.lastInsertRowid)
    );
  });

  router.delete('/providers/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid provider id' });
    const row = db.prepare('SELECT id, label, provider FROM provider_secrets WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'provider secret not found' });
    db.prepare('DELETE FROM provider_secrets WHERE id = ?').run(id);
    logAudit(req, {
      action: 'provider_secret.delete',
      targetType: 'provider_secret',
      targetId: String(id),
      details: { label: row.label, provider: row.provider },
    });
    res.status(204).end();
  });

  // --- Customer Chatbots ---
  router.get('/', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT b.*, p.name AS project_name, p.domain AS project_domain, ps.label AS provider_label, ps.provider AS provider_type
         FROM chatbots b
         JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         ORDER BY p.name COLLATE NOCASE, b.name COLLATE NOCASE`
      )
      .all();
    res.json(rows.map(hydrateChatbot));
  });

  router.post('/', (req, res) => {
    const {
      project_slug = '',
      slug: rawSlug = '',
      name = '',
      provider_secret_id = null,
      model_id = 'google/gemini-2.5-flash',
      system_prompt = 'You are a helpful customer support assistant.',
      include_project_wiki = true,
      monthly_message_limit = 2000,
      enabled = true,
    } = req.body || {};

    const cleanName = String(name || '').trim();
    const project = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(String(project_slug || '').trim());
    if (!project) return res.status(404).json({ error: 'project not found' });
    if (!cleanName) return res.status(400).json({ error: 'chatbot name is required' });

    const slug = slugify(rawSlug || `${project.slug}-${cleanName}`);
    if (!slug) return res.status(400).json({ error: 'valid slug is required' });
    if (db.prepare('SELECT 1 FROM chatbots WHERE slug = ?').get(slug)) {
      return res.status(409).json({ error: `chatbot slug "${slug}" already exists` });
    }

    const secretId = provider_secret_id ? Number(provider_secret_id) : null;
    if (secretId && !db.prepare('SELECT 1 FROM provider_secrets WHERE id = ?').get(secretId)) {
      return res.status(400).json({ error: 'selected provider secret not found' });
    }

    const info = db
      .prepare(
        `INSERT INTO chatbots
          (project_slug, slug, name, provider_secret_id, model_id, system_prompt, include_project_wiki, monthly_message_limit, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.slug,
        slug,
        cleanName,
        secretId,
        String(model_id || 'google/gemini-2.5-flash').trim(),
        String(system_prompt || ''),
        include_project_wiki ? 1 : 0,
        Math.max(0, Number(monthly_message_limit) || 0),
        enabled ? 1 : 0
      );

    logAudit(req, {
      action: 'chatbot.create',
      targetType: 'chatbot',
      targetId: slug,
      details: { project_slug: project.slug, model_id },
    });

    const created = db
      .prepare(
        `SELECT b.*, p.name AS project_name, p.domain AS project_domain, ps.label AS provider_label, ps.provider AS provider_type
         FROM chatbots b
         JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         WHERE b.id = ?`
      )
      .get(info.lastInsertRowid);
    res.status(201).json(hydrateChatbot(created));
  });

  router.patch('/:id', (req, res) => {
    const id = Number(req.params.id);
    const bot = db.prepare('SELECT * FROM chatbots WHERE id = ?').get(id);
    if (!bot) return res.status(404).json({ error: 'chatbot not found' });

    const { name, provider_secret_id, model_id, system_prompt, include_project_wiki, monthly_message_limit, enabled } = req.body || {};
    const nextSecretId =
      provider_secret_id !== undefined ? (provider_secret_id ? Number(provider_secret_id) : null) : bot.provider_secret_id;
    if (nextSecretId && !db.prepare('SELECT 1 FROM provider_secrets WHERE id = ?').get(nextSecretId)) {
      return res.status(400).json({ error: 'selected provider secret not found' });
    }

    db.prepare(
      `UPDATE chatbots
       SET name = ?, provider_secret_id = ?, model_id = ?, system_prompt = ?,
           include_project_wiki = ?, monthly_message_limit = ?, enabled = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(
      name !== undefined ? String(name).trim() || bot.name : bot.name,
      nextSecretId,
      model_id !== undefined ? String(model_id).trim() || bot.model_id : bot.model_id,
      system_prompt !== undefined ? String(system_prompt) : bot.system_prompt,
      include_project_wiki !== undefined ? (include_project_wiki ? 1 : 0) : bot.include_project_wiki,
      monthly_message_limit !== undefined ? Math.max(0, Number(monthly_message_limit) || 0) : bot.monthly_message_limit,
      enabled !== undefined ? (enabled ? 1 : 0) : bot.enabled,
      id
    );

    const updated = db
      .prepare(
        `SELECT b.*, p.name AS project_name, p.domain AS project_domain, ps.label AS provider_label, ps.provider AS provider_type
         FROM chatbots b
         JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         WHERE b.id = ?`
      )
      .get(id);
    res.json(hydrateChatbot(updated));
  });

  router.delete('/:id', (req, res) => {
    const id = Number(req.params.id);
    const bot = db.prepare('SELECT id, slug FROM chatbots WHERE id = ?').get(id);
    if (!bot) return res.status(404).json({ error: 'chatbot not found' });
    db.prepare('DELETE FROM chatbots WHERE id = ?').run(id);
    logAudit(req, { action: 'chatbot.delete', targetType: 'chatbot', targetId: bot.slug });
    res.status(204).end();
  });

  // PUT /api/portal/admin/chatbots/:id/skills/:skillKey — enable/disable & update encrypted skill credentials
  router.put('/:id/skills/:skillKey', (req, res) => {
    const id = Number(req.params.id);
    const skillKey = String(req.params.skillKey || '').trim();
    const bot = db.prepare('SELECT id, slug FROM chatbots WHERE id = ?').get(id);
    if (!bot) return res.status(404).json({ error: 'chatbot not found' });
    const def = SKILL_BY_KEY.get(skillKey);
    if (!def) return res.status(404).json({ error: `unknown skill: ${skillKey}` });

    const { enabled = true, config = {}, external_secret_id: rawExtId = undefined } = req.body || {};

    let externalSecretId = null;
    if (rawExtId !== undefined && rawExtId !== null && String(rawExtId).trim() !== '') {
      const parsedId = Number(rawExtId);
      if (!Number.isInteger(parsedId) || parsedId <= 0) {
        return res.status(400).json({ error: 'invalid external_secret_id' });
      }
      const extRow = db.prepare('SELECT id FROM external_secrets WHERE id = ?').get(parsedId);
      if (!extRow) return res.status(404).json({ error: 'linked external secret not found' });
      externalSecretId = extRow.id;
    }

    // Merge with existing encrypted secrets so leaving a password field blank preserves the saved secret.
    const existingRow = db
      .prepare('SELECT encrypted_config, external_secret_id FROM chatbot_skills WHERE chatbot_id = ? AND skill_key = ?')
      .get(id, skillKey);
    if (rawExtId === undefined && existingRow) {
      externalSecretId = existingRow.external_secret_id || null;
    }
    let merged = {};
    if (existingRow && existingRow.encrypted_config) {
      try {
        merged = JSON.parse(decryptSecret(existingRow.encrypted_config));
      } catch {
        merged = {};
      }
    }
    for (const f of def.fields) {
      if (config[f.key] !== undefined) {
        const val = String(config[f.key] ?? '').trim();
        if (f.secret && val === '') continue; // preserve existing secret if left blank
        merged[f.key] = val;
      } else if (merged[f.key] === undefined && f.defaultValue !== undefined) {
        merged[f.key] = f.defaultValue;
      }
    }

    const encrypted = encryptSecret(JSON.stringify(merged));
    const summary = summarizeSkillConfig(skillKey, merged);

    db.prepare(
      `INSERT INTO chatbot_skills (chatbot_id, skill_key, enabled, encrypted_config, config_summary_json, external_secret_id, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(chatbot_id, skill_key) DO UPDATE SET
         enabled = excluded.enabled,
         encrypted_config = excluded.encrypted_config,
         config_summary_json = excluded.config_summary_json,
         external_secret_id = excluded.external_secret_id,
         updated_at = datetime('now')`
    ).run(id, skillKey, enabled ? 1 : 0, encrypted, JSON.stringify(summary), externalSecretId);

    logAudit(req, {
      action: 'chatbot.skill.update',
      targetType: 'chatbot',
      targetId: bot.slug,
      details: { skill_key: skillKey, enabled: Boolean(enabled), external_secret_id: externalSecretId },
    });

    res.json({ skill_key: skillKey, enabled: Boolean(enabled), config: summary, external_secret_id: externalSecretId });
  });

  // POST /api/portal/admin/chatbots/:id/test — send a live test message from the Admin UI
  router.post('/:id/test', async (req, res) => {
    const id = Number(req.params.id);
    const bot = db.prepare('SELECT * FROM chatbots WHERE id = ?').get(id);
    if (!bot) return res.status(404).json({ error: 'chatbot not found' });
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'content is required' });

    let conv = req.body?.conversationId
      ? db
          .prepare('SELECT id, public_id FROM chatbot_conversations WHERE public_id = ? AND chatbot_id = ?')
          .get(String(req.body.conversationId), bot.id)
      : null;

    if (!conv) {
      const publicId = crypto.randomBytes(16).toString('base64url');
      const info = db
        .prepare('INSERT INTO chatbot_conversations (public_id, chatbot_id, visitor_ip) VALUES (?, ?, ?)')
        .run(publicId, bot.id, 'admin-test');
      conv = { id: info.lastInsertRowid, public_id: publicId };
    }

    try {
      const result = await runChatbotTurn({ chatbot: bot, conversationId: conv.id, userMessage: content, fetchFn });
      res.json({ conversationId: conv.public_id, ...result });
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message || 'chatbot error' });
    }
  });

  // GET /api/portal/admin/chatbots/:id/leads
  router.get('/:id/leads', (req, res) => {
    const id = Number(req.params.id);
    const rows = db
      .prepare('SELECT * FROM chatbot_leads WHERE chatbot_id = ? ORDER BY id DESC LIMIT 100')
      .all(id);
    res.json(rows);
  });

  return router;
}

module.exports = createAdminChatbotsRouter;

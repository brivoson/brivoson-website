const crypto = require('crypto');
const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requirePermission } = require('../lib/auth');
const { createApiToken, hasPermission, listTokens, revokeApiToken, logAudit } = require('../lib/tokens');
const { encryptSecret, decryptSecret, maskKeyHint } = require('../lib/cryptoSecrets');
const { listExternalSecrets } = require('../lib/externalSecrets');
const { SKILL_CATALOG, SKILL_BY_KEY, summarizeSkillConfig } = require('../lib/chatbotSkills');
const { runChatbotTurn } = require('../lib/chatbotRunner');

const VALID_PROVIDERS = ['openrouter', 'openai', 'anthropic', 'gemini'];
const VALID_TIERS = ['starter', 'pro', 'business', 'scale', 'custom'];
const VALID_BILLING_STATUSES = ['active', 'past_due', 'paused', 'suspended'];
const VALID_OVERAGE_POLICIES = ['use_topup_then_stop', 'fallback_model', 'hard_stop'];

const TIER_ALLOWANCES = {
  starter: 4900,
  pro: 10000,
  business: 20000,
  scale: 35000,
  custom: 10000,
};

function slugify(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function hydrateAccount(acc) {
  if (!acc) return null;
  const botCount = db.prepare('SELECT COUNT(*) AS n FROM chatbots WHERE project_slug = ?').get(acc.project_slug).n;
  const allowance = Number(acc.monthly_credit_allowance || 0);
  const used = Number(acc.monthly_credits_used || 0);
  const topup = Number(acc.topup_credits_balance || 0);
  return {
    ...acc,
    bot_count: botCount,
    monthly_credits_remaining: Math.max(0, allowance - used),
    total_credits_remaining: Math.max(0, allowance - used) + topup,
  };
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

  const monthCredits = db
    .prepare(
      `SELECT COALESCE(SUM(credits_charged), 0) AS credits, COALESCE(SUM(provider_cost_usd), 0) AS cost_usd
       FROM chatbot_messages
       WHERE chatbot_id = ? AND role = 'assistant' AND created_at >= datetime('now', 'start of month')`
    )
    .get(bot.id);

  return {
    ...bot,
    include_project_wiki: Boolean(bot.include_project_wiki),
    enabled: Boolean(bot.enabled),
    month_messages_used: monthUsage,
    month_credits_used: Number(monthCredits?.credits || 0),
    month_cost_usd: Number(monthCredits?.cost_usd || 0),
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
      .prepare(
        `SELECT id, label, provider, key_hint, notes, expires_at, spend_limit_usd, created_at, updated_at
         FROM provider_secrets ORDER BY label COLLATE NOCASE`
      )
      .all();
    const accounts = db
      .prepare(
        `SELECT a.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS default_provider_label, ps.provider AS default_provider_type
         FROM chatbot_accounts a
         JOIN portal_projects p ON p.slug = a.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = a.default_provider_secret_id
         ORDER BY p.name COLLATE NOCASE`
      )
      .all()
      .map(hydrateAccount);

    const models = db
      .prepare('SELECT * FROM chatbot_models WHERE is_active = 1 ORDER BY sort_order ASC, input_per_m ASC')
      .all()
      .map((m) => ({
        ...m,
        supports_tools: Boolean(m.supports_tools),
        supports_vision: Boolean(m.supports_vision),
        is_active: Boolean(m.is_active),
      }));

    res.json({
      projects,
      providers,
      accounts,
      models,
      externalSecrets: listExternalSecrets(),
      providerTypes: VALID_PROVIDERS,
      tierPresets: TIER_ALLOWANCES,
      skillCatalog: SKILL_CATALOG.map((s) => ({
        key: s.key,
        name: s.name,
        description: s.description,
        fields: s.fields,
      })),
    });
  });

  // GET /api/portal/admin/chatbots/models — list DB-backed curated model catalog
  router.get('/models', (_req, res) => {
    res.json(
      db.prepare('SELECT * FROM chatbot_models ORDER BY is_active DESC, sort_order ASC, input_per_m ASC').all()
    );
  });

  // GET /api/portal/admin/chatbots/usage — real-time cost & token monitoring by provider, chatbot, and model
  router.get('/usage', (req, res) => {
    const range = String(req.query.range || 'month').toLowerCase();
    const projectFilter = String(req.query.project || '').trim();

    let dateClause = "m.created_at >= datetime('now', 'start of month')";
    if (range === 'today') dateClause = "m.created_at >= datetime('now', 'start of day')";
    else if (range === '7d') dateClause = "m.created_at >= datetime('now', '-7 days')";
    else if (range === 'all') dateClause = '1 = 1';

    const params = [];
    let projectClause = '';
    if (projectFilter) {
      projectClause = ' AND b.project_slug = ?';
      params.push(projectFilter);
    }

    const summary = db
      .prepare(
        `SELECT COUNT(*) AS total_turns,
                COALESCE(SUM(m.prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(m.completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(m.provider_cost_usd), 0) AS provider_cost_usd,
                COALESCE(SUM(m.credits_charged), 0) AS credits_charged
         FROM chatbot_messages m
         JOIN chatbots b ON b.id = m.chatbot_id
         WHERE m.role = 'assistant' AND ${dateClause}${projectClause}`
      )
      .get(...params);

    const byBot = db
      .prepare(
        `SELECT b.id AS chatbot_id, b.project_slug, COALESCE(p.name, b.project_slug) AS project_name,
                b.name AS bot_name, b.slug AS bot_slug, b.model_id AS configured_model_id, b.enabled,
                COALESCE(ps.label, aps.label, 'Unassigned') AS provider_label,
                COUNT(m.id) AS turns,
                COALESCE(SUM(m.prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(m.completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(m.provider_cost_usd), 0) AS provider_cost_usd,
                COALESCE(SUM(m.credits_charged), 0) AS credits_charged
         FROM chatbots b
         LEFT JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         LEFT JOIN provider_secrets aps ON aps.id = a.default_provider_secret_id
         LEFT JOIN chatbot_messages m
           ON m.chatbot_id = b.id AND m.role = 'assistant' AND ${dateClause}
         ${projectFilter ? 'WHERE b.project_slug = ?' : ''}
         GROUP BY b.id
         ORDER BY provider_cost_usd DESC, turns DESC, b.project_slug ASC, b.name COLLATE NOCASE ASC`
      )
      .all(...params);

    const byModel = db
      .prepare(
        `SELECT COALESCE(NULLIF(m.model_id, ''), 'unknown') AS model_id,
                COUNT(*) AS turns,
                COALESCE(SUM(m.prompt_tokens), 0) AS prompt_tokens,
                COALESCE(SUM(m.completion_tokens), 0) AS completion_tokens,
                COALESCE(SUM(m.provider_cost_usd), 0) AS provider_cost_usd,
                COALESCE(SUM(m.credits_charged), 0) AS credits_charged
         FROM chatbot_messages m
         JOIN chatbots b ON b.id = m.chatbot_id
         WHERE m.role = 'assistant' AND ${dateClause}${projectClause}
         GROUP BY COALESCE(NULLIF(m.model_id, ''), 'unknown')
         ORDER BY provider_cost_usd DESC, turns DESC`
      )
      .all(...params);

    // Always compute calendar-month spend per provider key for hard-cap tracking
    const providers = db
      .prepare(
        `SELECT ps.id, ps.label, ps.provider, ps.key_hint, ps.spend_limit_usd,
                COUNT(m.id) AS mtd_turns,
                COALESCE(SUM(m.prompt_tokens), 0) AS mtd_prompt_tokens,
                COALESCE(SUM(m.completion_tokens), 0) AS mtd_completion_tokens,
                COALESCE(SUM(m.provider_cost_usd), 0) AS mtd_spend_usd
         FROM provider_secrets ps
         LEFT JOIN chatbots b ON b.id IS NOT NULL
         LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
         LEFT JOIN chatbot_messages m
           ON m.chatbot_id = b.id
          AND m.role = 'assistant'
          AND m.created_at >= datetime('now', 'start of month')
          AND COALESCE(b.provider_secret_id, a.default_provider_secret_id) = ps.id
         GROUP BY ps.id
         ORDER BY mtd_spend_usd DESC, ps.label COLLATE NOCASE ASC`
      )
      .all()
      .map((p) => {
        const cap = p.spend_limit_usd != null ? Number(p.spend_limit_usd) : null;
        const spent = Number(p.mtd_spend_usd || 0);
        return {
          ...p,
          mtd_spend_usd: spent,
          mtd_tokens: Number(p.mtd_prompt_tokens || 0) + Number(p.mtd_completion_tokens || 0),
          pct_of_cap: cap && cap > 0 ? Math.min(100, (spent / cap) * 100) : null,
          is_cap_reached: Boolean(cap && cap > 0 && spent >= cap),
        };
      });

    res.json({
      range,
      project: projectFilter || null,
      summary: {
        total_turns: Number(summary?.total_turns || 0),
        prompt_tokens: Number(summary?.prompt_tokens || 0),
        completion_tokens: Number(summary?.completion_tokens || 0),
        total_tokens: Number(summary?.prompt_tokens || 0) + Number(summary?.completion_tokens || 0),
        provider_cost_usd: Number(summary?.provider_cost_usd || 0),
        credits_charged: Number(summary?.credits_charged || 0),
      },
      providers,
      byBot,
      byModel,
    });
  });

  // POST /api/portal/admin/chatbots/models/sync — refresh live pricing & retirement status from OpenRouter
  router.post('/models/sync', async (req, res) => {
    try {
      const orRes = await fetchFn('https://openrouter.ai/api/v1/models');
      if (!orRes.ok) return res.status(502).json({ error: `OpenRouter models API error (${orRes.status})` });
      const orJson = await orRes.json();
      const liveMap = new Map((orJson.data || []).map((m) => [m.id, m]));

      const dbModels = db.prepare('SELECT * FROM chatbot_models').all();
      let updated = 0;
      const retired = [];
      const updStmt = db.prepare(
        `UPDATE chatbot_models
         SET input_per_m = ?, output_per_m = ?, supports_tools = ?, supports_vision = ?, is_active = ?, updated_at = datetime('now')
         WHERE id = ?`
      );

      for (const row of dbModels) {
        const live = liveMap.get(row.model_id);
        if (!live) {
          updStmt.run(row.input_per_m, row.output_per_m, row.supports_tools, row.supports_vision, 0, row.id);
          retired.push(row.model_id);
        } else {
          const inM = Number((Number(live.pricing?.prompt || 0) * 1_000_000).toFixed(4));
          const outM = Number((Number(live.pricing?.completion || 0) * 1_000_000).toFixed(4));
          const tools = (live.supported_parameters || []).includes('tools') ? 1 : 0;
          const vision = (live.architecture?.input_modalities || []).includes('image') ? 1 : 0;
          updStmt.run(inM, outM, tools, vision, 1, row.id);
          updated += 1;
        }
      }

      const activeBots = db.prepare('SELECT id, slug, project_slug, model_id FROM chatbots WHERE enabled = 1').all();
      const botsWithRetiredModels = activeBots.filter((b) => !liveMap.has(b.model_id));

      logAudit(req, {
        action: 'chatbot.models.sync',
        targetType: 'chatbot_models',
        targetId: 'openrouter',
        details: { updated, retired_count: retired.length, bots_affected: botsWithRetiredModels.length },
      });

      res.json({ ok: true, updated, retired, botsWithRetiredModels });
    } catch (err) {
      res.status(502).json({ error: `Model sync failed: ${err.message}` });
    }
  });

  // --- Encrypted LLM Provider Keys ---
  router.get('/providers', (_req, res) => {
    res.json(
      db
        .prepare(
          `SELECT id, label, provider, key_hint, notes, expires_at, spend_limit_usd, created_at, updated_at
           FROM provider_secrets ORDER BY label COLLATE NOCASE`
        )
        .all()
    );
  });

  router.post('/providers', (req, res) => {
    const {
      label = '',
      provider = 'openrouter',
      api_key = '',
      notes = '',
      expires_at = '',
      spend_limit_usd = null,
    } = req.body || {};
    const cleanLabel = String(label || '').trim();
    const cleanKey = String(api_key || '').trim();
    if (!cleanLabel) return res.status(400).json({ error: 'label is required' });
    if (!VALID_PROVIDERS.includes(provider)) return res.status(400).json({ error: `invalid provider: ${provider}` });
    if (!cleanKey || cleanKey.length < 8) return res.status(400).json({ error: 'valid api_key is required' });

    const cleanNotes = String(notes || '').trim();
    const cleanExpires = String(expires_at || '').trim();
    const parsedLimit =
      spend_limit_usd !== null && spend_limit_usd !== '' && Number.isFinite(Number(spend_limit_usd))
        ? Math.max(0, Number(spend_limit_usd))
        : null;

    const encrypted = encryptSecret(cleanKey);
    const hint = maskKeyHint(cleanKey);
    const info = db
      .prepare(
        `INSERT INTO provider_secrets (label, provider, encrypted_key, key_hint, notes, expires_at, spend_limit_usd, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(cleanLabel, provider, encrypted, hint, cleanNotes, cleanExpires, parsedLimit, req.user.id);

    logAudit(req, {
      action: 'provider_secret.create',
      targetType: 'provider_secret',
      targetId: String(info.lastInsertRowid),
      details: { label: cleanLabel, provider },
    });

    res.status(201).json(
      db
        .prepare(
          `SELECT id, label, provider, key_hint, notes, expires_at, spend_limit_usd, created_at, updated_at
           FROM provider_secrets WHERE id = ?`
        )
        .get(info.lastInsertRowid)
    );
  });

  router.patch('/providers/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid provider id' });
    const row = db.prepare('SELECT * FROM provider_secrets WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ error: 'provider secret not found' });

    const { label, notes, expires_at, spend_limit_usd, api_key } = req.body || {};
    const nextLabel = label !== undefined ? String(label).trim() || row.label : row.label;
    const nextNotes = notes !== undefined ? String(notes).trim() : row.notes || '';
    const nextExpires = expires_at !== undefined ? String(expires_at).trim() : row.expires_at || '';
    const nextLimit =
      spend_limit_usd !== undefined
        ? spend_limit_usd === null || spend_limit_usd === ''
          ? null
          : Math.max(0, Number(spend_limit_usd) || 0)
        : row.spend_limit_usd;

    let nextEncrypted = row.encrypted_key;
    let nextHint = row.key_hint;
    if (api_key !== undefined && String(api_key).trim() !== '') {
      const cleanKey = String(api_key).trim();
      if (cleanKey.length < 8) return res.status(400).json({ error: 'valid api_key is required' });
      nextEncrypted = encryptSecret(cleanKey);
      nextHint = maskKeyHint(cleanKey);
    }

    db.prepare(
      `UPDATE provider_secrets
       SET label = ?, encrypted_key = ?, key_hint = ?, notes = ?, expires_at = ?, spend_limit_usd = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextLabel, nextEncrypted, nextHint, nextNotes, nextExpires, nextLimit, id);

    logAudit(req, {
      action: 'provider_secret.update',
      targetType: 'provider_secret',
      targetId: String(id),
      details: { label: nextLabel, rotated: nextEncrypted !== row.encrypted_key },
    });

    res.json(
      db
        .prepare(
          `SELECT id, label, provider, key_hint, notes, expires_at, spend_limit_usd, created_at, updated_at
           FROM provider_secrets WHERE id = ?`
        )
        .get(id)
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

  // --- Customer Chatbot Accounts ---
  router.get('/accounts', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT a.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS default_provider_label, ps.provider AS default_provider_type
         FROM chatbot_accounts a
         JOIN portal_projects p ON p.slug = a.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = a.default_provider_secret_id
         ORDER BY p.name COLLATE NOCASE`
      )
      .all();
    res.json(rows.map(hydrateAccount));
  });

  router.post('/accounts', (req, res) => {
    const {
      project_slug = '',
      tier = 'pro',
      billing_status = 'active',
      default_provider_secret_id = null,
      markup_multiplier = 5.0,
      monthly_credit_allowance,
      overage_policy = 'use_topup_then_stop',
      fallback_model_id = 'google/gemini-2.5-flash-lite',
      notes = '',
    } = req.body || {};

    const cleanSlug = String(project_slug || '').trim();
    const project = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(cleanSlug);
    if (!project) return res.status(404).json({ error: 'project not found' });
    if (db.prepare('SELECT 1 FROM chatbot_accounts WHERE project_slug = ?').get(cleanSlug)) {
      return res.status(409).json({ error: `chatbot account for "${cleanSlug}" already exists` });
    }
    if (!VALID_TIERS.includes(tier)) return res.status(400).json({ error: `invalid tier: ${tier}` });
    if (!VALID_BILLING_STATUSES.includes(billing_status)) {
      return res.status(400).json({ error: `invalid billing_status: ${billing_status}` });
    }
    if (!VALID_OVERAGE_POLICIES.includes(overage_policy)) {
      return res.status(400).json({ error: `invalid overage_policy: ${overage_policy}` });
    }

    const secretId = default_provider_secret_id ? Number(default_provider_secret_id) : null;
    if (secretId && !db.prepare('SELECT 1 FROM provider_secrets WHERE id = ?').get(secretId)) {
      return res.status(400).json({ error: 'selected default provider secret not found' });
    }

    const allowance =
      monthly_credit_allowance !== undefined && monthly_credit_allowance !== ''
        ? Math.max(0, Number(monthly_credit_allowance) || 0)
        : TIER_ALLOWANCES[tier] ?? 10000;
    const markup = Math.max(1, Number(markup_multiplier) || 5.0);

    db.prepare(
      `INSERT INTO chatbot_accounts
        (project_slug, tier, billing_status, default_provider_secret_id, markup_multiplier,
         monthly_credit_allowance, overage_policy, fallback_model_id, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      cleanSlug,
      tier,
      billing_status,
      secretId,
      markup,
      allowance,
      overage_policy,
      String(fallback_model_id || 'google/gemini-2.5-flash-lite').trim(),
      String(notes || '').trim()
    );

    logAudit(req, {
      action: 'chatbot_account.create',
      targetType: 'chatbot_account',
      targetId: cleanSlug,
      details: { tier, monthly_credit_allowance: allowance, markup_multiplier: markup },
    });

    const created = db
      .prepare(
        `SELECT a.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS default_provider_label, ps.provider AS default_provider_type
         FROM chatbot_accounts a
         JOIN portal_projects p ON p.slug = a.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = a.default_provider_secret_id
         WHERE a.project_slug = ?`
      )
      .get(cleanSlug);
    res.status(201).json(hydrateAccount(created));
  });

  router.patch('/accounts/:projectSlug', (req, res) => {
    const slug = String(req.params.projectSlug || '').trim();
    const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(slug);
    if (!acc) return res.status(404).json({ error: 'chatbot account not found' });

    const {
      tier,
      billing_status,
      default_provider_secret_id,
      markup_multiplier,
      monthly_credit_allowance,
      overage_policy,
      fallback_model_id,
      notes,
    } = req.body || {};

    if (tier !== undefined && !VALID_TIERS.includes(tier)) return res.status(400).json({ error: `invalid tier: ${tier}` });
    if (billing_status !== undefined && !VALID_BILLING_STATUSES.includes(billing_status)) {
      return res.status(400).json({ error: `invalid billing_status: ${billing_status}` });
    }
    if (overage_policy !== undefined && !VALID_OVERAGE_POLICIES.includes(overage_policy)) {
      return res.status(400).json({ error: `invalid overage_policy: ${overage_policy}` });
    }

    const nextSecretId =
      default_provider_secret_id !== undefined
        ? default_provider_secret_id
          ? Number(default_provider_secret_id)
          : null
        : acc.default_provider_secret_id;
    if (nextSecretId && !db.prepare('SELECT 1 FROM provider_secrets WHERE id = ?').get(nextSecretId)) {
      return res.status(400).json({ error: 'selected default provider secret not found' });
    }

    db.prepare(
      `UPDATE chatbot_accounts
       SET tier = ?, billing_status = ?, default_provider_secret_id = ?, markup_multiplier = ?,
           monthly_credit_allowance = ?, overage_policy = ?, fallback_model_id = ?, notes = ?, updated_at = datetime('now')
       WHERE project_slug = ?`
    ).run(
      tier !== undefined ? tier : acc.tier,
      billing_status !== undefined ? billing_status : acc.billing_status,
      nextSecretId,
      markup_multiplier !== undefined ? Math.max(1, Number(markup_multiplier) || 5.0) : acc.markup_multiplier,
      monthly_credit_allowance !== undefined ? Math.max(0, Number(monthly_credit_allowance) || 0) : acc.monthly_credit_allowance,
      overage_policy !== undefined ? overage_policy : acc.overage_policy,
      fallback_model_id !== undefined ? String(fallback_model_id).trim() || acc.fallback_model_id : acc.fallback_model_id,
      notes !== undefined ? String(notes).trim() : acc.notes || '',
      slug
    );

    logAudit(req, {
      action: 'chatbot_account.update',
      targetType: 'chatbot_account',
      targetId: slug,
      details: { tier: tier ?? acc.tier, billing_status: billing_status ?? acc.billing_status },
    });

    const updated = db
      .prepare(
        `SELECT a.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS default_provider_label, ps.provider AS default_provider_type
         FROM chatbot_accounts a
         JOIN portal_projects p ON p.slug = a.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = a.default_provider_secret_id
         WHERE a.project_slug = ?`
      )
      .get(slug);
    res.json(hydrateAccount(updated));
  });

  // POST /api/portal/admin/chatbots/accounts/:projectSlug/credits — top-up, manual adjustment, or monthly reset
  router.post('/accounts/:projectSlug/credits', (req, res) => {
    const slug = String(req.params.projectSlug || '').trim();
    const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(slug);
    if (!acc) return res.status(404).json({ error: 'chatbot account not found' });

    const { action = 'adjust', bucket = 'topup', delta_credits = 0, note = '' } = req.body || {};
    const cleanNote = String(note || '').trim();

    if (action === 'monthly_reset') {
      db.prepare("UPDATE chatbot_accounts SET monthly_credits_used = 0, updated_at = datetime('now') WHERE project_slug = ?").run(slug);
      db.prepare(
        `INSERT INTO chatbot_credit_ledger (project_slug, event_type, delta_credits, bucket, note)
         VALUES (?, 'monthly_reset', ?, 'monthly', ?)`
      ).run(slug, acc.monthly_credit_allowance, cleanNote || 'Monthly credit cycle reset');
    } else {
      const delta = Math.trunc(Number(delta_credits) || 0);
      if (!delta) return res.status(400).json({ error: 'non-zero delta_credits is required' });
      const targetBucket = bucket === 'monthly' ? 'monthly' : 'topup';
      if (targetBucket === 'topup') {
        db.prepare(
          `UPDATE chatbot_accounts
           SET topup_credits_balance = MAX(0, topup_credits_balance + ?), updated_at = datetime('now')
           WHERE project_slug = ?`
        ).run(delta, slug);
      } else {
        db.prepare(
          `UPDATE chatbot_accounts
           SET monthly_credits_used = MAX(0, monthly_credits_used - ?), updated_at = datetime('now')
           WHERE project_slug = ?`
        ).run(delta, slug);
      }
      const eventType = action === 'topup_purchase' ? 'topup_purchase' : 'admin_adjustment';
      db.prepare(
        `INSERT INTO chatbot_credit_ledger (project_slug, event_type, delta_credits, bucket, note)
         VALUES (?, ?, ?, ?, ?)`
      ).run(slug, eventType, delta, targetBucket, cleanNote || `Manual ${targetBucket} adjustment`);
    }

    logAudit(req, {
      action: 'chatbot_account.credits',
      targetType: 'chatbot_account',
      targetId: slug,
      details: { action, bucket, delta_credits },
    });

    const updated = db
      .prepare(
        `SELECT a.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS default_provider_label, ps.provider AS default_provider_type
         FROM chatbot_accounts a
         JOIN portal_projects p ON p.slug = a.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = a.default_provider_secret_id
         WHERE a.project_slug = ?`
      )
      .get(slug);
    res.json(hydrateAccount(updated));
  });

  router.get('/accounts/:projectSlug/ledger', (req, res) => {
    const slug = String(req.params.projectSlug || '').trim();
    const rows = db
      .prepare(
        `SELECT l.*, b.name AS chatbot_name
         FROM chatbot_credit_ledger l
         LEFT JOIN chatbots b ON b.id = l.chatbot_id
         WHERE l.project_slug = ?
         ORDER BY l.id DESC LIMIT 50`
      )
      .all(slug);
    res.json(rows);
  });

  // --- Customer Chatbots ---
  router.get('/', (req, res) => {
    const projectFilter = String(req.query.project || '').trim();
    const sql = `SELECT b.*, p.name AS project_name, p.domain AS project_domain,
                        ps.label AS provider_label, ps.provider AS provider_type,
                        aps.label AS account_provider_label, aps.provider AS account_provider_type
                 FROM chatbots b
                 JOIN portal_projects p ON p.slug = b.project_slug
                 LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
                 LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
                 LEFT JOIN provider_secrets aps ON aps.id = a.default_provider_secret_id
                 ${projectFilter ? 'WHERE b.project_slug = ?' : ''}
                 ORDER BY p.name COLLATE NOCASE, b.name COLLATE NOCASE`;
    const rows = projectFilter ? db.prepare(sql).all(projectFilter) : db.prepare(sql).all();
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

    // Ensure a chatbot_account exists for this customer project so it appears in the Customer Switcher.
    db.prepare(
      `INSERT OR IGNORE INTO chatbot_accounts (project_slug, default_provider_secret_id)
       VALUES (?, ?)`
    ).run(project.slug, secretId);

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
        `SELECT b.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS provider_label, ps.provider AS provider_type,
                aps.label AS account_provider_label, aps.provider AS account_provider_type
         FROM chatbots b
         JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
         LEFT JOIN provider_secrets aps ON aps.id = a.default_provider_secret_id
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
        `SELECT b.*, p.name AS project_name, p.domain AS project_domain,
                ps.label AS provider_label, ps.provider AS provider_type,
                aps.label AS account_provider_label, aps.provider AS account_provider_type
         FROM chatbots b
         JOIN portal_projects p ON p.slug = b.project_slug
         LEFT JOIN provider_secrets ps ON ps.id = b.provider_secret_id
         LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
         LEFT JOIN provider_secrets aps ON aps.id = a.default_provider_secret_id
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

  // GET /api/portal/admin/chatbots/providers/:id/credits — live provider credit check (OpenRouter)
  router.get('/providers/:id/credits', async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid provider key id' });
    const row = db
      .prepare('SELECT id, label, provider, encrypted_key, key_hint FROM provider_secrets WHERE id = ?')
      .get(id);
    if (!row) return res.status(404).json({ error: 'provider key not found' });
    if (row.provider !== 'openrouter') {
      return res.json({
        id: row.id,
        label: row.label,
        provider: row.provider,
        key_hint: row.key_hint,
        supported: false,
        note: `Live balance lookup is currently supported for OpenRouter keys (this key is ${row.provider}).`,
      });
    }

    let rawKey;
    try {
      rawKey = decryptSecret(row.encrypted_key);
    } catch {
      return res.status(500).json({ error: 'failed to decrypt stored provider key' });
    }

    try {
      const [creditsRes, keyRes] = await Promise.all([
        fetchFn('https://openrouter.ai/api/v1/credits', {
          headers: { Authorization: `Bearer ${rawKey}` },
        }),
        fetchFn('https://openrouter.ai/api/v1/auth/key', {
          headers: { Authorization: `Bearer ${rawKey}` },
        }),
      ]);
      const creditsJson = await creditsRes.json().catch(() => ({}));
      const keyJson = await keyRes.json().catch(() => ({}));

      if (!creditsRes.ok && !keyRes.ok) {
        return res.status(502).json({
          error: creditsJson?.error?.message || keyJson?.error?.message || `OpenRouter error (${creditsRes.status})`,
        });
      }

      const cData = creditsJson?.data || {};
      const kData = keyJson?.data || {};
      const totalCredits = typeof cData.total_credits === 'number' ? cData.total_credits : null;
      const totalUsage = typeof cData.total_usage === 'number' ? cData.total_usage : (typeof kData.usage === 'number' ? kData.usage : null);
      const remainingUsd =
        totalCredits !== null && totalUsage !== null
          ? Math.max(0, Number((totalCredits - totalUsage).toFixed(4)))
          : typeof kData.limit_remaining === 'number'
          ? Number(kData.limit_remaining.toFixed(4))
          : null;

      res.json({
        id: row.id,
        label: row.label,
        provider: row.provider,
        key_hint: row.key_hint,
        supported: true,
        total_credits_usd: totalCredits,
        total_usage_usd: totalUsage,
        remaining_usd: remainingUsd,
        key_limit_usd: typeof kData.limit === 'number' ? kData.limit : null,
        key_limit_remaining_usd: typeof kData.limit_remaining === 'number' ? kData.limit_remaining : null,
        is_free_tier: Boolean(kData.is_free_tier),
      });
    } catch (err) {
      res.status(502).json({ error: `OpenRouter lookup failed: ${err.message}` });
    }
  });

  // GET /api/portal/admin/chatbots/:id/conversations — recent customer chat transcripts
  router.get('/:id/conversations', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid chatbot id' });
    const limit = Math.min(50, Math.max(1, Number(req.query.limit || 10) || 10));
    const convs = db
      .prepare(
        `SELECT id, public_id, visitor_ip, created_at
         FROM chatbot_conversations
         WHERE chatbot_id = ?
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(id, limit);

    const msgStmt = db.prepare(
      `SELECT role, content, created_at
       FROM chatbot_messages
       WHERE conversation_id = ?
       ORDER BY id ASC`
    );

    res.json(
      convs.map((c) => ({
        ...c,
        messages: msgStmt.all(c.id),
      }))
    );
  });

  // GET /api/portal/admin/chatbots/accounts/:projectSlug/tokens — list active chat:widget project tokens
  router.get('/accounts/:projectSlug/tokens', (req, res) => {
    const projectSlug = String(req.params.projectSlug || '').trim();
    const all = listTokens({ kind: 'project', projectSlug, includeRevoked: false });
    const widgetTokens = all.filter((t) => Array.isArray(t.scopes) && t.scopes.includes('chat:widget'));
    res.json(widgetTokens);
  });

  // POST /api/portal/admin/chatbots/accounts/:projectSlug/tokens — create a chat:widget project token right from Chatbots page
  router.post('/accounts/:projectSlug/tokens', (req, res) => {
    if (!hasPermission(req.user, 'tokens:manage_project', req.tokenScopes)) {
      return res.status(403).json({ error: 'missing permission: tokens:manage_project' });
    }
    const projectSlug = String(req.params.projectSlug || '').trim();
    const proj = db.prepare('SELECT slug, name FROM portal_projects WHERE slug = ?').get(projectSlug);
    if (!proj) return res.status(404).json({ error: `project not found: ${projectSlug}` });

    const label = String(req.body?.name || `${proj.name} Chatbot Widget`).trim().slice(0, 100);
    const bot = db
      .prepare('SELECT slug FROM chatbots WHERE project_slug = ? AND enabled = 1 ORDER BY id ASC LIMIT 1')
      .get(projectSlug);
    const botSlug = String(req.body?.bot_slug || bot?.slug || '').trim();

    const created = createApiToken({
      kind: 'project',
      name: label,
      projectSlug,
      scopes: ['chat:widget'],
      allowedOrigins: [],
      expiresInDays: null,
      createdBy: req.user.id,
    });

    logAudit(req, {
      action: 'token.create',
      targetType: 'api_token',
      targetId: String(created.record.id),
      details: { kind: 'project', project_slug: projectSlug, scopes: ['chat:widget'], source: 'chatbots_page' },
    });

    res.status(201).json({
      ...created,
      bot_slug: botSlug,
      env_snippet: `BRIVOSON_CHATBOT_TOKEN=${created.token}${botSlug ? `\nBRIVOSON_CHATBOT_SLUG=${botSlug}` : ''}`,
    });
  });

  // DELETE /api/portal/admin/chatbots/accounts/:projectSlug/tokens/:tokenId — revoke a chat:widget project token
  router.delete('/accounts/:projectSlug/tokens/:tokenId', (req, res) => {
    if (!hasPermission(req.user, 'tokens:manage_project', req.tokenScopes)) {
      return res.status(403).json({ error: 'missing permission: tokens:manage_project' });
    }
    const projectSlug = String(req.params.projectSlug || '').trim();
    const tokenId = Number(req.params.tokenId);
    if (!Number.isInteger(tokenId) || tokenId <= 0) return res.status(400).json({ error: 'invalid token id' });

    const existing = listTokens({ kind: 'project', projectSlug, includeRevoked: true }).find((t) => t.id === tokenId);
    if (!existing) return res.status(404).json({ error: 'project token not found' });

    const revoked = revokeApiToken(tokenId);
    logAudit(req, {
      action: 'token.revoke',
      targetType: 'api_token',
      targetId: String(tokenId),
      details: { project_slug: projectSlug, source: 'chatbots_page' },
    });
    res.json(revoked);
  });

  // POST /api/portal/admin/chatbots/accounts/:projectSlug/provision — server-to-server widget provisioning
  // Generates a bv_prj_ chat:widget token and pushes ONLY BRIVOSON_CHATBOT_TOKEN + BRIVOSON_CHATBOT_SLUG
  // to the target staging/prod service over localhost (127.0.0.1:3010), then restarts it. Raw token never leaves VPS.
  router.post('/accounts/:projectSlug/provision', async (req, res) => {
    if (!hasPermission(req.user, 'tokens:manage_project', req.tokenScopes)) {
      return res.status(403).json({ error: 'missing permission: tokens:manage_project' });
    }
    if (!hasPermission(req.user, 'deploy:trigger', req.tokenScopes)) {
      return res.status(403).json({ error: 'missing permission: deploy:trigger' });
    }

    const deployKey = (cfg.dashboardDeployApiKey || process.env.DASHBOARD_DEPLOY_API_KEY || '').trim();
    const baseUrl = (cfg.dashboardBaseUrl || process.env.DASHBOARD_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, '');
    if (!deployKey) {
      return res.status(503).json({ error: 'dashboard deploy proxy not configured (missing DASHBOARD_DEPLOY_API_KEY)' });
    }

    const projectSlug = String(req.params.projectSlug || '').trim();
    const proj = db.prepare('SELECT slug, name FROM portal_projects WHERE slug = ?').get(projectSlug);
    if (!proj) return res.status(404).json({ error: `project not found: ${projectSlug}` });

    const env = String(req.body?.env || 'staging').trim().toLowerCase();
    if (env !== 'staging' && env !== 'prod') {
      return res.status(400).json({ error: 'env must be "staging" or "prod"' });
    }
    const targetDeployId = env === 'staging' ? `${projectSlug}-staging` : projectSlug;

    const requestedSlug = String(req.body?.botSlug || '').trim();
    const bot = requestedSlug
      ? db.prepare('SELECT slug FROM chatbots WHERE project_slug = ? AND slug = ? AND enabled = 1').get(projectSlug, requestedSlug)
      : db.prepare('SELECT slug FROM chatbots WHERE project_slug = ? AND enabled = 1 ORDER BY id ASC LIMIT 1').get(projectSlug);
    if (!bot) {
      return res.status(404).json({ error: `no active chatbot found for "${projectSlug}"` });
    }

    const created = createApiToken({
      kind: 'project',
      name: `${proj.name} Widget (${targetDeployId})`,
      projectSlug,
      scopes: ['chat:widget'],
      allowedOrigins: [],
      expiresInDays: null,
      createdBy: req.user.id,
    });

    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/deploy/${encodeURIComponent(targetDeployId)}/sync-chatbot-env`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${deployKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ token: created.token, slug: bot.slug }),
      });
    } catch (err) {
      revokeApiToken(created.record.id);
      return res.status(502).json({ error: `failed to reach local dashboard: ${err.message}` });
    }

    const data = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      revokeApiToken(created.record.id);
      return res.status(upstream.status).json({ error: data.error || `dashboard sync failed (${upstream.status})` });
    }

    logAudit(req, {
      action: 'chatbot.provision',
      targetType: 'project',
      targetId: targetDeployId,
      details: { project_slug: projectSlug, env, bot_slug: bot.slug, token_id: created.record.id, restarted: Boolean(data.restarted) },
    });

    res.status(201).json({
      ok: true,
      project_slug: projectSlug,
      env,
      target: targetDeployId,
      bot_slug: bot.slug,
      token_id: created.record.id,
      token_prefix: created.record.token_prefix,
      env_file: data.envFile,
      restarted: Boolean(data.restarted),
    });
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

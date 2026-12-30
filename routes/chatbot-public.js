const crypto = require('crypto');
const express = require('express');
const { db } = require('../lib/db');
const { authenticateBearerToken } = require('../lib/tokens');
const { runChatbotTurn } = require('../lib/chatbotRunner');

const MAX_MESSAGE_LEN = 2000;

function createRateLimiter({ windowMs = 60_000, max = 25 }) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((t) => t > cutoff);
    if (recent.length >= max) return false;
    recent.push(now);
    buckets.set(key, recent);
    return true;
  };
}

function createChatbotPublicRouter(cfg = {}) {
  const router = express.Router();
  const fetchFn = cfg.fetchImpl || fetch;
  const limiter = createRateLimiter({ windowMs: 60_000, max: 25 });

  // Authenticate strictly with a Project API Token (`bv_prj_...`) holding the `chat:widget` scope.
  router.use((req, res, next) => {
    const bearer = authenticateBearerToken(req);
    if (!bearer || bearer.token.kind !== 'project' || !bearer.scopes.includes('chat:widget')) {
      return res.status(401).json({ error: 'valid project chatbot API key required (scope: chat:widget)' });
    }

    // Enforce Origin allowlist when configured on the project token.
    const allowed = bearer.token.allowed_origins || [];
    if (allowed.length > 0) {
      const origin = String(req.headers.origin || '').trim();
      if (!origin || !allowed.includes(origin)) {
        return res.status(403).json({ error: 'origin not allowed for this API key' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }

    req.projectToken = bearer.token;
    next();
  });

  router.options('*', (_req, res) => {
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.status(204).end();
  });

  // GET /api/chatbots/v1/status — read-only credit & bot usage summary for the project token's own project
  router.get('/status', (req, res) => {
    const projectSlug = req.projectToken.project_slug;
    const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(projectSlug);
    const allowance = Number(acc?.monthly_credit_allowance || 0);
    const used = Number(acc?.monthly_credits_used || 0);
    const topup = Number(acc?.topup_credits_balance || 0);
    const monthlyRemaining = Math.max(0, allowance - used);

    const bots = db
      .prepare('SELECT id, slug, name, model_id, monthly_message_limit, enabled FROM chatbots WHERE project_slug = ? ORDER BY id ASC')
      .all(projectSlug)
      .map((b) => {
        const msgCount = db
          .prepare(
            `SELECT COUNT(*) AS n FROM chatbot_messages
             WHERE chatbot_id = ? AND role = 'user' AND created_at >= datetime('now', 'start of month')`
          )
          .get(b.id).n;
        const creditSum = db
          .prepare(
            `SELECT COALESCE(SUM(credits_charged), 0) AS cr FROM chatbot_messages
             WHERE chatbot_id = ? AND role = 'assistant' AND created_at >= datetime('now', 'start of month')`
          )
          .get(b.id).cr;
        return {
          slug: b.slug,
          name: b.name,
          model_id: b.model_id,
          enabled: Boolean(b.enabled),
          monthly_message_limit: Number(b.monthly_message_limit || 0),
          month_messages_used: Number(msgCount || 0),
          month_credits_used: Number(creditSum || 0),
        };
      });

    res.json({
      project_slug: projectSlug,
      account: acc
        ? {
            tier: acc.tier,
            billing_status: acc.billing_status,
            monthly_credit_allowance: allowance,
            monthly_credits_used: used,
            monthly_credits_remaining: monthlyRemaining,
            topup_credits_balance: topup,
            total_credits_remaining: monthlyRemaining + topup,
          }
        : null,
      bots,
    });
  });

  // POST /api/chatbots/v1/message
  router.post('/message', async (req, res) => {
    const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || req.ip || 'unknown';
    if (!limiter(`${req.projectToken.id}:${ip}`)) {
      return res.status(429).json({ error: 'rate limit exceeded — please wait a moment' });
    }

    const { content: rawContent, conversationId, botSlug } = req.body || {};
    const content = String(rawContent || '').trim();
    if (!content) return res.status(400).json({ error: 'content is required' });
    if (content.length > MAX_MESSAGE_LEN) {
      return res.status(400).json({ error: `message exceeds ${MAX_MESSAGE_LEN} characters` });
    }

    const projectSlug = req.projectToken.project_slug;
    const bot = botSlug
      ? db.prepare('SELECT * FROM chatbots WHERE project_slug = ? AND slug = ? AND enabled = 1').get(projectSlug, String(botSlug).trim())
      : db.prepare('SELECT * FROM chatbots WHERE project_slug = ? AND enabled = 1 ORDER BY id ASC LIMIT 1').get(projectSlug);

    if (!bot) {
      return res.status(404).json({ error: `no active chatbot configured for project "${projectSlug}"` });
    }

    let conv = conversationId
      ? db
          .prepare('SELECT id, public_id FROM chatbot_conversations WHERE public_id = ? AND chatbot_id = ?')
          .get(String(conversationId).trim(), bot.id)
      : null;

    if (!conv) {
      const publicId = crypto.randomBytes(16).toString('base64url');
      const info = db
        .prepare('INSERT INTO chatbot_conversations (public_id, chatbot_id, visitor_ip) VALUES (?, ?, ?)')
        .run(publicId, bot.id, ip);
      conv = { id: info.lastInsertRowid, public_id: publicId };
    }

    try {
      const result = await runChatbotTurn({ chatbot: bot, conversationId: conv.id, userMessage: content, fetchFn });
      res.json({
        conversationId: conv.public_id,
        bot: bot.slug,
        reply: result.reply,
        tools_used: result.tools_used,
      });
    } catch (err) {
      res.status(err.status || 502).json({ error: err.message || 'chatbot error' });
    }
  });

  return router;
}

module.exports = createChatbotPublicRouter;

require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const nodemailer = require('nodemailer');

const config = require('./config');
const { db } = require('./lib/db');
const { runChatbotTurn } = require('./lib/chatbotRunner');
const { sessionUserFromReq, requireAuth } = require('./lib/auth');
const { getUserGroups, getUserPermissions } = require('./lib/tokens');
const authRoutes = require('./routes/auth');
const portalRoutes = require('./routes/portal');
const adminWikiRoutes = require('./routes/admin-wiki');
const adminTokensRoutes = require('./routes/admin-tokens');
const createDeployRouter = require('./routes/admin-deploy');
const createOpsRouter = require('./routes/admin-ops');
const adminTasksRoutes = require('./routes/admin-tasks');
const createAdminDocumentsRouter = require('./routes/admin-documents');
const createSignPublicRouter = require('./routes/sign-public');
const createAdminChatbotsRouter = require('./routes/admin-chatbots');
const createChatbotPublicRouter = require('./routes/chatbot-public');
const { createStripeWebhookRouter } = require('./routes/stripe-webhook');
const { createContractStudioRouter } = require('./routes/contract-studio');

const MAX_CHAT_LEN = 1500;
const CONV_COOKIE = 'bv_chat_conv';
const VERSIONED_ASSETS = [
  'styles.css',
  'script.js',
  'theme.js',
  'favicon.svg',
  'portal.css',
  'portal-login.js',
  'portal-account.js',
  'portal-app.js',
  'portal-admin.js',
  'portal-admin-shell.js',
  'portal-admin-users.js',
  'portal-admin-wiki.js',
  'portal-admin-tokens.js',
  'portal-admin-tasks.js',
  'portal-admin-documents.js',
  'portal-admin-chatbots.js',
  'portal-admin-billing.js',
  'contract-studio-widget.js',
  'sign.js',
  'file-viewer.js',
  'verify.js',
];
// Single source of truth for pages: clean route -> template in views/ (not publicly served).
const PAGES = [
  { route: '/', file: 'index.html' },
  { route: '/services', file: 'services.html' },
  { route: '/about', file: 'about.html' },
  { route: '/contact', file: 'contact.html' },
  { route: '/privacy', file: 'privacy.html' },
  { route: '/data-deletion', file: 'data-deletion.html' },
  { route: '/login', file: 'login.html' },
];

function computeAssetHashes(publicDir) {
  const hashes = {};
  for (const asset of VERSIONED_ASSETS) {
    const fullPath = path.join(publicDir, asset);
    if (fs.existsSync(fullPath)) {
      hashes[asset] = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex').slice(0, 8);
    }
  }
  return hashes;
}

function injectAssetVersions(html, assetHashes) {
  let result = html;
  for (const [asset, hash] of Object.entries(assetHashes)) {
    const escaped = asset.replace(/\./g, '\\.');
    const pattern = new RegExp(`\\b(href|src)="\\/?${escaped}"`, 'g');
    result = result.replace(pattern, `$1="/${asset}?v=${hash}"`);
  }
  return result;
}

function truncateText(value, maxLen) {
  const str = String(value || '').trim();
  if (str.length <= maxLen) return str;
  return `${str.slice(0, maxLen - 1)}…`;
}

async function sendDiscordEmbed(cfg, embed, fetchFn = fetch) {
  const botToken = cfg.discord?.botToken;
  const channelId = cfg.discord?.channelId;
  if (!botToken || !channelId) return;
  try {
    const res = await fetchFn(`https://discord.com/api/v10/channels/${encodeURIComponent(channelId)}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bot ${botToken}`,
      },
      body: JSON.stringify({ embeds: [embed] }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('[brivoson] Discord notification failed:', res.status, errText);
    }
  } catch (err) {
    console.error('[brivoson] Discord notification failed:', err.message || err);
  }
}

function signValue(val, secret) {
  const sig = crypto.createHmac('sha256', secret).update(String(val)).digest('base64url');
  return `${val}.${sig}`;
}

function verifySignedValue(raw, secret) {
  if (!raw || typeof raw !== 'string') return null;
  const idx = raw.lastIndexOf('.');
  if (idx <= 0) return null;
  const val = raw.slice(0, idx);
  const sig = raw.slice(idx + 1);
  const expected = crypto.createHmac('sha256', secret).update(val).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return val;
}

function createRateLimiter({ windowMs = 60_000, max = 20 }) {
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

function clientIp(req) {
  const fwd = req.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || req.ip || 'unknown';
}

function createMailer(cfg) {
  if (!cfg.smtp.host) return null;
  return nodemailer.createTransport({
    host: cfg.smtp.host,
    port: cfg.smtp.port,
    secure: cfg.smtp.port === 465,
    auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined,
  });
}

function createApp(overrides = {}) {
  const cfg = { ...config, ...overrides };
  const dataDir = cfg.dataDir || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const inquiriesFile = path.join(dataDir, 'inquiries.jsonl');
  const mailer = createMailer(cfg);

  const chatLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
  const contactLimiter = createRateLimiter({ windowMs: 60_000, max: 8 });

  const app = express();
  app.set('trust proxy', 1);
  // Stripe webhooks require the raw request body for signature verification (must be before express.json).
  app.use('/api/webhooks/stripe', createStripeWebhookRouter());
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());

  const publicDir = path.join(__dirname, 'public');
  const assetHashes = computeAssetHashes(publicDir);

  app.get('/vendor/marked.js', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(__dirname, 'node_modules/marked/lib/marked.umd.js'));
  });
  app.get('/vendor/purify.js', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    res.sendFile(path.join(__dirname, 'node_modules/dompurify/dist/purify.min.js'));
  });

  const viewsDir = path.join(__dirname, 'views');
  for (const { route, file } of PAGES) {
    const rawHtml = fs.readFileSync(path.join(viewsDir, file), 'utf8');
    const html = injectAssetVersions(rawHtml, assetHashes);
    app.get(route, (req, res) => {
      res.set('Cache-Control', 'no-cache, must-revalidate');
      res.type('html').send(html);
    });
    // Legacy .html URLs permanently redirect to the clean route (query string preserved).
    const legacyPath = route === '/' ? '/index.html' : route + '.html';
    app.get(legacyPath, (req, res) => {
      const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
      res.redirect(301, route + qs);
    });
  }

  // Protected portal & admin routes (server-side auth check before serving HTML).
  const portalHtml = injectAssetVersions(fs.readFileSync(path.join(viewsDir, 'portal.html'), 'utf8'), assetHashes);
  const portalAdminHtml = injectAssetVersions(fs.readFileSync(path.join(viewsDir, 'portal-admin.html'), 'utf8'), assetHashes);
  const portalAdminUsersHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-users.html'), 'utf8'),
    assetHashes
  );
  const portalAdminWikiHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-wiki.html'), 'utf8'),
    assetHashes
  );
  const portalAdminTokensHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-tokens.html'), 'utf8'),
    assetHashes
  );
  const portalAdminTasksHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-tasks.html'), 'utf8'),
    assetHashes
  );
  const portalAdminDocumentsHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-documents.html'), 'utf8'),
    assetHashes
  );
  const signHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'sign.html'), 'utf8'),
    assetHashes
  );
  const fileViewerHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'file-viewer.html'), 'utf8'),
    assetHashes
  );
  const verifyHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'verify.html'), 'utf8'),
    assetHashes
  );
  const portalAdminChatbotsHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-chatbots.html'), 'utf8'),
    assetHashes
  );
  const portalAdminBillingHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'portal-admin-billing.html'), 'utf8'),
    assetHashes
  );
  const contractStudioHtml = injectAssetVersions(
    fs.readFileSync(path.join(viewsDir, 'contract-studio.html'), 'utf8'),
    assetHashes
  );
  const accountHtml = injectAssetVersions(fs.readFileSync(path.join(viewsDir, 'account.html'), 'utf8'), assetHashes);

  app.get('/contracts/:key', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(contractStudioHtml);
  });
  app.use('/api/contracts', createContractStudioRouter());

  app.get('/portal/admin/billing', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminBillingHtml);
  });

  app.get(['/portal/admin/tasks', '/portal/admin/tasks/:key'], (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminTasksHtml);
  });

  app.get(['/portal/admin/documents', '/portal/admin/documents/:key'], (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminDocumentsHtml);
  });

  app.get('/sign/:token', (_req, res) => {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(signHtml);
  });

  app.get('/view', (_req, res) => {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(fileViewerHtml);
  });

  app.get('/verify', (_req, res) => {
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(verifyHtml);
  });

  const verifyLimiter = createRateLimiter({ windowMs: 60_000, max: 30 });
  app.post('/api/verify-pdf', (req, res) => {
    if (!verifyLimiter(clientIp(req))) {
      return res.status(429).json({ error: 'Too many verification requests. Please wait a moment.' });
    }
    const sha = String(req.body?.sha256 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(sha)) {
      return res.status(400).json({ error: 'A valid 64-character SHA-256 hex digest is required.' });
    }
    const { db } = require('./lib/db');
    let doc = db
      .prepare('SELECT id, doc_key, title, status, completed_at, content_sha256, final_pdf_sha256 FROM documents WHERE LOWER(final_pdf_sha256) = ?')
      .get(sha);
    if (!doc) {
      const att = db
        .prepare("SELECT id FROM task_attachments WHERE kind = 'contract' AND LOWER(sha256) = ?")
        .get(sha);
      if (att) {
        doc = db
          .prepare('SELECT id, doc_key, title, status, completed_at, content_sha256, final_pdf_sha256 FROM documents WHERE task_attachment_id = ?')
          .get(att.id);
      }
    }
    if (!doc) {
      return res.json({ verified: false });
    }
    const signers = db
      .prepare('SELECT name, status, signed_at FROM document_signers WHERE document_id = ? ORDER BY sign_order ASC, id ASC')
      .all(doc.id);
    res.json({
      verified: true,
      document: {
        doc_key: doc.doc_key,
        title: doc.title,
        status: doc.status,
        completed_at: doc.completed_at,
        content_sha256: doc.content_sha256,
        signers,
      },
    });
  });

  app.get('/portal/admin/chatbots', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminChatbotsHtml);
  });

  app.get('/portal/admin/tokens', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminTokensHtml);
  });

  app.get(['/portal/admin/wiki', '/portal/admin/wiki/:space', '/portal/admin/wiki/:space/:page'], (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminWikiHtml);
  });

  app.get('/portal/admin/users', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminUsersHtml);
  });

  app.get('/portal/admin', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    if (user.role !== 'admin') return res.redirect(302, '/portal');
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalAdminHtml);
  });

  app.get(['/portal', '/portal/:slug'], (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(portalHtml);
  });

  app.get('/account', (req, res) => {
    const user = sessionUserFromReq(req);
    if (!user) return res.redirect(302, `/login?next=${encodeURIComponent(req.originalUrl)}`);
    res.set('Cache-Control', 'no-cache, must-revalidate');
    res.type('html').send(accountHtml);
  });

  // Auth, Portal, Tokens & Admin Wiki JSON APIs
  app.use('/api/auth', authRoutes);
  app.get('/api/tokens/me', requireAuth, (req, res) => {
    res.json({
      auth_kind: req.authKind || 'session',
      user: req.user,
      groups: req.user && req.user.id ? getUserGroups(req.user.id) : [],
      permissions: req.user && req.user.id ? getUserPermissions(req.user) : [],
      token: req.apiToken || null,
    });
  });
  app.use('/api/portal/admin/tokens', adminTokensRoutes);
  app.use('/api/portal/admin/deploy', createDeployRouter(cfg));
  app.use('/api/portal/admin/ops', createOpsRouter(cfg));
  app.use('/api/portal/admin/tasks', adminTasksRoutes);
  app.use('/api/portal/admin/documents', createAdminDocumentsRouter({ cfg, mailer }));
  app.use('/api/sign', createSignPublicRouter({ cfg, mailer }));
  app.use('/api/portal/admin/chatbots', createAdminChatbotsRouter(cfg));
  app.use('/api/chatbots/v1', createChatbotPublicRouter(cfg));
  app.use('/api/portal/admin/wiki', adminWikiRoutes);
  app.use('/api/portal', portalRoutes);

  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      const name = req.path.replace(/^\/+/, '');
      if (Object.prototype.hasOwnProperty.call(assetHashes, name)) {
        if (req.query.v === assetHashes[name]) {
          res.set('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.set('Cache-Control', 'no-cache, must-revalidate');
        }
      }
    }
    next();
  });

  app.use(
    express.static(publicDir, {
      index: false,
      cacheControl: false,
      setHeaders(res) {
        if (!res.getHeader('Cache-Control')) {
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
        }
      },
    })
  );

  const fetchFn = cfg.fetchImpl || fetch;

  async function chatFetch(urlPath, options = {}) {
    const res = await fetchFn(`${cfg.chatBaseUrl}${urlPath}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.chatBotToken}`,
        ...(options.headers || {}),
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.error || `chat hub error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return body;
  }

  function setConvCookie(res, convPublicId) {
    res.cookie(CONV_COOKIE, signValue(convPublicId, cfg.cookieSecret), {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
  }

  // Helper: find active native chatbot configured for brivoson.com (project_slug = 'brivoson') with a valid provider key.
  function findNativeFrontPageBot() {
    return (
      db
        .prepare(
          `SELECT b.*
           FROM chatbots b
           LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
           WHERE b.project_slug = 'brivoson'
             AND b.enabled = 1
             AND COALESCE(b.provider_secret_id, a.default_provider_secret_id) IS NOT NULL
           ORDER BY b.id ASC LIMIT 1`
        )
        .get() || null
    );
  }

  // GET /api/chat/status — lets the front-page widget detect whether native Brivoson AI chat is active.
  app.get('/api/chat/status', (_req, res) => {
    const nativeBot = findNativeFrontPageBot();
    if (nativeBot) {
      return res.json({ configured: true, mode: 'native', botSlug: nativeBot.slug, botName: nativeBot.name });
    }
    if (cfg.chatBotToken) {
      return res.json({ configured: true, mode: 'external' });
    }
    res.json({ configured: false, mode: 'demo' });
  });

  // POST /api/chat/reset — clear the visitor's current conversation cookie.
  app.post('/api/chat/reset', (req, res) => {
    res.clearCookie(CONV_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  // POST /api/chat/message — runs native Brivoson chatbot (project_slug='brivoson') when configured,
  // otherwise falls back to legacy external Chat Hub proxy.
  app.post('/api/chat/message', async (req, res) => {
    if (!chatLimiter(clientIp(req))) {
      return res.status(429).json({ error: 'Please wait a moment before sending another message.' });
    }

    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Message is required.' });
    if (content.length > MAX_CHAT_LEN) {
      return res.status(400).json({ error: `Message must be under ${MAX_CHAT_LEN} characters.` });
    }

    // 1. Prefer native Customer Chatbot configured under project_slug = 'brivoson'
    const nativeBot = findNativeFrontPageBot();
    if (nativeBot) {
      let convPublicId = verifySignedValue(req.cookies?.[CONV_COOKIE], cfg.cookieSecret);
      let conv = convPublicId
        ? db
            .prepare('SELECT id, public_id FROM chatbot_conversations WHERE public_id = ? AND chatbot_id = ?')
            .get(convPublicId, nativeBot.id)
        : null;
      let startedNewChat = false;

      if (!conv) {
        const publicId = crypto.randomBytes(16).toString('base64url');
        const info = db
          .prepare('INSERT INTO chatbot_conversations (public_id, chatbot_id, visitor_ip) VALUES (?, ?, ?)')
          .run(publicId, nativeBot.id, clientIp(req));
        conv = { id: info.lastInsertRowid, public_id: publicId };
        startedNewChat = true;
      }

      try {
        const result = await runChatbotTurn({
          chatbot: nativeBot,
          conversationId: conv.id,
          userMessage: content,
          fetchFn,
        });

        if (startedNewChat) {
          setConvCookie(res, conv.public_id);
          const referer = req.get('referer');
          const fields = [
            { name: "Visitor's First Message", value: truncateText(content, 1024), inline: false },
            { name: 'Bot Reply', value: truncateText(result.reply, 1024), inline: false },
          ];
          if (referer) {
            fields.push({ name: 'Page', value: truncateText(referer, 1024), inline: false });
          }
          void sendDiscordEmbed(
            cfg,
            {
              title: 'New Website Chat Started',
              description: `A visitor started a chat on brivoson.com via **${nativeBot.name}**.`,
              color: 0x10b981,
              fields,
              footer: { text: `Session: ${conv.public_id} • brivoson.com native chat` },
              timestamp: new Date().toISOString(),
            },
            fetchFn
          );
        }

        return res.json({ reply: result.reply, bot: nativeBot.slug, mode: 'native', tools_used: result.tools_used });
      } catch (err) {
        const status = err.status === 429 ? 429 : err.status === 402 ? 402 : 502;
        return res.status(status).json({ error: err.message || 'Unable to reach assistant right now.' });
      }
    }

    // 2. Fallback to legacy external Chat Hub proxy if configured
    if (!cfg.chatBotToken) {
      return res.status(503).json({ error: 'chat_unconfigured' });
    }

    let convId = verifySignedValue(req.cookies?.[CONV_COOKIE], cfg.cookieSecret);
    let startedNewChat = false;
    try {
      if (!convId) {
        const conv = await chatFetch('/api/external/conversation', { method: 'POST' });
        convId = conv.publicId || String(conv.id);
        startedNewChat = true;
      }

      let data;
      try {
        data = await chatFetch('/api/external/messages', {
          method: 'POST',
          body: JSON.stringify({ conversationId: convId, content }),
        });
      } catch (err) {
        if (err.status === 404) {
          const conv = await chatFetch('/api/external/conversation', { method: 'POST' });
          convId = conv.publicId || String(conv.id);
          startedNewChat = true;
          data = await chatFetch('/api/external/messages', {
            method: 'POST',
            body: JSON.stringify({ conversationId: convId, content }),
          });
        } else {
          throw err;
        }
      }

      if (startedNewChat) {
        setConvCookie(res, convId);
      }

      const assistantMsgs = (data.messages || []).filter((m) => m.role === 'assistant');
      const reply = assistantMsgs.map((m) => m.content).filter(Boolean).join('\n\n') || 'Thanks! How else can I help?';

      if (startedNewChat) {
        const referer = req.get('referer');
        const fields = [
          { name: "Visitor's First Message", value: truncateText(content, 1024), inline: false },
          { name: 'Bot Reply', value: truncateText(reply, 1024), inline: false },
        ];
        if (referer) {
          fields.push({ name: 'Page', value: truncateText(referer, 1024), inline: false });
        }
        void sendDiscordEmbed(
          cfg,
          {
            title: 'New Website Chat Started',
            description: 'A visitor started a chat on brivoson.com. View full thread in [Chat Hub](https://chat.brivoson.com).',
            color: 0x10b981,
            fields,
            footer: { text: `Session: ${convId} • brivoson.com chat` },
            timestamp: new Date().toISOString(),
          },
          fetchFn
        );
      }

      res.json({ reply });
    } catch (err) {
      const status = err.status === 429 ? 429 : 502;
      res.status(status).json({ error: err.message || 'Unable to reach assistant right now.' });
    }
  });

  // POST /api/contact — save audit request to data/inquiries.jsonl and email owner if SMTP is configured.
  app.post('/api/contact', async (req, res) => {
    const body = req.body || {};
    // Honeypot check: bots filling hidden `website` field get silent fake success.
    if (body.website) {
      return res.json({ ok: true, id: `BV-${Date.now().toString(36).toUpperCase()}` });
    }
    if (!contactLimiter(clientIp(req))) {
      return res.status(429).json({ error: 'Too many requests — please wait a minute and try again.' });
    }

    const name = String(body.name || '').trim();
    const business = String(body.business || '').trim();
    const email = String(body.email || '').trim();
    const phone = String(body.phone || '').trim();
    const industry = String(body.industry || '').trim();
    const interest = String(body.interest || '').trim();
    const message = String(body.message || '').trim();

    if (!name || !email || !message) {
      return res.status(400).json({ error: 'Name, email, and message are required.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const id = `BV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const record = {
      id,
      name,
      business,
      email,
      phone,
      industry,
      interest,
      message,
      created_at: new Date().toISOString(),
    };

    try {
      fs.appendFileSync(inquiriesFile, JSON.stringify(record) + '\n', 'utf8');
    } catch (err) {
      console.error('[brivoson] failed to persist inquiry:', err);
      return res.status(500).json({ error: 'Unable to save request right now. Please email phil@brivoson.com.' });
    }

    const contactFields = [
      { name: 'Name', value: truncateText(name, 1024), inline: true },
      business ? { name: 'Business', value: truncateText(business, 1024), inline: true } : null,
      { name: 'Email', value: truncateText(email, 1024), inline: true },
      phone ? { name: 'Phone', value: truncateText(phone, 1024), inline: true } : null,
      industry ? { name: 'Industry', value: truncateText(industry, 1024), inline: false } : null,
      interest ? { name: 'Interest', value: truncateText(interest, 1024), inline: false } : null,
      { name: 'Message', value: truncateText(message, 1024), inline: false },
    ].filter(Boolean);

    void sendDiscordEmbed(
      cfg,
      {
        title: truncateText(`New Audit Request — ${business || name}`, 256),
        color: 0x2563eb,
        fields: contactFields,
        footer: { text: `Ref: ${id} • brivoson.com/contact` },
        timestamp: record.created_at,
      },
      fetchFn
    );

    if (mailer && cfg.ownerEmail) {
      const text = [
        `New Brivoson Audit Request (${id})`,
        `Name: ${name}`,
        business ? `Business: ${business}` : null,
        `Email: ${email}`,
        phone ? `Phone: ${phone}` : null,
        industry ? `Industry: ${industry}` : null,
        interest ? `Interest: ${interest}` : null,
        '',
        message,
      ]
        .filter((x) => x !== null)
        .join('\n');

      mailer
        .sendMail({
          from: cfg.smtp.from,
          to: cfg.ownerEmail,
          replyTo: email,
          subject: `DFW AI Audit Request — ${business || name} (${id})`,
          text,
        })
        .catch((err) => console.error('[brivoson] inquiry email failed:', err.message));
    }

    res.status(201).json({ ok: true, id });
  });

  return app;
}

if (require.main === module) {
  const app = createApp();
  app.listen(config.port, config.host, () => {
    console.log(`brivoson-website listening on http://${config.host}:${config.port}`);
  });
}

module.exports = { createApp };

const express = require('express');
const { requireAuth, requirePermission } = require('../lib/auth');
const { hasPermission, logAudit } = require('../lib/tokens');

const COMPANY_PROJECTS = new Set([
  'brivoson',
  'brivoson-website',
  'brivoson-staging',
  'story',
  'salas',
  'salas-staging',
  'task',
  'dashboard',
  'nginx',
  'nginx-error',
  'nginx-access',
]);

const PERSONAL_PROJECTS = new Set(['finance', 'chat', 'luke', 'bug_tracker']);

const ALIASES = {
  brivoson: 'brivoson-website',
};

function resolveOpsTarget(raw, isSuperAdmin) {
  const key = String(raw || '').trim().toLowerCase();
  if (!key) return null;
  const normalized = ALIASES[key] || key;
  if (COMPANY_PROJECTS.has(key) || COMPANY_PROJECTS.has(normalized)) {
    return { id: normalized, personal: false };
  }
  if (PERSONAL_PROJECTS.has(normalized)) {
    return isSuperAdmin ? { id: normalized, personal: true } : { forbidden: true };
  }
  return null;
}

function createOpsRouter(cfg) {
  const router = express.Router();
  const fetchFn = cfg.fetchImpl || fetch;

  router.use(requireAuth, requirePermission('deploy:trigger'));

  function getDashboardConfig() {
    const deployKey = (cfg.dashboardDeployApiKey || process.env.DASHBOARD_DEPLOY_API_KEY || '').trim();
    const baseUrl = (cfg.dashboardBaseUrl || process.env.DASHBOARD_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, '');
    return { deployKey, baseUrl };
  }

  async function proxyJson(res, method, targetPath, body) {
    const { deployKey, baseUrl } = getDashboardConfig();
    if (!deployKey) {
      return res.status(503).json({ error: 'ops proxy not configured on server (missing DASHBOARD_DEPLOY_API_KEY)' });
    }
    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}${targetPath}`, {
        method,
        headers: {
          Authorization: `Bearer ${deployKey}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard ops service: ${err.message}` });
    }
    const text = await upstream.text().catch(() => '');
    let data = {};
    try { data = JSON.parse(text); } catch { data = { error: text }; }
    return res.status(upstream.status).json(data);
  }

  // GET /api/portal/admin/ops/logs/:target?lines=200
  router.get('/logs/:target', async (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveOpsTarget(req.params.target, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown log target "${req.params.target}"` });
    if (resolved.forbidden) return res.status(403).json({ error: 'super admin permission required for personal projects' });

    const lines = Math.max(1, Math.min(2000, parseInt(req.query.lines, 10) || 200));
    return proxyJson(res, 'GET', `/api/ops/logs/${encodeURIComponent(resolved.id)}?lines=${lines}`);
  });

  // GET /api/portal/admin/ops/status
  router.get('/status', async (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const { deployKey, baseUrl } = getDashboardConfig();
    if (!deployKey) return res.status(503).json({ error: 'ops proxy not configured on server' });
    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/ops/status`, {
        headers: { Authorization: `Bearer ${deployKey}` },
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard ops service: ${err.message}` });
    }
    const data = await upstream.json().catch(() => ({}));
    if (upstream.ok && !isSuperAdmin && Array.isArray(data.services)) {
      data.services = data.services.filter((s) => !PERSONAL_PROJECTS.has(s.id));
    }
    return res.status(upstream.status).json(data);
  });

  // GET /api/portal/admin/ops/status/:project
  router.get('/status/:project', async (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveOpsTarget(req.params.project, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown project "${req.params.project}"` });
    if (resolved.forbidden) return res.status(403).json({ error: 'super admin permission required for personal projects' });
    return proxyJson(res, 'GET', `/api/ops/status/${encodeURIComponent(resolved.id)}`);
  });

  // POST /api/portal/admin/ops/restart/:project
  router.post('/restart/:project', async (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveOpsTarget(req.params.project, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown project "${req.params.project}"` });
    if (resolved.forbidden) return res.status(403).json({ error: 'super admin permission required for personal projects' });

    logAudit(req, {
      action: 'ops.restart',
      targetType: 'project',
      targetId: resolved.id,
      details: { auth_kind: req.authKind || 'session' },
    });
    return proxyJson(res, 'POST', `/api/ops/restart/${encodeURIComponent(resolved.id)}`, {});
  });

  // GET /api/portal/admin/ops/ssl
  router.get('/ssl', async (req, res) => {
    return proxyJson(res, 'GET', '/api/ops/ssl');
  });

  // POST /api/portal/admin/ops/ssl/:action (issue | install | renew)
  router.post('/ssl/:action', async (req, res) => {
    const action = String(req.params.action || '').trim().toLowerCase();
    logAudit(req, {
      action: `ops.ssl.${action}`,
      targetType: 'domain',
      targetId: String((req.body && req.body.domain) || 'all'),
      details: { dryRun: Boolean(req.body && req.body.dryRun), auth_kind: req.authKind || 'session' },
    });
    return proxyJson(res, 'POST', `/api/ops/ssl/${encodeURIComponent(action)}`, req.body || {});
  });

  // POST /api/portal/admin/ops/nginx/reload
  router.post('/nginx/reload', async (req, res) => {
    logAudit(req, {
      action: 'ops.nginx.reload',
      targetType: 'service',
      targetId: 'nginx',
      details: { auth_kind: req.authKind || 'session' },
    });
    return proxyJson(res, 'POST', '/api/ops/nginx/reload', {});
  });

  // POST /api/portal/admin/ops/reset-db/:project
  router.post('/reset-db/:project', async (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveOpsTarget(req.params.project, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown project "${req.params.project}"` });
    if (resolved.forbidden) return res.status(403).json({ error: 'super admin permission required for personal projects' });

    logAudit(req, {
      action: 'ops.reset_db',
      targetType: 'project',
      targetId: resolved.id,
      details: { auth_kind: req.authKind || 'session' },
    });
    return proxyJson(res, 'POST', `/api/ops/reset-db/${encodeURIComponent(resolved.id)}`, {});
  });

  return router;
}

module.exports = createOpsRouter;

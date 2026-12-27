const express = require('express');
const { requireAuth, requirePermission } = require('../lib/auth');
const { hasPermission, logAudit } = require('../lib/tokens');

// Company projects deployable by any Admin with `deploy:trigger`.
const COMPANY_DEPLOY_PROJECTS = [
  { id: 'brivoson-website', aliases: ['brivoson', 'brivoson-website'], name: 'Brivoson Website (brivoson.com)' },
  { id: 'story', aliases: ['story'], name: 'Story (unboundedtales.com)' },
  { id: 'salas', aliases: ['salas'], name: 'Salas Mobile Mechanic (salasmobilemechanic.com)' },
  { id: 'task', aliases: ['task'], name: 'Task Tracker (task.brivoson.com)' },
  { id: 'dashboard', aliases: ['dashboard'], name: 'VPS Dashboard (dashboard.brivoson.com)' },
];

// Personal projects restricted strictly to Super Admins (requires `secrets:manage`).
const PERSONAL_DEPLOY_PROJECTS = [
  { id: 'finance', aliases: ['finance'], name: 'Finance (personal)' },
  { id: 'chat', aliases: ['chat'], name: 'Chat Hub (personal)' },
  { id: 'luke', aliases: ['luke'], name: 'Luke (personal)' },
];

function resolveProject(rawId, isSuperAdmin) {
  const key = String(rawId || '').trim().toLowerCase();
  if (!key) return null;
  const companyHit = COMPANY_DEPLOY_PROJECTS.find((p) => p.id === key || p.aliases.includes(key));
  if (companyHit) return { ...companyHit, personal: false };
  const personalHit = PERSONAL_DEPLOY_PROJECTS.find((p) => p.id === key || p.aliases.includes(key));
  if (personalHit) return isSuperAdmin ? { ...personalHit, personal: true } : { forbidden: true };
  return null;
}

function createDeployRouter(cfg) {
  const router = express.Router();
  const fetchFn = cfg.fetchImpl || fetch;

  router.use(requireAuth, requirePermission('deploy:trigger'));

  // GET /api/portal/admin/deploy/projects
  router.get('/projects', (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const list = isSuperAdmin
      ? [
          ...COMPANY_DEPLOY_PROJECTS.map((p) => ({ id: p.id, name: p.name, scope: 'company' })),
          ...PERSONAL_DEPLOY_PROJECTS.map((p) => ({ id: p.id, name: p.name, scope: 'personal' })),
        ]
      : COMPANY_DEPLOY_PROJECTS.map((p) => ({ id: p.id, name: p.name, scope: 'company' }));
    res.json({ projects: list });
  });

  // POST /api/portal/admin/deploy/:id — streams SSE deploy logs from local VPS dashboard without SSH.
  router.post('/:id', async (req, res) => {
    const deployKey = (cfg.dashboardDeployApiKey || process.env.DASHBOARD_DEPLOY_API_KEY || '').trim();
    const baseUrl = (cfg.dashboardBaseUrl || process.env.DASHBOARD_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, '');
    if (!deployKey) {
      return res.status(503).json({ error: 'deploy proxy not configured on server (missing DASHBOARD_DEPLOY_API_KEY)' });
    }

    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveProject(req.params.id, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown deploy project "${req.params.id}"` });
    if (resolved.forbidden) {
      return res.status(403).json({ error: 'super admin permission required to deploy personal projects' });
    }

    logAudit(req, {
      action: 'deploy.trigger',
      targetType: 'project',
      targetId: resolved.id,
      details: { project_name: resolved.name, auth_kind: req.authKind || 'session' },
    });

    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/deploy/${encodeURIComponent(resolved.id)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${deployKey}` },
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard deploy service: ${err.message}` });
    }

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      return res.status(upstream.status).json({ error: errText || `upstream deploy error (${upstream.status})` });
    }

    res.status(200);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    if (!upstream.body) {
      return res.end();
    }

    try {
      for await (const chunk of upstream.body) {
        if (res.writableEnded) break;
        res.write(chunk);
      }
    } catch (err) {
      if (!res.writableEnded) {
        res.write(`event: error\ndata: ${JSON.stringify(err.message || 'stream interrupted')}\n\n`);
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}

module.exports = createDeployRouter;

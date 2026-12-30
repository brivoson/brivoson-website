const express = require('express');
const { requireAuth, requirePermission } = require('../lib/auth');
const { hasPermission, logAudit } = require('../lib/tokens');

// Company projects deployable by any Admin with `deploy:trigger`.
const COMPANY_DEPLOY_PROJECTS = [
  {
    id: 'brivoson-website',
    aliases: ['brivoson', 'brivoson-website'],
    name: 'Brivoson Website (brivoson.com)',
    env: 'prod',
    stagingId: 'brivoson-staging',
    stagingUrl: 'https://staging.brivoson.com',
  },
  {
    id: 'brivoson-staging',
    aliases: ['brivoson-staging'],
    name: 'Brivoson Staging (staging.brivoson.com)',
    env: 'staging',
    stagingFor: 'brivoson-website',
  },
  { id: 'story', aliases: ['story'], name: 'Story (unboundedtales.com)', env: 'prod' },
  {
    id: 'salas',
    aliases: ['salas'],
    name: 'Salas Mobile Mechanic (salasmobilemechanic.com)',
    env: 'prod',
    stagingId: 'salas-staging',
    stagingUrl: 'https://staging.salasmobilemechanic.com',
  },
  {
    id: 'salas-staging',
    aliases: ['salas-staging'],
    name: 'Salas Staging (staging.salasmobilemechanic.com)',
    env: 'staging',
    stagingFor: 'salas',
  },
  { id: 'task', aliases: ['task'], name: 'Task Tracker (task.brivoson.com)', env: 'prod' },
  { id: 'dashboard', aliases: ['dashboard'], name: 'VPS Dashboard (dashboard.brivoson.com)', env: 'prod' },
];

// Personal projects restricted strictly to Super Admins (requires `secrets:manage`).
const PERSONAL_DEPLOY_PROJECTS = [
  { id: 'finance', aliases: ['finance'], name: 'Finance (personal)', env: 'prod' },
  { id: 'chat', aliases: ['chat'], name: 'Chat Hub (personal)', env: 'prod' },
  { id: 'luke', aliases: ['luke'], name: 'Luke (personal)', env: 'prod' },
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

async function streamUpstreamSse(upstream, res) {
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

  // Keep SSE stream alive through reverse proxies during silent steps (e.g. systemctl restart)
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    } else {
      clearInterval(heartbeat);
    }
  }, 15_000);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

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
    clearInterval(heartbeat);
    if (!res.writableEnded) res.end();
  }
}

function createDeployRouter(cfg) {
  const router = express.Router();
  const fetchFn = cfg.fetchImpl || fetch;

  router.use(requireAuth, requirePermission('deploy:trigger'));

  function getDashboardConfig() {
    const deployKey = (cfg.dashboardDeployApiKey || process.env.DASHBOARD_DEPLOY_API_KEY || '').trim();
    const baseUrl = (cfg.dashboardBaseUrl || process.env.DASHBOARD_BASE_URL || 'http://127.0.0.1:3010').replace(/\/+$/, '');
    return { deployKey, baseUrl };
  }

  // GET /api/portal/admin/deploy/projects
  router.get('/projects', (req, res) => {
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const mapProj = (p, scope) => ({
      id: p.id,
      name: p.name,
      scope,
      env: p.env || 'prod',
      ...(p.stagingId ? { stagingId: p.stagingId } : {}),
      ...(p.stagingUrl ? { stagingUrl: p.stagingUrl } : {}),
      ...(p.stagingFor ? { stagingFor: p.stagingFor } : {}),
    });
    const list = isSuperAdmin
      ? [
          ...COMPANY_DEPLOY_PROJECTS.map((p) => mapProj(p, 'company')),
          ...PERSONAL_DEPLOY_PROJECTS.map((p) => mapProj(p, 'personal')),
        ]
      : COMPANY_DEPLOY_PROJECTS.map((p) => mapProj(p, 'company'));
    res.json({ projects: list });
  });

  // GET /api/portal/admin/deploy/:id/status — returns prod + staging SHAs and commit delta.
  router.get('/:id/status', async (req, res) => {
    const { deployKey, baseUrl } = getDashboardConfig();
    if (!deployKey) {
      return res.status(503).json({ error: 'deploy proxy not configured on server (missing DASHBOARD_DEPLOY_API_KEY)' });
    }
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveProject(req.params.id, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown deploy project "${req.params.id}"` });
    if (resolved.forbidden) {
      return res.status(403).json({ error: 'super admin permission required for personal projects' });
    }

    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/deploy/${encodeURIComponent(resolved.id)}/status`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${deployKey}` },
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard deploy service: ${err.message}` });
    }

    const text = await upstream.text().catch(() => '');
    let data = {};
    try { data = JSON.parse(text); } catch { data = { error: text }; }
    return res.status(upstream.status).json(data);
  });

  // POST /api/portal/admin/deploy/:id/promote — promotes verified Staging SHA to Production.
  router.post('/:id/promote', async (req, res) => {
    const { deployKey, baseUrl } = getDashboardConfig();
    if (!deployKey) {
      return res.status(503).json({ error: 'deploy proxy not configured on server (missing DASHBOARD_DEPLOY_API_KEY)' });
    }
    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveProject(req.params.id, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown deploy project "${req.params.id}"` });
    if (resolved.forbidden) {
      return res.status(403).json({ error: 'super admin permission required to promote personal projects' });
    }

    const sha = req.body && req.body.sha ? String(req.body.sha).trim() : '';
    logAudit(req, {
      action: 'deploy.promote',
      targetType: 'project',
      targetId: resolved.id,
      details: { project_name: resolved.name, sha: sha || null, auth_kind: req.authKind || 'session' },
    });

    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/deploy/${encodeURIComponent(resolved.id)}/promote`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${deployKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(sha ? { sha } : {}),
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard deploy service: ${err.message}` });
    }

    return streamUpstreamSse(upstream, res);
  });

  // POST /api/portal/admin/deploy/:id — streams SSE deploy logs from local VPS dashboard without SSH.
  router.post('/:id', async (req, res) => {
    const { deployKey, baseUrl } = getDashboardConfig();
    if (!deployKey) {
      return res.status(503).json({ error: 'deploy proxy not configured on server (missing DASHBOARD_DEPLOY_API_KEY)' });
    }

    const isSuperAdmin = hasPermission(req.user, 'secrets:manage', req.tokenScopes);
    const resolved = resolveProject(req.params.id, isSuperAdmin);
    if (!resolved) return res.status(404).json({ error: `unknown deploy project "${req.params.id}"` });
    if (resolved.forbidden) {
      return res.status(403).json({ error: 'super admin permission required to deploy personal projects' });
    }

    const sha = req.body && req.body.sha ? String(req.body.sha).trim() : '';
    logAudit(req, {
      action: 'deploy.trigger',
      targetType: 'project',
      targetId: resolved.id,
      details: { project_name: resolved.name, env: resolved.env || 'prod', sha: sha || null, auth_kind: req.authKind || 'session' },
    });

    let upstream;
    try {
      upstream = await fetchFn(`${baseUrl}/api/deploy/${encodeURIComponent(resolved.id)}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${deployKey}`, ...(sha ? { 'Content-Type': 'application/json' } : {}) },
        ...(sha ? { body: JSON.stringify({ sha }) } : {}),
      });
    } catch (err) {
      return res.status(502).json({ error: `unable to reach local dashboard deploy service: ${err.message}` });
    }

    return streamUpstreamSse(upstream, res);
  });

  return router;
}

module.exports = createDeployRouter;

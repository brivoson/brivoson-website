const express = require('express');
const { db } = require('../lib/db');
const { requireAuth, requireAdmin, getUserProjects, canAccessProject } = require('../lib/auth');
const {
  sha256Hex,
  generateSigningToken,
  isDocumentExpired,
  getDocumentPdfBuffer,
  sanitizePdfFilename,
} = require('../lib/documents');
const { renderPdfBuffer } = require('../lib/documentPdf');
const {
  isStripeConfigured,
  getStripeMode,
  getStripeClient,
  formatInvoiceSummary,
  formatPaymentMethodSummary,
  ensureStripeCustomerForProject,
} = require('../lib/stripeClient');

const router = express.Router();

const UMAMI_URL = (process.env.UMAMI_URL || 'http://127.0.0.1:3040').replace(/\/+$/, '');
const UMAMI_USER = process.env.UMAMI_USER || 'admin';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,48}$/;

function slugify(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function canEditProjectWiki(user, project) {
  if (!user || !project) return false;
  return user.role === 'admin' || project.member_role === 'owner';
}

const RANGE_MS = {
  '24h': 24 * 3600 * 1000,
  '7d': 7 * 86400 * 1000,
  '30d': 30 * 86400 * 1000,
  '90d': 90 * 86400 * 1000,
};

let cachedToken = null;
let loginPromise = null;

function parseRange(raw) {
  const range = Object.prototype.hasOwnProperty.call(RANGE_MS, raw) ? raw : '7d';
  const endAt = Date.now();
  const startAt = endAt - RANGE_MS[range];
  const unit = range === '24h' ? 'hour' : 'day';
  return { range, startAt, endAt, unit };
}

function statVal(v) {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && typeof v.value === 'number') return v.value;
  return 0;
}

function normalizeStats(raw) {
  const pageviews = statVal(raw?.pageviews);
  const visitors = statVal(raw?.visitors ?? raw?.uniques);
  const visits = statVal(raw?.visits);
  const bounces = statVal(raw?.bounces);
  const totaltime = statVal(raw?.totaltime);
  return {
    pageviews,
    visitors,
    visits,
    bounces,
    totaltime,
    bounceRate: visits > 0 ? Math.min(100, Math.round((bounces / visits) * 100)) : 0,
    avgVisitSec: visits > 0 ? Math.round(totaltime / visits) : 0,
  };
}

function normalizeActive(raw) {
  if (typeof raw?.visitors === 'number') return raw.visitors;
  if (Array.isArray(raw) && raw[0] && typeof raw[0].x === 'number') return raw[0].x;
  return 0;
}

async function umamiLogin() {
  const password = process.env.UMAMI_PASS;
  if (!password) {
    const err = new Error('Analytics backend is not configured yet (UMAMI_PASS missing).');
    err.status = 503;
    throw err;
  }
  if (loginPromise) return loginPromise;
  loginPromise = (async () => {
    const r = await fetch(`${UMAMI_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: UMAMI_USER, password }),
    });
    if (!r.ok) {
      const err = new Error(`Umami login failed (${r.status})`);
      err.status = 502;
      throw err;
    }
    const j = await r.json();
    cachedToken = j.token;
    return cachedToken;
  })();
  try {
    return await loginPromise;
  } finally {
    loginPromise = null;
  }
}

async function umamiFetch(apiPath) {
  let token = cachedToken || (await umamiLogin());
  let r = await fetch(`${UMAMI_URL}${apiPath}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (r.status === 401) {
    cachedToken = null;
    token = await umamiLogin();
    r = await fetch(`${UMAMI_URL}${apiPath}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  }
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    const err = new Error(`Umami ${apiPath} failed (${r.status}): ${body.slice(0, 200)}`);
    err.status = 502;
    throw err;
  }
  return r.json();
}

// GET /api/portal/projects — list projects accessible to the logged-in user.
router.get('/projects', requireAuth, (req, res) => {
  res.json(getUserProjects(req.user));
});

// GET /api/portal/admin/projects — admin overview of all projects with member & wiki counts.
router.get('/admin/projects', requireAuth, requireAdmin, (_req, res) => {
  const projects = db
    .prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM portal_wiki_pages w WHERE w.project_slug = p.slug) AS wiki_page_count,
              (SELECT COUNT(*) FROM portal_project_members m WHERE m.project_slug = p.slug) AS member_count
       FROM portal_projects p
       ORDER BY p.name COLLATE NOCASE`
    )
    .all();

  const members = db
    .prepare(
      `SELECT m.project_slug, m.role, u.id, u.username, u.display_name, u.email, u.status
       FROM portal_project_members m
       JOIN users u ON u.id = m.user_id
       ORDER BY u.username COLLATE NOCASE`
    )
    .all();

  const membersByProject = new Map();
  for (const m of members) {
    if (!membersByProject.has(m.project_slug)) membersByProject.set(m.project_slug, []);
    membersByProject.get(m.project_slug).push(m);
  }

  res.json(
    projects.map((p) => ({
      ...p,
      members: membersByProject.get(p.slug) || [],
    }))
  );
});

// POST /api/portal/projects — admin creates a client portal project.
router.post('/projects', requireAuth, requireAdmin, (req, res) => {
  const {
    slug = '',
    name = '',
    domain = '',
    umami_website_id = '',
    plan_label = 'Managed Site & Support',
  } = req.body || {};

  const cleanSlug = String(slug).trim().toLowerCase();
  const cleanName = String(name).trim();
  const cleanDomain = String(domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const cleanUmami = String(umami_website_id).trim();
  const cleanPlan = String(plan_label || 'Managed Site & Support').trim();

  if (!SLUG_RE.test(cleanSlug) || cleanSlug === 'admin') {
    return res.status(400).json({ error: 'slug must be lowercase letters, digits, or hyphens (e.g. salas) and cannot be "admin"' });
  }
  if (!cleanName) return res.status(400).json({ error: 'project name is required' });
  if (cleanUmami && !UUID_RE.test(cleanUmami)) {
    return res.status(400).json({ error: 'umami_website_id must be a valid UUID' });
  }

  const exists = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(cleanSlug);
  if (exists) return res.status(409).json({ error: 'a project with that slug already exists' });

  db.prepare(
    `INSERT INTO portal_projects (slug, name, domain, umami_website_id, plan_label)
     VALUES (?, ?, ?, ?, ?)`
  ).run(cleanSlug, cleanName, cleanDomain, cleanUmami, cleanPlan);

  // Seed a starter wiki overview page for the new project.
  db.prepare(
    `INSERT OR IGNORE INTO portal_wiki_pages (project_slug, slug, title, content, category, sort_order, updated_by)
     VALUES (?, 'overview', 'Project Overview', ?, 'General', 10, ?)`
  ).run(
    cleanSlug,
    `# ${cleanName}\n\nWelcome to the **${cleanName}** project wiki.\n\n${cleanDomain ? `- **Live Website:** https://${cleanDomain}\n` : ''}- **Support Contact:** phil@brivoson.com\n`,
    req.user.username
  );

  res.status(201).json(db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(cleanSlug));
});

// PATCH /api/portal/projects/:slug — admin updates a project.
router.patch('/projects/:slug', requireAuth, requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(req.params.slug);
  if (!existing) return res.status(404).json({ error: 'project not found' });

  const { name, domain, umami_website_id, plan_label, stripe_customer_id } = req.body || {};
  if (umami_website_id !== undefined && umami_website_id !== '' && !UUID_RE.test(String(umami_website_id).trim())) {
    return res.status(400).json({ error: 'umami_website_id must be a valid UUID' });
  }

  db.prepare(
    `UPDATE portal_projects
     SET name = ?, domain = ?, umami_website_id = ?, plan_label = ?, stripe_customer_id = ?
     WHERE slug = ?`
  ).run(
    name !== undefined ? String(name).trim() || existing.name : existing.name,
    domain !== undefined ? String(domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '') : existing.domain,
    umami_website_id !== undefined ? String(umami_website_id).trim() : existing.umami_website_id,
    plan_label !== undefined ? String(plan_label).trim() : existing.plan_label,
    stripe_customer_id !== undefined ? String(stripe_customer_id).trim() : existing.stripe_customer_id,
    existing.slug
  );

  res.json(db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(existing.slug));
});

// DELETE /api/portal/projects/:slug — admin removes a project.
router.delete('/projects/:slug', requireAuth, requireAdmin, (req, res) => {
  const existing = db.prepare('SELECT slug FROM portal_projects WHERE slug = ?').get(req.params.slug);
  if (!existing) return res.status(404).json({ error: 'project not found' });
  db.prepare('DELETE FROM portal_projects WHERE slug = ?').run(existing.slug);
  res.status(204).end();
});

// GET /api/portal/projects/:slug/analytics — live Umami analytics for an authorized project.
router.get('/projects/:slug/analytics', requireAuth, async (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });
  if (!project.umami_website_id || !UUID_RE.test(project.umami_website_id)) {
    return res.status(404).json({ error: 'analytics is not linked to this project yet' });
  }

  try {
    const id = project.umami_website_id;
    const { range, startAt, endAt, unit } = parseRange(req.query.range);
    const qs = `startAt=${startAt}&endAt=${endAt}`;

    const [rawStats, rawActive, pvRes, pages, referrers, countries, browsers, devices] = await Promise.all([
      umamiFetch(`/api/websites/${id}/stats?${qs}`),
      umamiFetch(`/api/websites/${id}/active`),
      umamiFetch(`/api/websites/${id}/pageviews?${qs}&unit=${unit}&timezone=UTC`),
      umamiFetch(`/api/websites/${id}/metrics?${qs}&type=path&limit=15`),
      umamiFetch(`/api/websites/${id}/metrics?${qs}&type=referrer&limit=15`),
      umamiFetch(`/api/websites/${id}/metrics?${qs}&type=country&limit=15`),
      umamiFetch(`/api/websites/${id}/metrics?${qs}&type=browser&limit=10`),
      umamiFetch(`/api/websites/${id}/metrics?${qs}&type=device&limit=10`),
    ]);

    res.json({
      project: { slug: project.slug, name: project.name, domain: project.domain },
      range,
      unit,
      stats: normalizeStats(rawStats),
      active: normalizeActive(rawActive),
      pageviews: Array.isArray(pvRes?.pageviews) ? pvRes.pageviews : [],
      sessions: Array.isArray(pvRes?.sessions) ? pvRes.sessions : [],
      pages: Array.isArray(pages) ? pages : [],
      referrers: Array.isArray(referrers) ? referrers : [],
      countries: Array.isArray(countries) ? countries : [],
      browsers: Array.isArray(browsers) ? browsers : [],
      devices: Array.isArray(devices) ? devices : [],
    });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || 'Unable to load analytics right now.' });
  }
});

// --- Project Wiki (Scoped to Portal Project) ---

// GET /api/portal/projects/:slug/wiki — list wiki pages for an authorized project.
router.get('/projects/:slug/wiki', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const pages = db
    .prepare(
      `SELECT id, project_slug, slug, title, category, sort_order, updated_by, updated_at, created_at
       FROM portal_wiki_pages
       WHERE project_slug = ?
       ORDER BY category COLLATE NOCASE, sort_order, title COLLATE NOCASE`
    )
    .all(project.slug);

  res.json({
    pages,
    can_edit: canEditProjectWiki(req.user, project),
  });
});

// GET /api/portal/projects/:slug/wiki/:pageSlug — read one project wiki page.
router.get('/projects/:slug/wiki/:pageSlug', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const page = db
    .prepare('SELECT * FROM portal_wiki_pages WHERE project_slug = ? AND slug = ?')
    .get(project.slug, req.params.pageSlug);
  if (!page) return res.status(404).json({ error: 'wiki page not found' });

  res.json({ ...page, can_edit: canEditProjectWiki(req.user, project) });
});

// POST /api/portal/projects/:slug/wiki — create a wiki page (admin or project owner).
router.post('/projects/:slug/wiki', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });
  if (!canEditProjectWiki(req.user, project)) {
    return res.status(403).json({ error: 'edit permission is required to create wiki pages' });
  }

  const { title, slug: rawSlug, content = '', category = 'General', sort_order = 100 } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const pageSlug = slugify(rawSlug || cleanTitle);
  if (!cleanTitle || !pageSlug) return res.status(400).json({ error: 'title is required' });

  const exists = db
    .prepare('SELECT id FROM portal_wiki_pages WHERE project_slug = ? AND slug = ?')
    .get(project.slug, pageSlug);
  if (exists) return res.status(409).json({ error: `page "${pageSlug}" already exists in this project wiki` });

  const info = db
    .prepare(
      `INSERT INTO portal_wiki_pages (project_slug, slug, title, content, category, sort_order, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.slug,
      pageSlug,
      cleanTitle,
      String(content || ''),
      String(category || 'General').trim() || 'General',
      Number(sort_order) || 100,
      req.user.username
    );

  const created = db.prepare('SELECT * FROM portal_wiki_pages WHERE id = ?').get(info.lastInsertRowid);
  res.status(201).json({ ...created, can_edit: true });
});

// PUT /api/portal/projects/:slug/wiki/:pageSlug — update a project wiki page.
router.put('/projects/:slug/wiki/:pageSlug', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });
  if (!canEditProjectWiki(req.user, project)) {
    return res.status(403).json({ error: 'edit permission is required to update wiki pages' });
  }

  const page = db
    .prepare('SELECT * FROM portal_wiki_pages WHERE project_slug = ? AND slug = ?')
    .get(project.slug, req.params.pageSlug);
  if (!page) return res.status(404).json({ error: 'wiki page not found' });

  const { title, content, category, sort_order } = req.body || {};
  const nextTitle = title !== undefined ? String(title).trim() : page.title;
  if (!nextTitle) return res.status(400).json({ error: 'title cannot be empty' });

  db.prepare(
    `UPDATE portal_wiki_pages
     SET title = ?, content = ?, category = ?, sort_order = ?, updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextTitle,
    content !== undefined ? String(content) : page.content,
    category !== undefined ? String(category).trim() || 'General' : page.category,
    sort_order !== undefined ? Number(sort_order) || 100 : page.sort_order,
    req.user.username,
    page.id
  );

  const updated = db.prepare('SELECT * FROM portal_wiki_pages WHERE id = ?').get(page.id);
  res.json({ ...updated, can_edit: true });
});

// DELETE /api/portal/projects/:slug/wiki/:pageSlug — delete a project wiki page.
router.delete('/projects/:slug/wiki/:pageSlug', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });
  if (!canEditProjectWiki(req.user, project)) {
    return res.status(403).json({ error: 'edit permission is required to delete wiki pages' });
  }

  const page = db
    .prepare('SELECT id FROM portal_wiki_pages WHERE project_slug = ? AND slug = ?')
    .get(project.slug, req.params.pageSlug);
  if (!page) return res.status(404).json({ error: 'wiki page not found' });

  db.prepare('DELETE FROM portal_wiki_pages WHERE id = ?').run(page.id);
  res.status(204).end();
});

// --- Live Billing (Stripe Customer Portal & Invoices) ---
router.get('/projects/:slug/billing/summary', requireAuth, async (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const configured = isStripeConfigured();
  const mode = getStripeMode();
  const customerId = String(project.stripe_customer_id || '').trim();

  if (!configured) {
    return res.json({
      configured: false,
      mode,
      stripe_customer_id: customerId,
      plan_label: project.plan_label || 'Managed Website & Support',
      payment_method: null,
      invoices: [],
      open_balance_cents: 0,
      open_invoice_count: 0,
    });
  }

  if (!customerId) {
    return res.json({
      configured: true,
      mode,
      stripe_customer_id: '',
      plan_label: project.plan_label || 'Managed Website & Support',
      payment_method: null,
      invoices: [],
      open_balance_cents: 0,
      open_invoice_count: 0,
    });
  }

  try {
    const stripe = getStripeClient();
    const [customer, invList, pmList, subList] = await Promise.all([
      stripe.customers.retrieve(customerId, { expand: ['invoice_settings.default_payment_method'] }),
      stripe.invoices.list({ customer: customerId, limit: 25 }),
      stripe.paymentMethods.list({ customer: customerId, limit: 3 }).catch(() => ({ data: [] })),
      stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 10, expand: ['data.items.data.price.product'] }).catch(() => ({ data: [] })),
    ]);

    let defaultPm = null;
    if (customer && !customer.deleted) {
      const dpm = customer.invoice_settings?.default_payment_method;
      if (dpm && typeof dpm === 'object') {
        defaultPm = formatPaymentMethodSummary(dpm);
      } else if (pmList.data && pmList.data.length > 0) {
        defaultPm = formatPaymentMethodSummary(pmList.data[0]);
      }
    }

    const subscriptions = (subList.data || []).map((s) => {
      const item = s.items?.data?.[0];
      const price = item?.price;
      const prod = price?.product;
      const planName =
        (prod && typeof prod === 'object' && prod.name) ||
        price?.nickname ||
        s.description ||
        'Monthly Retainer';
      const periodEnd = item?.current_period_end || s.current_period_end || null;
      return {
        id: s.id,
        status: s.status,
        plan_name: planName,
        amount_cents: Number(price?.unit_amount || 0),
        currency: String(price?.currency || 'usd').toUpperCase(),
        interval: price?.recurring?.interval || 'month',
        current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
      };
    });

    const invoices = (invList.data || []).map(formatInvoiceSummary).filter(Boolean);
    const openInvoices = invoices.filter((i) => i.status === 'open');
    const openBalanceCents = openInvoices.reduce((sum, i) => sum + Number(i.amount_due || 0), 0);

    res.json({
      configured: true,
      mode,
      stripe_customer_id: customerId,
      plan_label: project.plan_label || 'Managed Website & Support',
      payment_method: defaultPm,
      subscriptions,
      invoices,
      open_balance_cents: openBalanceCents,
      open_invoice_count: openInvoices.length,
    });
  } catch (err) {
    console.error('Stripe billing summary error:', err.message);
    res.status(502).json({ error: `Unable to load Stripe billing summary: ${err.message}` });
  }
});

router.get('/projects/:slug/billing/invoices/:invoiceId/pdf', requireAuth, async (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  if (!isStripeConfigured()) {
    return res.status(503).json({ error: 'Stripe is not configured on this server.' });
  }

  const customerId = String(project.stripe_customer_id || '').trim();
  if (!customerId) {
    return res.status(404).json({ error: 'No Stripe billing profile is linked to this project.' });
  }

  const invoiceId = String(req.params.invoiceId || '').trim();
  if (!/^in_[A-Za-z0-9_]+$/.test(invoiceId)) {
    return res.status(400).json({ error: 'Invalid Stripe invoice ID.' });
  }

  try {
    const stripe = getStripeClient();
    const invoice = await stripe.invoices.retrieve(invoiceId);
    const invCustomerId = typeof invoice?.customer === 'string' ? invoice.customer : invoice?.customer?.id;
    if (!invoice || invCustomerId !== customerId) {
      return res.status(404).json({ error: 'Invoice not found for this project.' });
    }

    const pdfUrl = String(invoice.invoice_pdf || '').trim();
    if (!pdfUrl) {
      return res.status(404).json({ error: 'Invoice PDF is not available yet.' });
    }

    const parsed = new URL(pdfUrl);
    if (parsed.protocol !== 'https:' || !/(^|\.)stripe\.com$/i.test(parsed.hostname)) {
      return res.status(502).json({ error: 'Unexpected invoice PDF host.' });
    }

    const upstream = await fetch(pdfUrl, { redirect: 'follow' });
    if (!upstream.ok) {
      return res.status(502).json({ error: `Unable to fetch invoice PDF from Stripe (${upstream.status}).` });
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    const safeNum = String(invoice.number || invoice.id).replace(/[^A-Za-z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${safeNum}.pdf"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(buf);
  } catch (err) {
    console.error('Stripe invoice PDF proxy error:', err.message);
    res.status(502).json({ error: `Unable to load invoice PDF: ${err.message}` });
  }
});

router.post('/projects/:slug/billing/subscriptions/checkout', requireAuth, requireAdmin, async (req, res) => {
  const project = db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(req.params.slug);
  if (!project) return res.status(404).json({ error: 'project not found' });
  if (!isStripeConfigured()) {
    return res.status(503).json({ error: 'Stripe is not configured on this server.' });
  }

  const planName = String(req.body?.plan_name || '').trim() || 'Monthly Website & Support';
  const amountUsd = Number(req.body?.amount_usd);
  const email = String(req.body?.email || '').trim();
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    return res.status(400).json({ error: 'Monthly fee (USD) must be greater than 0.' });
  }

  const unitAmount = Math.round(amountUsd * 100);
  try {
    const stripe = getStripeClient();
    const customerId = await ensureStripeCustomerForProject({ db, project, email });
    const returnBase = (process.env.STRIPE_PORTAL_RETURN_URL || 'https://brivoson.com/portal').replace(/\/+$/, '');
    const projectUrl = `${returnBase}/${encodeURIComponent(project.slug)}`;

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [
        {
          price_data: {
            currency: 'usd',
            unit_amount: unitAmount,
            recurring: { interval: 'month' },
            product_data: {
              name: `${project.name} — ${planName}`,
            },
          },
          quantity: 1,
        },
      ],
      subscription_data: {
        metadata: {
          brivoson_project_slug: project.slug,
          plan_name: planName,
        },
      },
      metadata: {
        brivoson_project_slug: project.slug,
        plan_name: planName,
      },
      success_url: `${projectUrl}?billing=subscribed`,
      cancel_url: `${projectUrl}?billing=canceled`,
    });

    res.status(201).json({
      ok: true,
      stripe_customer_id: customerId,
      session_id: session.id,
      url: session.url,
    });
  } catch (err) {
    console.error('Stripe subscription checkout error:', err.message);
    res.status(502).json({ error: `Stripe subscription link failed: ${err.message}` });
  }
});

router.post('/projects/:slug/billing/customer', requireAuth, requireAdmin, async (req, res) => {
  const project = db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(req.params.slug);
  if (!project) return res.status(404).json({ error: 'project not found' });
  if (!isStripeConfigured()) {
    return res.status(503).json({ error: 'Stripe is not configured on this server.' });
  }
  try {
    const email = String(req.body?.email || '').trim();
    const customerId = await ensureStripeCustomerForProject({ db, project, email });
    res.json({ ok: true, stripe_customer_id: customerId });
  } catch (err) {
    console.error('Stripe create customer error:', err.message);
    res.status(502).json({ error: `Stripe customer setup failed: ${err.message}` });
  }
});

router.post('/projects/:slug/billing/invoices', requireAuth, requireAdmin, async (req, res) => {
  const project = db.prepare('SELECT * FROM portal_projects WHERE slug = ?').get(req.params.slug);
  if (!project) return res.status(404).json({ error: 'project not found' });
  if (!isStripeConfigured()) {
    return res.status(503).json({ error: 'Stripe is not configured on this server.' });
  }

  const description = String(req.body?.description || '').trim();
  const amountUsd = Number(req.body?.amount_usd);
  const daysUntilDue = Math.max(1, Math.min(90, Number(req.body?.days_until_due) || 15));
  const sendEmail = req.body?.send_email !== false;

  if (!description) return res.status(400).json({ error: 'Invoice description is required.' });
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
    return res.status(400).json({ error: 'Amount (USD) must be greater than 0.' });
  }

  const amountCents = Math.round(amountUsd * 100);
  try {
    const stripe = getStripeClient();
    const customerId = await ensureStripeCustomerForProject({ db, project, email: req.body?.email || '' });

    const draft = await stripe.invoices.create({
      customer: customerId,
      collection_method: 'send_invoice',
      days_until_due: daysUntilDue,
      description,
      auto_advance: true,
      metadata: {
        brivoson_project_slug: project.slug,
        created_by: req.user.username,
      },
    });

    await stripe.invoiceItems.create({
      customer: customerId,
      invoice: draft.id,
      amount: amountCents,
      currency: 'usd',
      description,
    });

    const finalized = await stripe.invoices.finalizeInvoice(draft.id);
    if (sendEmail && finalized.customer_email) {
      await stripe.invoices.sendInvoice(finalized.id).catch((e) => {
        console.warn('Stripe sendInvoice warning (invoice still finalized):', e.message);
      });
    }

    res.status(201).json({
      ok: true,
      stripe_customer_id: customerId,
      invoice: formatInvoiceSummary(finalized),
    });
  } catch (err) {
    console.error('Stripe create invoice error:', err.message);
    res.status(502).json({ error: `Stripe invoice creation failed: ${err.message}` });
  }
});

router.post('/projects/:slug/billing/portal-session', requireAuth, async (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  if (!isStripeConfigured()) {
    return res.json({
      stub: true,
      status: 'coming_soon',
      message: 'Stripe Billing Portal is not configured yet. Contact phil@brivoson.com for billing or invoice requests.',
    });
  }

  try {
    const stripe = getStripeClient();
    let customerId = String(project.stripe_customer_id || '').trim();
    if (!customerId) {
      if (req.user.role === 'admin') {
        customerId = await ensureStripeCustomerForProject({ db, project, email: req.user.email || '' });
      } else {
        return res.status(400).json({
          error: 'Your Stripe billing profile is not linked yet. Contact phil@brivoson.com to activate billing for this project.',
        });
      }
    }

    const returnUrl =
      (process.env.STRIPE_PORTAL_RETURN_URL || '').trim() ||
      `https://brivoson.com/portal/${encodeURIComponent(project.slug)}`;

    const session = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
    });

    res.json({ url: session.url, stripe_customer_id: customerId });
  } catch (err) {
    console.error('Stripe portal session error:', err.message);
    const msg = String(err.message || '');
    if (/portal configuration/i.test(msg) || /No configuration provided/i.test(msg)) {
      return res.status(502).json({
        error:
          'Stripe Customer Portal is not activated in your Stripe Dashboard yet. Activate it once at https://dashboard.stripe.com/settings/billing/portal and try again.',
      });
    }
    res.status(502).json({ error: `Stripe Billing Portal error: ${msg}` });
  }
});

// GET /api/portal/projects/:slug/ai-usage — customer-facing AI credit balance & per-bot monthly usage.
router.get('/projects/:slug/ai-usage', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);
  if (!acc) {
    return res.json({ configured: false, account: null, bots: [], recent_ledger: [] });
  }

  const allowance = Number(acc.monthly_credit_allowance || 0);
  const used = Number(acc.monthly_credits_used || 0);
  const monthlyRemaining = Math.max(0, allowance - used);
  const topup = Number(acc.topup_credits_balance || 0);

  const bots = db
    .prepare(
      `SELECT b.id, b.slug, b.name, b.model_id, b.enabled,
              (SELECT COUNT(*) FROM chatbot_messages m
               WHERE m.chatbot_id = b.id AND m.role = 'user' AND m.created_at >= datetime('now', 'start of month')) AS month_messages,
              (SELECT COALESCE(SUM(m.credits_charged), 0) FROM chatbot_messages m
               WHERE m.chatbot_id = b.id AND m.role = 'assistant' AND m.created_at >= datetime('now', 'start of month')) AS month_credits
       FROM chatbots b
       WHERE b.project_slug = ?
       ORDER BY b.name COLLATE NOCASE`
    )
    .all(project.slug)
    .map((b) => ({ ...b, enabled: Boolean(b.enabled) }));

  const recentLedger = db
    .prepare(
      `SELECT id, event_type, delta_credits, bucket, note, created_at
       FROM chatbot_credit_ledger
       WHERE project_slug = ?
       ORDER BY id DESC LIMIT 15`
    )
    .all(project.slug);

  res.json({
    configured: true,
    account: {
      tier: acc.tier,
      billing_status: acc.billing_status,
      monthly_credit_allowance: allowance,
      monthly_credits_used: used,
      monthly_credits_remaining: monthlyRemaining,
      topup_credits_balance: topup,
      total_credits_remaining: monthlyRemaining + topup,
      overage_policy: acc.overage_policy,
    },
    bots,
    recent_ledger: recentLedger,
  });
});

// PATCH /api/portal/projects/:slug/ai-plan — client self-serve AI plan tier, credit cap & pause/resume
const CLIENT_AI_TIERS = {
  starter: { allowance: 4900, price_usd: 49 },
  pro: { allowance: 10000, price_usd: 99 },
  business: { allowance: 20000, price_usd: 199 },
  scale: { allowance: 35000, price_usd: 349 },
};

router.patch('/projects/:slug/ai-plan', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);
  if (!acc) return res.status(404).json({ error: 'No AI chatbot account is configured for this project.' });

  const body = req.body || {};
  let nextTier = acc.tier || 'starter';
  let nextAllowance = Number(acc.monthly_credit_allowance || 4900);
  let nextStatus = acc.billing_status || 'active';
  let nextOverage = acc.overage_policy || 'hard_stop';

  if (body.tier && CLIENT_AI_TIERS[String(body.tier).toLowerCase()]) {
    nextTier = String(body.tier).toLowerCase();
    nextAllowance = CLIENT_AI_TIERS[nextTier].allowance;
  }
  if (body.monthly_credit_allowance !== undefined && body.monthly_credit_allowance !== '') {
    const customAllowance = Math.round(Number(body.monthly_credit_allowance));
    if (!Number.isFinite(customAllowance) || customAllowance < 100 || customAllowance > 200000) {
      return res.status(400).json({ error: 'Monthly credit limit must be between 100 and 200,000.' });
    }
    nextAllowance = customAllowance;
  }
  if (body.billing_status !== undefined) {
    const requested = String(body.billing_status).toLowerCase();
    if (requested === 'paused' || (requested === 'active' && acc.billing_status !== 'suspended')) {
      nextStatus = requested;
    }
  }
  if (body.overage_policy && ['hard_stop', 'use_topup_then_stop'].includes(String(body.overage_policy))) {
    nextOverage = String(body.overage_policy);
  }

  db.prepare(
    `UPDATE chatbot_accounts
     SET tier = ?, monthly_credit_allowance = ?, billing_status = ?, overage_policy = ?, updated_at = datetime('now')
     WHERE project_slug = ?`
  ).run(nextTier, nextAllowance, nextStatus, nextOverage, project.slug);

  const actor = req.user.display_name || req.user.username || 'client';
  db.prepare(
    `INSERT INTO chatbot_credit_ledger (project_slug, chatbot_id, event_type, delta_credits, bucket, note)
     VALUES (?, NULL, 'plan_update', 0, 'monthly', ?)`
  ).run(
    project.slug,
    `Updated by ${actor}: tier=${nextTier}, limit=${nextAllowance} cr/mo, status=${nextStatus}`
  );

  res.json({
    ok: true,
    tier: nextTier,
    monthly_credit_allowance: nextAllowance,
    billing_status: nextStatus,
    overage_policy: nextOverage,
  });
});

// GET /api/portal/projects/:slug/bot-settings — client-safe bot knowledge & per-bot instructions.
router.get('/projects/:slug/bot-settings', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const acc = db.prepare('SELECT client_knowledge FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);
  const bots = db
    .prepare(
      `SELECT id, slug, name, enabled, client_instructions
       FROM chatbots
       WHERE project_slug = ?
       ORDER BY name COLLATE NOCASE`
    )
    .all(project.slug)
    .map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      enabled: Boolean(b.enabled),
      client_instructions: b.client_instructions || '',
    }));

  const configured = Boolean(acc) || bots.length > 0;
  res.json({
    configured,
    client_knowledge: acc ? acc.client_knowledge || '' : '',
    bots,
  });
});

// PUT /api/portal/projects/:slug/bot-settings — save client business knowledge and/or a single bot's custom instructions.
router.put('/projects/:slug/bot-settings', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const body = req.body || {};

  if (body.client_knowledge !== undefined) {
    const knowledge = String(body.client_knowledge || '');
    if (knowledge.length > 16000) {
      return res.status(400).json({ error: 'Business knowledge must be 16,000 characters or fewer.' });
    }
    const existingAcc = db.prepare('SELECT id FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);
    if (existingAcc) {
      db.prepare(
        "UPDATE chatbot_accounts SET client_knowledge = ?, updated_at = datetime('now') WHERE project_slug = ?"
      ).run(knowledge, project.slug);
    } else {
      db.prepare('INSERT INTO chatbot_accounts (project_slug, client_knowledge) VALUES (?, ?)').run(
        project.slug,
        knowledge
      );
    }
  }

  if (body.bot && typeof body.bot === 'object') {
    const botId = Number(body.bot.id);
    if (!Number.isInteger(botId) || botId <= 0) {
      return res.status(400).json({ error: 'Invalid bot id.' });
    }
    const bot = db
      .prepare('SELECT id, enabled, client_instructions FROM chatbots WHERE id = ? AND project_slug = ?')
      .get(botId, project.slug);
    if (!bot) return res.status(404).json({ error: 'Assistant not found for this project.' });

    const nextInstructions =
      body.bot.client_instructions !== undefined
        ? String(body.bot.client_instructions || '')
        : bot.client_instructions || '';
    if (nextInstructions.length > 4000) {
      return res.status(400).json({ error: 'Custom instructions must be 4,000 characters or fewer.' });
    }
    const nextEnabled = body.bot.enabled !== undefined ? (body.bot.enabled ? 1 : 0) : bot.enabled;

    db.prepare(
      "UPDATE chatbots SET client_instructions = ?, enabled = ?, updated_at = datetime('now') WHERE id = ? AND project_slug = ?"
    ).run(nextInstructions, nextEnabled, botId, project.slug);
  }

  const acc = db.prepare('SELECT client_knowledge FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);
  const bots = db
    .prepare(
      `SELECT id, slug, name, enabled, client_instructions
       FROM chatbots
       WHERE project_slug = ?
       ORDER BY name COLLATE NOCASE`
    )
    .all(project.slug)
    .map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      enabled: Boolean(b.enabled),
      client_instructions: b.client_instructions || '',
    }));

  res.json({
    ok: true,
    configured: Boolean(acc) || bots.length > 0,
    client_knowledge: acc ? acc.client_knowledge || '' : '',
    bots,
  });
});

// --- Live Client-Visible Work Requests & Tasks ---
function nextClientTaskKey(projectSlug) {
  const prefix = String(projectSlug || 'task')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  const rows = db.prepare('SELECT task_key FROM tasks WHERE task_key LIKE ?').all(`${prefix}-%`);
  let maxN = 0;
  const re = new RegExp(`^${prefix}-(\\d+)$`);
  for (const r of rows) {
    const m = String(r.task_key || '').match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > maxN) maxN = n;
    }
  }
  return `${prefix}-${maxN + 1}`;
}

router.get('/projects/:slug/tickets', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const tasks = db
    .prepare(
      `SELECT id, task_key, project_slug, title, description, type, status, priority,
              due_date, approval_state, created_at, updated_at, closed_at
       FROM tasks
       WHERE project_slug = ? AND client_visible = 1 AND deleted_at IS NULL
       ORDER BY CASE status
         WHEN 'in_review' THEN 1
         WHEN 'in_progress' THEN 2
         WHEN 'todo' THEN 3
         WHEN 'backlog' THEN 4
         ELSE 5
       END, updated_at DESC, id DESC`
    )
    .all(project.slug);

  const notesStmt = db.prepare(
    `SELECT id, author, body, kind, created_at
     FROM task_notes
     WHERE task_id = ? AND client_visible = 1
     ORDER BY id ASC`
  );
  const isClientView = req.user.role !== 'admin' || req.query.preview === 'client';
  const docsStmt = db.prepare(
    `SELECT id, doc_key, title, status, client_visible, sent_at, completed_at
     FROM documents
     WHERE LOWER(source_task_key) = LOWER(?) AND status != 'voided'
       ${isClientView ? 'AND client_visible = 1' : ''}
     ORDER BY id DESC`
  );

  const hydrated = tasks.map((t) => ({
    ...t,
    notes: notesStmt.all(t.id),
    contracts: docsStmt.all(t.task_key).map((c) => ({ ...c, client_visible: Boolean(c.client_visible) })),
  }));

  res.json({ tickets: hydrated });
});

// GET /api/portal/projects/:slug/contracts — non-voided, customer-visible contracts linked to this project.
router.get('/projects/:slug/contracts', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const contracts = db
    .prepare(
      `SELECT d.id, d.doc_key, d.title, d.status, d.source_task_key,
              d.sent_at, d.completed_at, d.updated_at, d.created_at
       FROM documents d
       JOIN tasks t ON LOWER(t.task_key) = LOWER(d.source_task_key)
       WHERE t.project_slug = ?
         AND t.deleted_at IS NULL
         AND d.status != 'voided'
         AND d.client_visible = 1
       ORDER BY CASE d.status
         WHEN 'pending' THEN 1
         WHEN 'completed' THEN 2
         ELSE 3
       END, d.id DESC`
    )
    .all(project.slug);

  res.json({ contracts });
});

router.patch('/projects/:slug/contracts/:docId/visibility', requireAuth, requireAdmin, (req, res) => {
  const docId = Number(req.params.docId);
  if (!Number.isInteger(docId) || docId <= 0) return res.status(400).json({ error: 'invalid document id' });

  const doc = db.prepare('SELECT id, doc_key, source_task_key, client_visible FROM documents WHERE id = ?').get(docId);
  if (!doc) return res.status(404).json({ error: 'contract not found' });

  const nextVisible = req.body?.client_visible ? 1 : 0;
  db.prepare("UPDATE documents SET client_visible = ?, updated_at = datetime('now') WHERE id = ?").run(nextVisible, docId);
  res.json({ ok: true, id: doc.id, doc_key: doc.doc_key, client_visible: Boolean(nextVisible) });
});

router.get('/projects/:slug/contracts/:docId/pdf', requireAuth, async (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const docId = Number(req.params.docId);
  if (!Number.isInteger(docId) || docId <= 0) return res.status(400).json({ error: 'invalid document id' });

  const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND status != \'voided\'').get(docId);
  if (!doc) return res.status(404).json({ error: 'contract not found' });

  const linkedTask = db
    .prepare('SELECT id FROM tasks WHERE LOWER(task_key) = LOWER(?) AND project_slug = ? AND deleted_at IS NULL')
    .get(doc.source_task_key || '', project.slug);
  if (!linkedTask) return res.status(403).json({ error: 'you do not have access to this contract' });

  if (req.user.role !== 'admin' && !doc.client_visible) {
    return res.status(403).json({ error: 'this contract is not visible to clients yet' });
  }

  try {
    const rendered = await getDocumentPdfBuffer(doc.id);
    if (!rendered || !rendered.buffer) return res.status(404).json({ error: 'contract PDF not found' });
    const filename = sanitizePdfFilename(doc.title, doc.doc_key);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(rendered.buffer);
  } catch (err) {
    console.error('Portal contract PDF error:', err.message);
    res.status(500).json({ error: 'Unable to render contract PDF.' });
  }
});

router.post('/projects/:slug/tickets', requireAuth, (req, res) => {
  const project = canAccessProject(req.user, req.params.slug);
  if (!project) return res.status(403).json({ error: 'you do not have access to this project' });

  const title = String(req.body?.title || '').trim();
  const description = String(req.body?.description || '').trim();
  const rawPriority = String(req.body?.priority || 'normal').toLowerCase();
  const priority = ['low', 'normal', 'high', 'urgent'].includes(rawPriority) ? rawPriority : 'normal';

  if (!title) return res.status(400).json({ error: 'Request title is required.' });
  if (title.length > 200) return res.status(400).json({ error: 'Title must be 200 characters or fewer.' });

  const taskKey = nextClientTaskKey(project.slug);
  const actor = req.user.display_name || req.user.username || 'client';
  const info = db
    .prepare(
      `INSERT INTO tasks
        (task_key, project_slug, title, description, type, status, priority, assignee, due_date, labels_json, source, client_visible, created_by)
       VALUES (?, ?, ?, ?, 'work_request', 'backlog', ?, '', '', '[]', 'client', 1, ?)`
    )
    .run(taskKey, project.slug, title, description, priority, actor);

  const created = db
    .prepare(
      `SELECT id, task_key, project_slug, title, description, type, status, priority,
              due_date, approval_state, created_at, updated_at, closed_at
       FROM tasks WHERE id = ?`
    )
    .get(info.lastInsertRowid);

  res.status(201).json({
    ok: true,
    message: `Submitted request ${taskKey}. We'll review it and follow up shortly!`,
    ticket: { ...created, notes: [], contracts: [] },
  });
});

// GET /api/portal/pending-signatures — unsigned contracts waiting on the logged-in user (admins & customers).
router.get('/pending-signatures', requireAuth, (req, res) => {
  const email = String(req.user?.email || '').trim().toLowerCase();
  const username = String(req.user?.username || '').trim().toLowerCase();
  if (!email && !username) return res.json([]);

  const rows = db
    .prepare(
      `SELECT d.id AS document_id, d.doc_key, d.title, d.source_task_key, d.expires_at, d.sent_at,
              s.id AS signer_id, s.signer_key, s.name AS signer_name, s.email AS signer_email
       FROM document_signers s
       JOIN documents d ON d.id = s.document_id
       WHERE d.status = 'pending'
         AND s.status NOT IN ('signed', 'declined')
         AND ((? != '' AND LOWER(s.email) = ?) OR (? != '' AND LOWER(s.signer_key) = ?))
       ORDER BY d.sent_at DESC, d.id DESC`
    )
    .all(email, email, username, username)
    .filter((r) => !isDocumentExpired(r));

  res.json(rows);
});

// POST /api/portal/pending-signatures/:docId/open — issue a fresh signing link for the logged-in user.
router.post('/pending-signatures/:docId/open', requireAuth, (req, res) => {
  const email = String(req.user?.email || '').trim().toLowerCase();
  const username = String(req.user?.username || '').trim().toLowerCase();
  const docId = Number(req.params.docId);
  if (!Number.isInteger(docId) || docId <= 0) return res.status(400).json({ error: 'invalid document id' });

  const row = db
    .prepare(
      `SELECT d.id AS document_id, d.status, d.expires_at, s.id AS signer_id, s.status AS signer_status
       FROM document_signers s
       JOIN documents d ON d.id = s.document_id
       WHERE d.id = ?
         AND ((? != '' AND LOWER(s.email) = ?) OR (? != '' AND LOWER(s.signer_key) = ?))`
    )
    .get(docId, email, email, username, username);

  if (!row || row.status !== 'pending') return res.status(404).json({ error: 'Pending contract not found for your account.' });
  if (isDocumentExpired(row)) return res.status(410).json({ error: 'This contract has expired.' });
  if (row.signer_status === 'signed') return res.status(409).json({ error: 'You have already signed this contract.' });

  const rawToken = generateSigningToken();
  db.prepare('UPDATE document_signers SET token_hash = ? WHERE id = ?').run(sha256Hex(rawToken), row.signer_id);
  res.json({ signing_path: `/sign/${rawToken}` });
});

module.exports = router;

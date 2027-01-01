'use strict';

const Stripe = require('stripe');

const STRIPE_API_VERSION = '2026-06-24.dahlia';

let cachedKey = '';
let cachedClient = null;

function getStripeApiKey() {
  return String(process.env.STRIPE_SECRET_KEY || '').trim();
}

function isStripeConfigured() {
  return Boolean(getStripeApiKey());
}

function getStripeMode() {
  const key = getStripeApiKey();
  if (!key) return 'unconfigured';
  if (/^(sk|rk)_test_/i.test(key)) return 'test';
  if (/^(sk|rk)_live_/i.test(key)) return 'live';
  return 'configured';
}

function getStripeClient() {
  const key = getStripeApiKey();
  if (!key) return null;
  if (cachedClient && cachedKey === key) return cachedClient;
  cachedKey = key;
  cachedClient = new Stripe(key, { apiVersion: STRIPE_API_VERSION });
  return cachedClient;
}

function formatInvoiceSummary(inv) {
  if (!inv) return null;
  const firstLineDesc = inv.lines?.data?.[0]?.description || '';
  return {
    id: inv.id,
    number: inv.number || inv.id,
    status: inv.status || 'draft',
    currency: String(inv.currency || 'usd').toUpperCase(),
    amount_due: Number(inv.amount_due || 0),
    amount_paid: Number(inv.amount_paid || 0),
    total: Number(inv.total || inv.amount_due || 0),
    created: inv.created ? new Date(inv.created * 1000).toISOString() : null,
    due_date: inv.due_date ? new Date(inv.due_date * 1000).toISOString() : null,
    description: inv.description || firstLineDesc || 'Brivoson Services',
    hosted_invoice_url: inv.hosted_invoice_url || '',
    invoice_pdf: inv.invoice_pdf || '',
  };
}

function formatPaymentMethodSummary(pm) {
  if (!pm) return null;
  if (pm.card) {
    const brand = String(pm.card.brand || 'Card');
    const prettyBrand = brand.charAt(0).toUpperCase() + brand.slice(1);
    return `${prettyBrand} •••• ${pm.card.last4} (exp ${pm.card.exp_month}/${pm.card.exp_year})`;
  }
  if (pm.us_bank_account) {
    return `${pm.us_bank_account.bank_name || 'Bank'} •••• ${pm.us_bank_account.last4}`;
  }
  return pm.type ? String(pm.type).replace(/_/g, ' ') : 'Saved payment method';
}

async function ensureStripeCustomerForProject({ db, project, email = '', stripeClient = null }) {
  const existingId = String(project?.stripe_customer_id || '').trim();
  if (existingId) return existingId;

  const stripe = stripeClient || getStripeClient();
  if (!stripe) {
    const err = new Error('Stripe is not configured on this server.');
    err.status = 503;
    throw err;
  }

  const createParams = {
    name: project.name || project.slug,
    metadata: {
      brivoson_project_slug: project.slug,
      domain: project.domain || '',
    },
  };
  if (email && String(email).includes('@')) {
    createParams.email = String(email).trim();
  }

  const customer = await stripe.customers.create(createParams);
  db.prepare('UPDATE portal_projects SET stripe_customer_id = ? WHERE slug = ?').run(customer.id, project.slug);
  return customer.id;
}

module.exports = {
  STRIPE_API_VERSION,
  getStripeApiKey,
  isStripeConfigured,
  getStripeMode,
  getStripeClient,
  formatInvoiceSummary,
  formatPaymentMethodSummary,
  ensureStripeCustomerForProject,
};

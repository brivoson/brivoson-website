'use strict';

const express = require('express');
const { db } = require('../lib/db');
const { getStripeClient } = require('../lib/stripeClient');

function findProjectByCustomerId(customerId) {
  const cid = String(customerId || '').trim();
  if (!cid) return null;
  return db.prepare('SELECT slug, name, stripe_customer_id FROM portal_projects WHERE stripe_customer_id = ?').get(cid) || null;
}

function handleStripeWebhookEvent(event) {
  if (!event || !event.type) return { handled: false, reason: 'missing_event_type' };

  const obj = event.data?.object || {};
  const customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id || '';
  const project =
    findProjectByCustomerId(customerId) ||
    (obj.metadata?.brivoson_project_slug
      ? db.prepare('SELECT slug, name, stripe_customer_id FROM portal_projects WHERE slug = ?').get(obj.metadata.brivoson_project_slug)
      : null);

  if (!project) {
    return { handled: false, type: event.type, reason: 'unmatched_customer' };
  }

  const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(project.slug);

  if (event.type === 'invoice.paid') {
    if (acc) {
      db.prepare(
        `UPDATE chatbot_accounts
         SET monthly_credits_used = 0,
             billing_status = 'active',
             updated_at = datetime('now')
         WHERE project_slug = ?`
      ).run(project.slug);
      db.prepare(
        `INSERT INTO chatbot_credit_ledger (project_slug, chatbot_id, event_type, delta_credits, bucket, note)
         VALUES (?, NULL, 'monthly_reset', ?, 'monthly', ?)`
      ).run(
        project.slug,
        Number(acc.monthly_credit_allowance || 0),
        `Stripe invoice paid (${obj.number || obj.id || 'invoice'})`
      );
    }
    return { handled: true, type: event.type, project_slug: project.slug, action: 'monthly_reset_active' };
  }

  if (event.type === 'invoice.payment_failed') {
    if (acc) {
      db.prepare(
        `UPDATE chatbot_accounts
         SET billing_status = 'past_due',
             updated_at = datetime('now')
         WHERE project_slug = ?`
      ).run(project.slug);
    }
    return { handled: true, type: event.type, project_slug: project.slug, action: 'marked_past_due' };
  }

  if (event.type === 'customer.subscription.deleted') {
    if (acc) {
      db.prepare(
        `UPDATE chatbot_accounts
         SET billing_status = 'suspended',
             updated_at = datetime('now')
         WHERE project_slug = ?`
      ).run(project.slug);
    }
    return { handled: true, type: event.type, project_slug: project.slug, action: 'marked_suspended' };
  }

  if (event.type === 'customer.subscription.updated') {
    const status = String(obj.status || '').toLowerCase();
    let mapped = null;
    if (status === 'active' || status === 'trialing') mapped = 'active';
    else if (status === 'past_due' || status === 'unpaid') mapped = 'past_due';
    else if (status === 'canceled' || status === 'incomplete_expired') mapped = 'suspended';

    if (acc && mapped) {
      db.prepare(
        `UPDATE chatbot_accounts
         SET billing_status = ?,
             updated_at = datetime('now')
         WHERE project_slug = ?`
      ).run(mapped, project.slug);
    }
    return { handled: true, type: event.type, project_slug: project.slug, action: `synced_${mapped || 'ignored'}` };
  }

  return { handled: false, type: event.type, project_slug: project.slug, reason: 'ignored_event_type' };
}

function createStripeWebhookRouter() {
  const router = express.Router();

  router.post('/', express.raw({ type: 'application/json' }), (req, res) => {
    const webhookSecret = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret) {
      return res.status(503).json({ error: 'Stripe webhook secret is not configured.' });
    }
    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(503).json({ error: 'Stripe API key is not configured.' });
    }

    const sig = req.headers['stripe-signature'];
    if (!sig) {
      return res.status(400).json({ error: 'Missing Stripe-Signature header.' });
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err) {
      console.error('Stripe webhook signature verification failed:', err.message);
      return res.status(400).json({ error: `Webhook signature verification failed: ${err.message}` });
    }

    try {
      const result = handleStripeWebhookEvent(event);
      res.json({ received: true, ...result });
    } catch (err) {
      console.error('Stripe webhook processing error:', err.message);
      res.status(500).json({ error: 'Webhook handler error.' });
    }
  });

  return router;
}

module.exports = {
  createStripeWebhookRouter,
  handleStripeWebhookEvent,
};

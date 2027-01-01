const test = require('node:test');
const assert = require('node:assert/strict');

const {
  STRIPE_API_VERSION,
  getStripeMode,
  formatInvoiceSummary,
  formatPaymentMethodSummary,
} = require('../lib/stripeClient');

test('Stripe helper uses latest API version and detects live/test/unconfigured modes', () => {
  assert.equal(STRIPE_API_VERSION, '2026-06-24.dahlia');
  const prev = process.env.STRIPE_SECRET_KEY;
  try {
    delete process.env.STRIPE_SECRET_KEY;
    assert.equal(getStripeMode(), 'unconfigured');
    process.env.STRIPE_SECRET_KEY = 'rk_live_example123';
    assert.equal(getStripeMode(), 'live');
    process.env.STRIPE_SECRET_KEY = 'sk_test_example123';
    assert.equal(getStripeMode(), 'test');
  } finally {
    if (prev === undefined) delete process.env.STRIPE_SECRET_KEY;
    else process.env.STRIPE_SECRET_KEY = prev;
  }
});

test('formatInvoiceSummary and formatPaymentMethodSummary normalize Stripe objects cleanly', () => {
  const inv = formatInvoiceSummary({
    id: 'in_123',
    number: 'BRV-0001',
    status: 'open',
    currency: 'usd',
    amount_due: 25000,
    amount_paid: 0,
    total: 25000,
    created: 1798800000,
    hosted_invoice_url: 'https://invoice.stripe.com/i/acct_123/test',
    invoice_pdf: 'https://pay.stripe.com/invoice/pdf',
    lines: { data: [{ description: 'Monthly Website Care' }] },
  });
  assert.equal(inv.number, 'BRV-0001');
  assert.equal(inv.currency, 'USD');
  assert.equal(inv.amount_due, 25000);
  assert.equal(inv.description, 'Monthly Website Care');

  assert.equal(
    formatPaymentMethodSummary({ card: { brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2029 } }),
    'Visa •••• 4242 (exp 12/2029)'
  );
  assert.equal(
    formatPaymentMethodSummary({ us_bank_account: { bank_name: 'First Financial', last4: '6789' } }),
    'First Financial •••• 6789'
  );
});

test('handleStripeWebhookEvent gracefully ignores unknown customers and missing event types', () => {
  const { handleStripeWebhookEvent } = require('../routes/stripe-webhook');
  assert.equal(handleStripeWebhookEvent(null).handled, false);
  const res = handleStripeWebhookEvent({
    type: 'invoice.paid',
    data: { object: { customer: 'cus_nonexistent_test_999', number: 'INV-999' } },
  });
  assert.equal(res.handled, false);
  assert.equal(res.reason, 'unmatched_customer');
});

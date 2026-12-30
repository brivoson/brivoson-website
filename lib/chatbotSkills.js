const { db } = require('./db');
const { onExternalSecretRotated } = require('./externalSecrets');

const SKILL_CATALOG = [
  {
    key: 'tekmetric',
    name: 'Tekmetric Shop Integration',
    description: 'Read-only Tekmetric integration allowing the customer chatbot to look up repair order status and shop appointment availability.',
    fields: [
      { key: 'base_url', label: 'API Base URL', type: 'text', defaultValue: 'https://shop.tekmetric.com', secret: false },
      { key: 'shop_id', label: 'Shop ID', type: 'text', placeholder: 'e.g. 1234', secret: false },
      { key: 'client_id', label: 'OAuth Client ID', type: 'text', placeholder: 'Tekmetric Client ID', secret: false },
      { key: 'client_secret', label: 'OAuth Client Secret', type: 'password', placeholder: 'Encrypted at rest', secret: true },
    ],
    tools: [
      {
        name: 'tekmetric_lookup_repair_order',
        description:
          'Look up the current status of a customer repair order in Tekmetric using the repair order number. Always ask the customer for their repair order number first.',
        parameters: {
          type: 'object',
          properties: {
            repair_order_number: { type: 'string', description: 'The Tekmetric repair order number (digits)' },
          },
          required: ['repair_order_number'],
        },
      },
      {
        name: 'tekmetric_check_appointments',
        description: 'Check upcoming scheduled appointments or shop schedule summary for a given date (YYYY-MM-DD).',
        parameters: {
          type: 'object',
          properties: {
            date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
          },
          required: ['date'],
        },
      },
    ],
  },
  {
    key: 'lead_capture',
    name: 'Customer Lead Capture',
    description: 'Captures customer contact details, vehicle info, and service requests into Brivoson Leads (and optionally creates a Work Request task).',
    fields: [
      { key: 'create_task', label: 'Also create a Work Request task? (yes/no)', type: 'text', defaultValue: 'yes', secret: false },
    ],
    tools: [
      {
        name: 'capture_customer_lead',
        description:
          'Save a customer lead / service inquiry after collecting their name, phone or email, and what service they need.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Customer full name' },
            phone: { type: 'string', description: 'Customer phone number' },
            email: { type: 'string', description: 'Customer email address' },
            vehicle: { type: 'string', description: 'Optional vehicle year/make/model' },
            notes: { type: 'string', description: 'Summary of requested service or issue' },
          },
          required: ['name', 'notes'],
        },
      },
    ],
  },
  {
    key: 'web_search',
    name: 'Live Web Search (OpenRouter)',
    description:
      'Enables live web search via OpenRouter’s built-in web plugin so the bot can look up current specs, TSBs, parts info, and live web data. Search cost is automatically included in credit billing.',
    fields: [
      { key: 'max_results', label: 'Max search results (1–10)', type: 'text', defaultValue: '5', secret: false },
    ],
    tools: [],
  },
];

const SKILL_BY_KEY = new Map(SKILL_CATALOG.map((s) => [s.key, s]));
const tekmetricTokenCache = new Map();

function clearTekmetricTokenCache() {
  tekmetricTokenCache.clear();
}

onExternalSecretRotated((record) => {
  if (record && record.service === 'tekmetric') {
    clearTekmetricTokenCache();
  }
});

async function getTekmetricToken(cfg, fetchFn = fetch) {
  const baseUrl = String(cfg.base_url || 'https://shop.tekmetric.com').replace(/\/+$/, '');
  const clientId = String(cfg.client_id || '').trim();
  const clientSecret = String(cfg.client_secret || '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('Tekmetric client_id and client_secret are not configured');
  }
  const cacheKey = `${baseUrl}:${clientId}`;
  const cached = tekmetricTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetchFn(`${baseUrl}/api/v1/oauth/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Tekmetric OAuth failed (${res.status})`);
  }
  const ttlSec = Number(data.expires_in) || 3600;
  tekmetricTokenCache.set(cacheKey, {
    token: data.access_token,
    expiresAt: Date.now() + ttlSec * 1000,
  });
  return data.access_token;
}

async function executeSkillTool(toolName, args = {}, context = {}) {
  const { chatbot, skillConfigs = {}, fetchFn = fetch } = context;

  if (toolName === 'tekmetric_lookup_repair_order') {
    const cfg = skillConfigs.tekmetric || {};
    const baseUrl = String(cfg.base_url || 'https://shop.tekmetric.com').replace(/\/+$/, '');
    const shopId = String(cfg.shop_id || '').trim();
    const roNum = String(args.repair_order_number || '').replace(/[^0-9]/g, '');
    if (!shopId) return { error: 'Tekmetric shop_id is not configured.' };
    if (!roNum) return { error: 'A valid numeric repair_order_number is required.' };

    const token = await getTekmetricToken(cfg, fetchFn);
    const url = `${baseUrl}/api/v1/repair-orders?shop=${encodeURIComponent(shopId)}&repairOrderNumber=${encodeURIComponent(roNum)}`;
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: `Tekmetric lookup failed (${res.status})` };

    const items = Array.isArray(data.content) ? data.content : Array.isArray(data) ? data : [];
    if (!items.length) return { found: false, message: `No repair order #${roNum} found.` };
    const ro = items[0];
    // Return only customer-safe status fields (never internal costs, margins, or staff notes).
    return {
      found: true,
      repair_order_number: ro.repairOrderNumber || roNum,
      status: ro.repairOrderStatus?.name || ro.status || 'Unknown',
      created_date: ro.createdDate || null,
      estimated_completion: ro.estimatedCompletionDate || null,
      customer_concerns: ro.customerConcerns || null,
    };
  }

  if (toolName === 'tekmetric_check_appointments') {
    const cfg = skillConfigs.tekmetric || {};
    const baseUrl = String(cfg.base_url || 'https://shop.tekmetric.com').replace(/\/+$/, '');
    const shopId = String(cfg.shop_id || '').trim();
    const date = String(args.date || '').trim();
    if (!shopId) return { error: 'Tekmetric shop_id is not configured.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'date must be YYYY-MM-DD' };

    const token = await getTekmetricToken(cfg, fetchFn);
    const url = `${baseUrl}/api/v1/appointments?shop=${encodeURIComponent(shopId)}&start=${encodeURIComponent(date + 'T00:00:00Z')}&end=${encodeURIComponent(date + 'T23:59:59Z')}`;
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: `Tekmetric appointments lookup failed (${res.status})` };
    const list = Array.isArray(data.content) ? data.content : Array.isArray(data) ? data : [];
    return {
      date,
      booked_count: list.length,
      booked_slots: list.map((a) => ({ start: a.startTime, end: a.endTime })).slice(0, 20),
    };
  }

  if (toolName === 'capture_customer_lead') {
    const name = String(args.name || '').trim();
    const phone = String(args.phone || '').trim();
    const email = String(args.email || '').trim();
    const vehicle = String(args.vehicle || '').trim();
    const notes = String(args.notes || '').trim();
    if (!name || !notes) return { error: 'name and notes are required' };

    const info = db
      .prepare(
        `INSERT INTO chatbot_leads (chatbot_id, project_slug, name, phone, email, vehicle, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(chatbot.id, chatbot.project_slug, name, phone, email, vehicle, notes);

    const cfg = skillConfigs.lead_capture || {};
    let createdTaskKey = null;
    if (String(cfg.create_task || 'yes').toLowerCase() !== 'no') {
      const prefix = chatbot.project_slug.replace(/[^a-z0-9]+/g, '') || 'lead';
      const rows = db.prepare('SELECT task_key FROM tasks WHERE task_key LIKE ?').all(`${prefix}-%`);
      let max = 0;
      for (const r of rows) {
        const m = r.task_key.match(new RegExp(`^${prefix}-(\\d+)$`));
        if (m) max = Math.max(max, Number(m[1]));
      }
      createdTaskKey = `${prefix}-${max + 1}`;
      const desc = [
        `**Lead from website chatbot (${chatbot.name})**`,
        `- **Name:** ${name}`,
        phone ? `- **Phone:** ${phone}` : null,
        email ? `- **Email:** ${email}` : null,
        vehicle ? `- **Vehicle:** ${vehicle}` : null,
        `- **Request:** ${notes}`,
      ]
        .filter(Boolean)
        .join('\n');
      db.prepare(
        `INSERT INTO tasks (task_key, project_slug, title, description, type, status, priority, created_by)
         VALUES (?, ?, ?, ?, 'work_request', 'todo', 'normal', ?)`
      ).run(createdTaskKey, chatbot.project_slug, `Website Lead: ${name}`, desc, `chatbot:${chatbot.slug}`);
    }

    return {
      saved: true,
      lead_id: info.lastInsertRowid,
      task_key: createdTaskKey,
      message: 'Customer lead saved successfully.',
    };
  }

  return { error: `unknown tool: ${toolName}` };
}

function summarizeSkillConfig(skillKey, rawConfig = {}) {
  const def = SKILL_BY_KEY.get(skillKey);
  if (!def) return {};
  const summary = {};
  for (const f of def.fields) {
    const val = rawConfig[f.key];
    if (f.secret) {
      summary[f.key] = val ? 'configured' : '';
    } else {
      summary[f.key] = String(val ?? '');
    }
  }
  return summary;
}

module.exports = {
  SKILL_CATALOG,
  SKILL_BY_KEY,
  clearTekmetricTokenCache,
  executeSkillTool,
  summarizeSkillConfig,
};

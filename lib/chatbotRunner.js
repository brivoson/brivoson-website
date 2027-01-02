const { db } = require('./db');
const { decryptSecret } = require('./cryptoSecrets');
const { getDecryptedExternalSecretById } = require('./externalSecrets');
const { SKILL_BY_KEY, executeSkillTool } = require('./chatbotSkills');
const {
  isVertexAdcSecret,
  resolveVertexConfig,
  getVertexAccessToken,
  buildVertexOpenAiUrl,
  isVertexAnthropicModel,
  buildVertexAnthropicUrl,
  normalizeVertexOpenAiModel,
} = require('./vertexAdc');

const MAX_TOOL_ROUNDS = 4;
const MAX_WIKI_CHARS = 16000;
const CREDIT_RETAIL_USD = 0.01; // 1 credit = $0.01 retail (= $0.002 wholesale at 5x markup)

// Fallback wholesale USD per 1M tokens when provider does not return exact usage.cost (e.g. direct OpenAI/Anthropic/Gemini/Vertex).
const FALLBACK_MODEL_RATES = [
  { match: /haiku-5\.5/i, inPerM: 0.1, outPerM: 0.5 },
  { match: /gemini-3\.5-flash-lite/i, inPerM: 0.3, outPerM: 2.5 },
  { match: /gemini-3\.7-flash/i, inPerM: 0.75, outPerM: 3.75 },
  { match: /gemini-3-flash/i, inPerM: 0.5, outPerM: 3.0 },
  { match: /flash-lite|mini|nano|haiku/i, inPerM: 0.2, outPerM: 0.8 },
  { match: /flash|deepseek/i, inPerM: 0.3, outPerM: 1.5 },
  { match: /sonnet|gpt-4\.1|gpt-4o|pro/i, inPerM: 3.0, outPerM: 15.0 },
  { match: /opus|o1|o3/i, inPerM: 15.0, outPerM: 75.0 },
];

function estimateFallbackCostUsd(modelId, promptTokens, completionTokens) {
  const p = Math.max(0, Number(promptTokens) || 0);
  const c = Math.max(0, Number(completionTokens) || 0);
  if (p === 0 && c === 0) return 0;
  const rate = FALLBACK_MODEL_RATES.find((r) => r.match.test(String(modelId || ''))) || { inPerM: 1.0, outPerM: 4.0 };
  return (p * rate.inPerM + c * rate.outPerM) / 1_000_000;
}

function computeCreditsFromCost(costUsd, markupMultiplier = 5.0) {
  const cost = Number(costUsd) || 0;
  if (cost <= 0) return 0;
  const markup = Math.max(1, Number(markupMultiplier) || 5.0);
  return Math.max(1, Math.ceil((cost * markup) / CREDIT_RETAIL_USD));
}

function debitAccountCredits({ projectSlug, chatbotId, credits, modelId }) {
  if (!credits || credits <= 0) return;
  const tx = db.transaction(() => {
    const acc = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(projectSlug);
    if (!acc) return;

    const monthlyRemaining = Math.max(0, Number(acc.monthly_credit_allowance || 0) - Number(acc.monthly_credits_used || 0));
    let fromMonthly = 0;
    let fromTopup = 0;

    if (monthlyRemaining >= credits) {
      fromMonthly = credits;
    } else {
      fromMonthly = monthlyRemaining;
      const overflow = credits - fromMonthly;
      const topupAvail = Math.max(0, Number(acc.topup_credits_balance || 0));
      if (topupAvail > 0) {
        fromTopup = Math.min(topupAvail, overflow);
        // Any remaining tiny overshoot above topup goes to monthly_credits_used so usage stays accounted for.
        if (overflow > fromTopup) {
          fromMonthly += overflow - fromTopup;
        }
      } else {
        fromMonthly += overflow;
      }
    }

    db.prepare(
      `UPDATE chatbot_accounts
       SET monthly_credits_used = monthly_credits_used + ?,
           topup_credits_balance = MAX(0, topup_credits_balance - ?),
           updated_at = datetime('now')
       WHERE project_slug = ?`
    ).run(fromMonthly, fromTopup, projectSlug);

    const insLedger = db.prepare(
      `INSERT INTO chatbot_credit_ledger (project_slug, chatbot_id, event_type, delta_credits, bucket, note)
       VALUES (?, ?, 'usage_debit', ?, ?, ?)`
    );
    if (fromMonthly > 0) {
      insLedger.run(projectSlug, chatbotId, -fromMonthly, 'monthly', `Chat turn (${modelId})`);
    }
    if (fromTopup > 0) {
      insLedger.run(projectSlug, chatbotId, -fromTopup, 'topup', `Chat turn top-up (${modelId})`);
    }
  });
  tx();
}

function loadProjectWikiContext(projectSlug) {
  const pages = db
    .prepare(
      `SELECT title, category, content FROM portal_wiki_pages
       WHERE project_slug = ?
       ORDER BY sort_order ASC, title COLLATE NOCASE`
    )
    .all(projectSlug);
  if (!pages.length) return '';

  let out = '\n\n## Project Knowledge Base\n';
  for (const p of pages) {
    const block = `\n### ${p.title} (${p.category})\n${p.content || ''}\n`;
    if (out.length + block.length > MAX_WIKI_CHARS) break;
    out += block;
  }
  return out;
}

function loadEnabledSkills(chatbotId) {
  const rows = db
    .prepare('SELECT skill_key, encrypted_config, external_secret_id FROM chatbot_skills WHERE chatbot_id = ? AND enabled = 1')
    .all(chatbotId);

  const tools = [];
  const skillConfigs = {};
  const enabledSkillKeys = new Set();
  for (const r of rows) {
    const def = SKILL_BY_KEY.get(r.skill_key);
    if (!def) continue;
    enabledSkillKeys.add(r.skill_key);
    let cfg = {};
    if (r.encrypted_config) {
      try {
        cfg = JSON.parse(decryptSecret(r.encrypted_config));
      } catch {
        cfg = {};
      }
    }
    // If linked to a centralized External Service Key, overlay its metadata + live rotated secret.
    if (r.external_secret_id) {
      const ext = getDecryptedExternalSecretById(r.external_secret_id);
      if (ext) {
        cfg = {
          ...cfg,
          ...(ext.metadata || {}),
          ...(r.skill_key === 'tekmetric' ? { client_secret: ext.secret } : { api_key: ext.secret }),
        };
      }
    }
    skillConfigs[r.skill_key] = cfg;
    for (const t of def.tools || []) {
      tools.push(t);
    }
  }
  return { tools, skillConfigs, enabledSkillKeys };
}

async function callOpenAiCompatible({ url, apiKey, model, messages, tools, extraHeaders = {}, extraBody = {}, fetchFn = fetch }) {
  const body = {
    model,
    messages,
    ...extraBody,
  };
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
  }
  const res = await fetchFn(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || `LLM provider error (${res.status})`;
    throw new Error(msg);
  }
  const msg = data.choices?.[0]?.message;
  if (!msg) throw new Error('LLM returned empty response');

  const promptTokens = Number(data.usage?.prompt_tokens || 0);
  const completionTokens = Number(data.usage?.completion_tokens || 0);
  const reportedCost = typeof data.usage?.cost === 'number' ? data.usage.cost : null;
  const costUsd = reportedCost !== null ? reportedCost : estimateFallbackCostUsd(model, promptTokens, completionTokens);

  return {
    content: msg.content || '',
    usage: { promptTokens, completionTokens, costUsd },
    toolCalls: (msg.tool_calls || []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name,
      args: (() => {
        try {
          return JSON.parse(tc.function?.arguments || '{}');
        } catch {
          return {};
        }
      })(),
    })),
  };
}

async function callAnthropic({ apiKey, model, systemPrompt, messages, tools, vertexUrl = null, bearerToken = null, fetchFn = fetch }) {
  const isVertex = Boolean(vertexUrl && bearerToken);
  const body = isVertex
    ? {
        anthropic_version: 'vertex-2023-10-16',
        max_tokens: 1024,
        system: systemPrompt,
        messages,
      }
    : {
        model,
        max_tokens: 1024,
        system: systemPrompt,
        messages,
      };
  if (tools && tools.length) {
    body.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }
  const url = isVertex ? vertexUrl : 'https://api.anthropic.com/v1/messages';
  const headers = isVertex
    ? {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      }
    : {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      };
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Anthropic error (${res.status})`);
  }
  const blocks = Array.isArray(data.content) ? data.content : [];
  const textParts = blocks.filter((b) => b.type === 'text').map((b) => b.text);
  const toolCalls = blocks
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));

  const promptTokens = Number(data.usage?.input_tokens || 0);
  const completionTokens = Number(data.usage?.output_tokens || 0);
  const costUsd = estimateFallbackCostUsd(model, promptTokens, completionTokens);

  return { content: textParts.join('\n').trim(), usage: { promptTokens, completionTokens, costUsd }, toolCalls };
}

async function runChatbotTurn({ chatbot, conversationId, userMessage, fetchFn = fetch }) {
  if (!chatbot.enabled) {
    const err = new Error('this chatbot is currently disabled');
    err.status = 503;
    throw err;
  }

  // Customer Chatbot Account gatekeeper: billing status + 5x credit balance + overage policy.
  const account = db.prepare('SELECT * FROM chatbot_accounts WHERE project_slug = ?').get(chatbot.project_slug);
  let activeModelId = chatbot.model_id;

  if (account) {
    if (account.billing_status === 'paused' || account.billing_status === 'suspended') {
      const err = new Error('Chat is temporarily offline. Please call or use our contact form.');
      err.status = 402;
      err.code = 'account_suspended';
      throw err;
    }

    const monthlyRemaining = Math.max(0, Number(account.monthly_credit_allowance || 0) - Number(account.monthly_credits_used || 0));
    const topupRemaining = Math.max(0, Number(account.topup_credits_balance || 0));

    if (Number(account.monthly_credit_allowance || 0) > 0 && monthlyRemaining <= 0) {
      if (account.overage_policy === 'hard_stop') {
        const err = new Error('Monthly AI credit limit reached. Please contact support to add credits.');
        err.status = 402;
        err.code = 'credits_exhausted';
        throw err;
      }
      if (topupRemaining <= 0) {
        if (account.overage_policy === 'fallback_model' && account.fallback_model_id) {
          activeModelId = account.fallback_model_id;
        } else {
          const err = new Error('Monthly AI credit limit reached. Please contact support to top up credits.');
          err.status = 402;
          err.code = 'credits_exhausted';
          throw err;
        }
      }
    }
  }

  // Secondary per-bot monthly message budget guard
  if (chatbot.monthly_message_limit > 0) {
    const used = db
      .prepare(
        `SELECT COUNT(*) AS n FROM chatbot_messages
         WHERE chatbot_id = ? AND role = 'user' AND created_at >= datetime('now', 'start of month')`
      )
      .get(chatbot.id).n;
    if (used >= chatbot.monthly_message_limit) {
      const err = new Error('monthly chatbot message limit reached');
      err.status = 429;
      throw err;
    }
  }

  const effectiveSecretId = chatbot.provider_secret_id || account?.default_provider_secret_id || null;
  if (!effectiveSecretId) {
    const err = new Error('chatbot has no LLM provider key configured');
    err.status = 503;
    throw err;
  }
  const secretRow = db.prepare('SELECT * FROM provider_secrets WHERE id = ?').get(effectiveSecretId);
  if (!secretRow) {
    const err = new Error('configured LLM provider key not found');
    err.status = 503;
    throw err;
  }

  // Real-time provider monthly hard spend cap (protects against runaway tokens before cloud billing catches up)
  const providerCapUsd = Number(secretRow.spend_limit_usd || 0);
  if (providerCapUsd > 0) {
    const mtdRow = db
      .prepare(
        `SELECT COALESCE(SUM(m.provider_cost_usd), 0) AS spent
         FROM chatbot_messages m
         JOIN chatbots b ON b.id = m.chatbot_id
         LEFT JOIN chatbot_accounts a ON a.project_slug = b.project_slug
         WHERE m.role = 'assistant'
           AND m.created_at >= datetime('now', 'start of month')
           AND COALESCE(b.provider_secret_id, a.default_provider_secret_id) = ?`
      )
      .get(secretRow.id);
    if (Number(mtdRow?.spent || 0) >= providerCapUsd) {
      const err = new Error(`Monthly AI provider spend cap ($${providerCapUsd.toFixed(2)}) reached. Please contact support.`);
      err.status = 402;
      err.code = 'provider_spend_cap_reached';
      throw err;
    }
  }

  const apiKey = decryptSecret(secretRow.encrypted_key);

  // Persist user message
  db.prepare("INSERT INTO chatbot_messages (conversation_id, chatbot_id, role, content) VALUES (?, ?, 'user', ?)").run(
    conversationId,
    chatbot.id,
    userMessage
  );

  // Load recent conversation history (last 20 turns)
  const history = db
    .prepare(
      `SELECT role, content FROM chatbot_messages
       WHERE conversation_id = ? AND role IN ('user', 'assistant')
       ORDER BY id DESC LIMIT 20`
    )
    .all(conversationId)
    .reverse();

  let systemPrompt = chatbot.system_prompt || 'You are a helpful customer support assistant.';
  const clientKnowledge = String(account?.client_knowledge || '').trim();
  if (clientKnowledge) {
    systemPrompt += `\n\n## Business Knowledge (Provided by Owner)\n${clientKnowledge.slice(0, 16000)}`;
  }
  const clientInstructions = String(chatbot.client_instructions || '').trim();
  if (clientInstructions) {
    systemPrompt += `\n\n## Additional Assistant Instructions (Provided by Owner)\n${clientInstructions.slice(0, 4000)}`;
  }
  if (chatbot.include_project_wiki) {
    systemPrompt += loadProjectWikiContext(chatbot.project_slug);
  }

  const { tools, skillConfigs, enabledSkillKeys } = loadEnabledSkills(chatbot.id);
  const toolsUsed = [];
  let reply = '';
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalCostUsd = 0;

  const useVertexAdc = secretRow.provider === 'gemini' && isVertexAdcSecret(apiKey);
  let vertexCfg = null;
  let vertexToken = null;
  if (useVertexAdc) {
    vertexCfg = resolveVertexConfig(apiKey);
    vertexToken = await getVertexAccessToken(vertexCfg.sa, fetchFn);
  }

  const useAnthropicProtocol =
    secretRow.provider === 'anthropic' || (useVertexAdc && isVertexAnthropicModel(activeModelId));

  if (useAnthropicProtocol) {
    const vertexUrl = useVertexAdc
      ? buildVertexAnthropicUrl({
          projectId: vertexCfg.projectId,
          location: vertexCfg.location,
          modelId: activeModelId,
        })
      : null;
    const msgs = history.map((m) => ({ role: m.role, content: m.content }));
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const out = await callAnthropic({
        apiKey,
        model: activeModelId,
        systemPrompt,
        messages: msgs,
        tools,
        vertexUrl,
        bearerToken: vertexToken,
        fetchFn,
      });
      totalPromptTokens += out.usage.promptTokens;
      totalCompletionTokens += out.usage.completionTokens;
      totalCostUsd += out.usage.costUsd;

      if (!out.toolCalls.length) {
        reply = out.content;
        break;
      }
      const assistantBlocks = [];
      if (out.content) assistantBlocks.push({ type: 'text', text: out.content });
      for (const tc of out.toolCalls) {
        assistantBlocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
      }
      msgs.push({ role: 'assistant', content: assistantBlocks });

      const resultBlocks = [];
      for (const tc of out.toolCalls) {
        toolsUsed.push(tc.name);
        const result = await executeSkillTool(tc.name, tc.args, { chatbot, skillConfigs, fetchFn });
        resultBlocks.push({ type: 'tool_result', tool_use_id: tc.id, content: JSON.stringify(result) });
      }
      msgs.push({ role: 'user', content: resultBlocks });
    }
  } else {
    const url = useVertexAdc
      ? buildVertexOpenAiUrl({ projectId: vertexCfg.projectId, location: vertexCfg.location })
      : secretRow.provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : secretRow.provider === 'gemini'
          ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
          : 'https://openrouter.ai/api/v1/chat/completions';
    const effectiveAuthKey = useVertexAdc ? vertexToken : apiKey;
    const effectiveModel = useVertexAdc ? normalizeVertexOpenAiModel(activeModelId) : activeModelId;
    const extraHeaders =
      secretRow.provider === 'openrouter'
        ? { 'HTTP-Referer': 'https://brivoson.com', 'X-Title': 'Brivoson Customer Chatbot' }
        : {};
    const extraBody =
      secretRow.provider === 'openrouter'
        ? { usage: { include: true }, user: chatbot.project_slug }
        : {};
    if (secretRow.provider === 'openrouter' && enabledSkillKeys.has('web_search')) {
      const maxResults = Math.max(1, Math.min(10, Number(skillConfigs.web_search?.max_results) || 5));
      extraBody.plugins = [{ id: 'web', max_results: maxResults }];
      toolsUsed.push('openrouter_web_search');
    }

    const msgs = [{ role: 'system', content: systemPrompt }, ...history.map((m) => ({ role: m.role, content: m.content }))];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const out = await callOpenAiCompatible({
        url,
        apiKey: effectiveAuthKey,
        model: effectiveModel,
        messages: msgs,
        tools,
        extraHeaders,
        extraBody,
        fetchFn,
      });
      totalPromptTokens += out.usage.promptTokens;
      totalCompletionTokens += out.usage.completionTokens;
      totalCostUsd += out.usage.costUsd;

      if (!out.toolCalls.length) {
        reply = out.content;
        break;
      }
      msgs.push({
        role: 'assistant',
        content: out.content || null,
        tool_calls: out.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args || {}) },
        })),
      });
      for (const tc of out.toolCalls) {
        toolsUsed.push(tc.name);
        const result = await executeSkillTool(tc.name, tc.args, { chatbot, skillConfigs, fetchFn });
        msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(result) });
      }
    }
  }

  if (!reply) reply = 'I am sorry, I could not complete that request right now.';

  const creditsCharged = computeCreditsFromCost(totalCostUsd, account?.markup_multiplier ?? 5.0);

  db.prepare(
    `INSERT INTO chatbot_messages
      (conversation_id, chatbot_id, role, content, model_id, prompt_tokens, completion_tokens, provider_cost_usd, credits_charged)
     VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?, ?)`
  ).run(
    conversationId,
    chatbot.id,
    reply,
    activeModelId,
    totalPromptTokens,
    totalCompletionTokens,
    totalCostUsd,
    creditsCharged
  );
  db.prepare("UPDATE chatbot_conversations SET updated_at = datetime('now') WHERE id = ?").run(conversationId);

  if (account && creditsCharged > 0) {
    debitAccountCredits({
      projectSlug: chatbot.project_slug,
      chatbotId: chatbot.id,
      credits: creditsCharged,
      modelId: activeModelId,
    });
  }

  return {
    reply,
    model_used: activeModelId,
    tools_used: toolsUsed,
    usage: {
      prompt_tokens: totalPromptTokens,
      completion_tokens: totalCompletionTokens,
      provider_cost_usd: totalCostUsd,
      credits_charged: creditsCharged,
    },
  };
}

module.exports = { runChatbotTurn, computeCreditsFromCost, estimateFallbackCostUsd };

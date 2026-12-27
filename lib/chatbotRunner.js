const { db } = require('./db');
const { decryptSecret } = require('./cryptoSecrets');
const { getDecryptedExternalSecretById } = require('./externalSecrets');
const { SKILL_BY_KEY, executeSkillTool } = require('./chatbotSkills');

const MAX_TOOL_ROUNDS = 4;
const MAX_WIKI_CHARS = 16000;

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
  for (const r of rows) {
    const def = SKILL_BY_KEY.get(r.skill_key);
    if (!def) continue;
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
  return { tools, skillConfigs };
}

async function callOpenAiCompatible({ url, apiKey, model, messages, tools, extraHeaders = {}, fetchFn = fetch }) {
  const body = {
    model,
    messages,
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
  return {
    content: msg.content || '',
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

async function callAnthropic({ apiKey, model, systemPrompt, messages, tools, fetchFn = fetch }) {
  const body = {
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
  const res = await fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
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
  return { content: textParts.join('\n').trim(), toolCalls };
}

async function runChatbotTurn({ chatbot, conversationId, userMessage, fetchFn = fetch }) {
  if (!chatbot.enabled) {
    const err = new Error('this chatbot is currently disabled');
    err.status = 503;
    throw err;
  }

  // Monthly message budget guard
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

  if (!chatbot.provider_secret_id) {
    const err = new Error('chatbot has no LLM provider key configured');
    err.status = 503;
    throw err;
  }
  const secretRow = db.prepare('SELECT * FROM provider_secrets WHERE id = ?').get(chatbot.provider_secret_id);
  if (!secretRow) {
    const err = new Error('configured LLM provider key not found');
    err.status = 503;
    throw err;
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
  if (chatbot.include_project_wiki) {
    systemPrompt += loadProjectWikiContext(chatbot.project_slug);
  }

  const { tools, skillConfigs } = loadEnabledSkills(chatbot.id);
  const toolsUsed = [];
  let reply = '';

  if (secretRow.provider === 'anthropic') {
    const msgs = history.map((m) => ({ role: m.role, content: m.content }));
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const out = await callAnthropic({
        apiKey,
        model: chatbot.model_id,
        systemPrompt,
        messages: msgs,
        tools,
        fetchFn,
      });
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
    const url =
      secretRow.provider === 'openai'
        ? 'https://api.openai.com/v1/chat/completions'
        : secretRow.provider === 'gemini'
          ? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'
          : 'https://openrouter.ai/api/v1/chat/completions';
    const extraHeaders =
      secretRow.provider === 'openrouter'
        ? { 'HTTP-Referer': 'https://brivoson.com', 'X-Title': 'Brivoson Customer Chatbot' }
        : {};

    const msgs = [{ role: 'system', content: systemPrompt }, ...history.map((m) => ({ role: m.role, content: m.content }))];

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const out = await callOpenAiCompatible({
        url,
        apiKey,
        model: chatbot.model_id,
        messages: msgs,
        tools,
        extraHeaders,
        fetchFn,
      });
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

  db.prepare("INSERT INTO chatbot_messages (conversation_id, chatbot_id, role, content) VALUES (?, ?, 'assistant', ?)").run(
    conversationId,
    chatbot.id,
    reply
  );
  db.prepare("UPDATE chatbot_conversations SET updated_at = datetime('now') WHERE id = ?").run(conversationId);

  return { reply, tools_used: toolsUsed };
}

module.exports = { runChatbotTurn };

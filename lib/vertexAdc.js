const fs = require('fs');
const crypto = require('crypto');

// In-memory OAuth2 access token cache keyed by service account identity.
const tokenCache = new Map();

function isVertexAdcSecret(rawSecret) {
  const s = String(rawSecret || '').trim();
  if (!s) return false;
  if (/^(adc|vertex)(:.*)?$/i.test(s)) return true;
  if (s.startsWith('{') && s.includes('"service_account"')) return true;
  return false;
}

function resolveVertexConfig(rawSecret) {
  const s = String(rawSecret || '').trim();
  let sa;
  if (s.startsWith('{')) {
    sa = JSON.parse(s);
  } else {
    const match = s.match(/^(?:adc|vertex)(?::(.*))?$/i);
    const spec = (match && match[1] ? match[1] : '').trim();
    const keyPath =
      !spec || spec.toLowerCase() === 'env'
        ? process.env.GOOGLE_APPLICATION_CREDENTIALS || '/etc/brivoson/gcp-gemini-sa.json'
        : spec;
    if (!fs.existsSync(keyPath)) {
      throw new Error(`Vertex AI ADC credentials file not found at ${keyPath}`);
    }
    sa = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  }

  if (!sa || !sa.client_email || !sa.private_key) {
    throw new Error('Invalid Google Cloud Service Account JSON (missing client_email or private_key)');
  }

  const projectId = (process.env.GOOGLE_CLOUD_PROJECT || sa.project_id || '').trim();
  if (!projectId) {
    throw new Error('Google Cloud project ID is not configured (set GOOGLE_CLOUD_PROJECT or include project_id in SA JSON)');
  }
  const location = (process.env.GOOGLE_CLOUD_LOCATION || 'global').trim();
  const tokenUri = (sa.token_uri || 'https://oauth2.googleapis.com/token').trim();

  return { sa, projectId, location, tokenUri };
}

async function getVertexAccessToken(sa, fetchFn = fetch) {
  const cacheKey = `${sa.client_email}:${sa.private_key_id || 'default'}`;
  const nowSec = Math.floor(Date.now() / 1000);
  const cached = tokenCache.get(cacheKey);
  if (cached && cached.expiresAt > nowSec + 120) {
    return cached.accessToken;
  }

  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64({ alg: 'RS256', typ: 'JWT' });
  const claim = b64({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: tokenUri,
    iat: nowSec,
    exp: nowSec + 3600,
  });
  const sig = crypto.createSign('RSA-SHA256').update(`${header}.${claim}`).sign(sa.private_key, 'base64url');
  const assertion = `${header}.${claim}.${sig}`;

  const res = await fetchFn(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const msg = data?.error_description || data?.error || `OAuth2 token exchange failed (${res.status})`;
    throw new Error(`Vertex AI ADC auth failed: ${msg}`);
  }

  const expiresIn = Math.max(300, Number(data.expires_in) || 3600);
  tokenCache.set(cacheKey, {
    accessToken: data.access_token,
    expiresAt: nowSec + expiresIn,
  });
  return data.access_token;
}

function vertexHost(location) {
  return location === 'global' ? 'aiplatform.googleapis.com' : `${location}-aiplatform.googleapis.com`;
}

function buildVertexOpenAiUrl({ projectId, location }) {
  return `https://${vertexHost(location)}/v1beta1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/endpoints/openapi/chat/completions`;
}

function isVertexAnthropicModel(modelId) {
  return /^(anthropic\/)?claude-/i.test(String(modelId || '').trim());
}

function normalizeVertexAnthropicModel(modelId) {
  const raw = String(modelId || '')
    .trim()
    .replace(/^anthropic\//i, '');
  // Vertex AI Anthropic publisher model IDs use dashes instead of dots (e.g. claude-haiku-5.5 -> claude-haiku-5-5).
  return raw.replace(/\./g, '-');
}

function buildVertexAnthropicUrl({ projectId, location, modelId }) {
  const vertexModel = normalizeVertexAnthropicModel(modelId);
  return `https://${vertexHost(location)}/v1/projects/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(location)}/publishers/anthropic/models/${encodeURIComponent(vertexModel)}:rawPredict`;
}

function normalizeVertexOpenAiModel(modelId) {
  const raw = String(modelId || '').trim();
  if (!raw) return 'google/gemini-3.5-flash-lite';
  return raw.includes('/') ? raw : `google/${raw}`;
}

function clearVertexTokenCache() {
  tokenCache.clear();
}

module.exports = {
  isVertexAdcSecret,
  resolveVertexConfig,
  getVertexAccessToken,
  buildVertexOpenAiUrl,
  isVertexAnthropicModel,
  normalizeVertexAnthropicModel,
  buildVertexAnthropicUrl,
  normalizeVertexOpenAiModel,
  clearVertexTokenCache,
};

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  isVertexAdcSecret,
  getVertexAccessToken,
  buildVertexOpenAiUrl,
  isVertexAnthropicModel,
  normalizeVertexAnthropicModel,
  buildVertexAnthropicUrl,
  normalizeVertexOpenAiModel,
  clearVertexTokenCache,
} = require('../lib/vertexAdc');

test('isVertexAdcSecret detects adc/vertex markers and SA JSON but not static API keys', () => {
  assert.equal(isVertexAdcSecret('adc:env'), true);
  assert.equal(isVertexAdcSecret('adc:/etc/brivoson/gcp-gemini-sa.json'), true);
  assert.equal(isVertexAdcSecret('vertex:env'), true);
  assert.equal(isVertexAdcSecret('{"type":"service_account","client_email":"a@b.iam.gserviceaccount.com"}'), true);
  assert.equal(isVertexAdcSecret('AIzaSyExampleStaticKey12345'), false);
  assert.equal(isVertexAdcSecret('sk-or-v1-abc123'), false);
});

test('Vertex AI URL and model normalization for global and regional endpoints', () => {
  assert.equal(
    buildVertexOpenAiUrl({ projectId: 'brivoson-ai-prod', location: 'global' }),
    'https://aiplatform.googleapis.com/v1beta1/projects/brivoson-ai-prod/locations/global/endpoints/openapi/chat/completions'
  );
  assert.equal(
    buildVertexOpenAiUrl({ projectId: 'brivoson-ai-prod', location: 'us-central1' }),
    'https://us-central1-aiplatform.googleapis.com/v1beta1/projects/brivoson-ai-prod/locations/us-central1/endpoints/openapi/chat/completions'
  );
  assert.equal(normalizeVertexOpenAiModel('gemini-3.5-flash-lite'), 'google/gemini-3.5-flash-lite');
  assert.equal(normalizeVertexOpenAiModel('google/gemini-3.5-flash-lite'), 'google/gemini-3.5-flash-lite');

  assert.equal(isVertexAnthropicModel('anthropic/claude-haiku-5.5'), true);
  assert.equal(isVertexAnthropicModel('google/gemini-3.5-flash-lite'), false);
  assert.equal(normalizeVertexAnthropicModel('anthropic/claude-haiku-5.5'), 'claude-haiku-5-5');
  assert.equal(
    buildVertexAnthropicUrl({ projectId: 'brivoson-ai-prod', location: 'global', modelId: 'anthropic/claude-haiku-5.5' }),
    'https://aiplatform.googleapis.com/v1/projects/brivoson-ai-prod/locations/global/publishers/anthropic/models/claude-haiku-5-5:rawPredict'
  );
});

test('getVertexAccessToken signs JWT, exchanges for Bearer token, and caches it', async () => {
  clearVertexTokenCache();
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });

  const sa = {
    client_email: 'test-sa@brivoson-ai-prod.iam.gserviceaccount.com',
    private_key_id: 'key-1',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
  };

  let calls = 0;
  const mockFetch = async (url, opts) => {
    calls += 1;
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(opts.method, 'POST');
    return {
      ok: true,
      status: 200,
      json: async () => ({ access_token: 'ya29.mock-token', expires_in: 3600 }),
    };
  };

  const t1 = await getVertexAccessToken(sa, mockFetch);
  const t2 = await getVertexAccessToken(sa, mockFetch);
  assert.equal(t1, 'ya29.mock-token');
  assert.equal(t2, 'ya29.mock-token');
  assert.equal(calls, 1, 'second call should use cached token');
  clearVertexTokenCache();
});

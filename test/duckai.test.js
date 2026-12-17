'use strict';
/* Tests use a mocked fetch — no network, no DuckDuckGo. Run: npm test */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const DuckAI = require('../duckai.js');

const CHALLENGE_JS =
  "(async function(){return {server_hashes:['s1'],client_hashes:['abc','def']," +
  "signals:{},meta:{v:'4',challenge_id:'test'}};})()";
const CHALLENGE_B64 = Buffer.from(CHALLENGE_JS, 'utf8').toString('base64');

function sha256b64(s) {
  return crypto.createHash('sha256').update(s).digest('base64');
}

function statusResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => (name === 'x-vqd-hash-1' ? CHALLENGE_B64 : null) },
    text: async () => '{}'
  };
}

function chatResponse(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => body
  };
}

const SSE_OK = [
  'data: {"message":"Hel"}',
  'data: {"message":"lo"}',
  'data: [DONE]',
  ''
].join('\n');

test('token building: client_hashes are SHA-256 hashed, meta is set', async () => {
  const started = Date.now() - 50;
  const token = await DuckAI._internals.buildToken(
    { server_hashes: ['s1'], client_hashes: ['abc', 'def'], signals: {}, meta: { v: '4' } },
    started,
    'node'
  );
  const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
  assert.deepStrictEqual(decoded.client_hashes, [sha256b64('abc'), sha256b64('def')]);
  assert.deepStrictEqual(decoded.server_hashes, ['s1']);
  assert.strictEqual(decoded.meta.origin, 'https://duckduckgo.com');
  assert.strictEqual(decoded.meta.v, '4');
  assert.ok(decoded.meta.stack.includes('duck.ai'));
  assert.ok(parseInt(decoded.meta.duration, 10) >= 4);
});

test('pure-JS SHA-256 matches Node crypto (incl. unicode)', () => {
  for (const s of ['', 'abc', 'héllo 🌍', 'x'.repeat(5000)]) {
    assert.strictEqual(DuckAI._internals.sha256Base64Pure(s), sha256b64(s));
  }
});

test('chat: solves challenge, sends token, parses SSE reply + generated image', async () => {
  const calls = [];
  const b64Image = Buffer.alloc(300, 7).toString('base64');
  const sse = [
    'data: {"message":"Here is your cat."}',
    'data: {"id":"img1","role":"ui-component","data":{"type":"image-title","title":"Drawing a red cat"}}',
    'data: ' + JSON.stringify({
      id: 'img1', role: 'ui-component',
      data: { status: 'success', b64Image, format: 'jpeg', width: 1024, height: 1024, imageModelDisplayName: 'GPT Image' }
    }),
    'data: [DONE]'
  ].join('\n');

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith('/status')) return statusResponse();
    if (url.endsWith('/chat')) return chatResponse(sse);
    throw new Error('unexpected url ' + url);
  };

  const duck = DuckAI.create({ fetch: mockFetch, retryDelayMs: 0 });
  const chunks = [];
  const result = await duck.chat('draw a red cat', {
    generateImage: true,
    onChunk: (t) => chunks.push(t)
  });

  assert.strictEqual(result.reply, 'Here is your cat.');
  assert.strictEqual(result.model, 'gpt-5.4-mini');
  assert.deepStrictEqual(chunks, ['Here is your cat.']);
  assert.strictEqual(result.images.length, 1);
  assert.strictEqual(result.images[0].type, 'generated');
  assert.strictEqual(result.images[0].alt, 'Drawing a red cat');
  assert.ok(result.images[0].data_url.startsWith('data:image/jpeg;base64,'));

  // Status request asked for a challenge; chat request carried the token.
  assert.strictEqual(calls[0].init.headers['x-vqd-accept'], '1');
  const token = calls[1].init.headers['x-vqd-hash-1'];
  const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
  assert.deepStrictEqual(decoded.client_hashes, [sha256b64('abc'), sha256b64('def')]);

  const body = JSON.parse(calls[1].init.body);
  assert.strictEqual(body.model, 'gpt-5.4-mini');
  assert.strictEqual(body.canUseTools, false);
  assert.strictEqual(body.reasoningEffort, 'none');
  assert.strictEqual(body.canDelegateImageGeneration, true);
  assert.deepStrictEqual(body.metadata, { toolChoice: { GenerateImage: true } });
  assert.deepStrictEqual(body.messages, [{ role: 'user', content: 'draw a red cat' }]);
});

test('chat: image input becomes parts array + canUploadFiles', async () => {
  let chatBody = null;
  const mockFetch = async (url, init) => {
    if (url.endsWith('/status')) return statusResponse();
    chatBody = JSON.parse(init.body);
    return chatResponse(SSE_OK);
  };
  const duck = DuckAI.create({ fetch: mockFetch, retryDelayMs: 0 });
  const dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  const result = await duck.chat('what is this?', { image: dataUrl, model: 'claude-haiku-5-5' });
  assert.strictEqual(result.reply, 'Hello');
  assert.strictEqual(chatBody.canUploadFiles, true);
  assert.deepStrictEqual(chatBody.messages[0].content, [
    { type: 'text', text: 'what is this?' },
    { type: 'image', mimeType: 'image/png', image: dataUrl }
  ]);
});

test('chat: retries with a fresh challenge on 418, then succeeds', async () => {
  let statusCalls = 0;
  let chatCalls = 0;
  const mockFetch = async (url) => {
    if (url.endsWith('/status')) { statusCalls++; return statusResponse(); }
    chatCalls++;
    if (chatCalls === 1) {
      return {
        ok: false, status: 418, headers: { get: () => null },
        text: async () => '{"type":"ERR_CHALLENGE"}'
      };
    }
    return chatResponse(SSE_OK);
  };
  const duck = DuckAI.create({ fetch: mockFetch, retryDelayMs: 0 });
  const result = await duck.chat('hello');
  assert.strictEqual(result.reply, 'Hello');
  assert.strictEqual(statusCalls, 2, 'challenge re-solved for the retry');
  assert.strictEqual(chatCalls, 2);
});

test('chat: 418 ERR_BN_LIMIT fails fast with IP-limit explanation', async () => {
  let chatCalls = 0;
  const mockFetch = async (url) => {
    if (url.endsWith('/status')) return statusResponse();
    chatCalls++;
    return {
      ok: false, status: 418, headers: { get: () => null },
      text: async () => '{"type":"ERR_BN_LIMIT"}'
    };
  };
  const duck = DuckAI.create({ fetch: mockFetch, retryDelayMs: 0 });
  await assert.rejects(duck.chat('hello'), (err) => {
    assert.strictEqual(err.code, 'ERR_BN_LIMIT');
    assert.strictEqual(err.status, 418);
    assert.match(err.message, /rate-limiting this IP/);
    assert.match(err.message, /datacenter/);
    return true;
  });
  assert.strictEqual(chatCalls, 1, 'no pointless retries on IP limit');
});

test('models: live list is mapped with available flags', async () => {
  const mockFetch = async () => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({
      models: [
        { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', provider: 'openai', entityHasAccess: true, supportsImageUpload: true, supportedTools: ['GenerateImage'] },
        { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', provider: 'openai', entityHasAccess: false, supportsImageUpload: true, supportedTools: ['GenerateImage'] }
      ]
    })
  });
  const models = await DuckAI.create({ fetch: mockFetch }).models();
  assert.strictEqual(models.source, 'live');
  assert.strictEqual(models[0].available, true);
  assert.strictEqual(models[0].supports_image_upload, true);
  assert.strictEqual(models[0].image_creation, true);
  assert.strictEqual(models[1].available, false);
});

test('models: falls back to static list when fetch fails', async () => {
  const mockFetch = async () => { throw new Error('offline'); };
  const models = await DuckAI.create({ fetch: mockFetch }).models();
  assert.strictEqual(models.source, 'static-fallback');
  assert.deepStrictEqual(
    models.map((m) => m.id),
    ['gpt-5.4-mini', 'gpt-6-luna', 'claude-haiku-5-5', 'tinfoil/gemma4-31b', 'tinfoil/gpt-oss-120b', 'mistral-small-2603']
  );
  assert.ok(models.every((m) => m.available));
});

test('browser global: loading without module/exports defines DuckAI', () => {
  const code = fs.readFileSync(path.join(__dirname, '..', 'duckai.js'), 'utf8');
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    TextEncoder, TextDecoder, btoa, atob,
    fetch: async () => { throw new Error('should not be called'); }
  };
  sandbox.window = sandbox;
  sandbox.document = {}; // makes env detection pick 'browser'
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  assert.strictEqual(typeof sandbox.DuckAI, 'function');
  assert.strictEqual(typeof sandbox.DuckAI.create, 'function');
  assert.strictEqual(sandbox.DuckAI.DEFAULT_MODEL, 'gpt-5.4-mini');
  assert.strictEqual(sandbox.DuckAI.MODELS.length, 6);
});

test('browser CORS/network failure explains the server alternative', async () => {
  const mockFetch = async () => { throw new TypeError('Failed to fetch'); };
  const duck = DuckAI.create({ fetch: mockFetch, env: 'browser', retryDelayMs: 0 });
  await assert.rejects(duck.chat('hello'), (err) => {
    assert.strictEqual(err.code, 'ERR_CORS_OR_NETWORK');
    assert.match(err.message, /CORS/);
    assert.match(err.message, /server\.js/);
    return true;
  });
});

test('SSE parser: markdown images in reply are collected', () => {
  const parsed = DuckAI._internals.parseSSE(
    'data: {"message":"look ![cat](https://example.com/cat.png) done"}\ndata: [DONE]'
  );
  assert.strictEqual(parsed.images.length, 1);
  assert.strictEqual(parsed.images[0].url, 'https://example.com/cat.png');
  assert.strictEqual(parsed.images[0].alt, 'cat');
});

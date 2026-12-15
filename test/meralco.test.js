const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchTypicalRate, parseTypicalRate } = require('../services/meralco');

function exampleResponse(overrides = {}) {
  return {
    success: true,
    date: '03/2026',
    generation_charge: 7.8607,
    data: { kwh: 200, rate: 13.8161 },
    meta: { source: 'https://example.test/rates.pdf' },
    ...overrides
  };
}

test('parses the typical household rate and its effective month', () => {
  assert.deepEqual(parseTypicalRate(exampleResponse()), {
    rate: 13.8161,
    effectiveStart: '2026-03-01',
    period: '03/2026',
    generationCharge: 7.8607,
    sourceUrl: 'https://example.test/rates.pdf',
    warning: null
  });
});

test('rejects unsuccessful and malformed provider data', () => {
  assert.throws(() => parseTypicalRate({ success: false, error: 'Unavailable' }), /Unavailable/);
  assert.throws(() => parseTypicalRate(exampleResponse({ data: { kwh: 100, rate: 13 } })), /200-kWh/);
  assert.throws(() => parseTypicalRate(exampleResponse({ data: { kwh: 200, rate: 0 } })), /valid 200-kWh/);
  assert.throws(() => parseTypicalRate(exampleResponse({ date: '13/2026' })), /invalid rate month/);
});

test('fetches the typical-rate endpoint and parses JSON', async () => {
  let requestedUrl;
  const result = await fetchTypicalRate({
    baseUrl: 'http://localhost:5000',
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify(exampleResponse()), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  });

  assert.equal(requestedUrl, 'http://localhost:5000/rates/typical');
  assert.equal(result.rate, 13.8161);
});

test('reports provider HTTP errors without treating them as rates', async () => {
  await assert.rejects(
    fetchTypicalRate({ fetchImpl: async () => new Response('', { status: 503 }) }),
    /HTTP 503/
  );
});

test('reports malformed JSON and request timeouts explicitly', async () => {
  await assert.rejects(
    fetchTypicalRate({ fetchImpl: async () => ({ ok: true, json: async () => { throw new Error('bad json'); } }) }),
    /invalid JSON/
  );
  await assert.rejects(
    fetchTypicalRate({
      timeoutMs: 5,
      fetchImpl: async (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })
    }),
    /timed out/
  );
});

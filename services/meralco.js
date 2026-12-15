const DEFAULT_API_URL = 'http://127.0.0.1:5000';
const REQUEST_TIMEOUT_MS = Number(process.env.MERALCO_TIMEOUT_MS) || 10000;

function parseTypicalRate(payload) {
  if (!payload || payload.success !== true) {
    throw new Error(payload && payload.error ? payload.error : 'Meralco API returned an unsuccessful response.');
  }

  const data = payload.data;
  const rate = Number(data && data.rate);
  if (!data || Number(data.kwh) !== 200 || !Number.isFinite(rate) || rate <= 0) {
    throw new Error('Meralco API did not return a valid 200-kWh rate.');
  }

  const match = /^([0-9]{1,2})\/([0-9]{4})$/.exec(String(payload.date || ''));
  if (!match) {
    throw new Error('Meralco API returned an invalid rate month.');
  }
  const month = Number(match[1]);
  const year = Number(match[2]);
  if (month < 1 || month > 12 || year < 2000) {
    throw new Error('Meralco API returned an invalid rate month.');
  }

  const effectiveStart = `${year}-${String(month).padStart(2, '0')}-01`;
  const generationCharge = Number(payload.generation_charge);
  return {
    rate,
    effectiveStart,
    period: `${String(month).padStart(2, '0')}/${year}`,
    generationCharge: Number.isFinite(generationCharge) && generationCharge > 0 ? generationCharge : null,
    sourceUrl: payload.meta && typeof payload.meta.source === 'string' ? payload.meta.source : null,
    warning: typeof payload.warning === 'string' ? payload.warning : null
  };
}

async function fetchTypicalRate({
  baseUrl = process.env.MERALCO_API_URL || DEFAULT_API_URL,
  fetchImpl = globalThis.fetch,
  timeoutMs = REQUEST_TIMEOUT_MS
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('This Node.js runtime does not provide fetch().');
  }

  let url;
  try {
    url = new URL('/rates/typical', baseUrl);
  } catch (error) {
    throw new Error('MERALCO_API_URL must be a valid absolute URL.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`Meralco API request timed out after ${timeoutMs} ms.`);
      }
      throw new Error(`Unable to reach the Meralco API: ${error.message}`);
    }

    if (!response.ok) {
      throw new Error(`Meralco API returned HTTP ${response.status}.`);
    }

    let payload;
    try {
      payload = await response.json();
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`Meralco API request timed out after ${timeoutMs} ms.`);
      }
      throw new Error('Meralco API returned invalid JSON.');
    }
    return parseTypicalRate(payload);
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { fetchTypicalRate, parseTypicalRate };

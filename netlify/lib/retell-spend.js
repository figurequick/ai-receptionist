const API_URL = 'https://api.retellai.com/v3/list-calls';
const MAX_PAGES = 20;
const { fetchWithTimeout } = require('./http');

async function spendSince(sinceMs, {
  untilMs,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!env.RETELL_API_KEY) throw new Error('RETELL_API_KEY is not configured');
  if (typeof fetchImpl !== 'function') throw new Error('fetch is not available');

  let totalCents = 0;
  const byClientCents = {};
  let paginationKey;

  for (let page = 0; page < MAX_PAGES; page++) {
    const payload = { sort_order: 'descending', limit: 100 };
    if (paginationKey) payload.pagination_key = paginationKey;
    const response = await fetchWithTimeout(API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RETELL_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    }, 8000, fetchImpl);
    if (!response || !response.ok) {
      const detail = response && typeof response.text === 'function' ? await response.text() : '';
      throw new Error(`Retell spend request failed (${response ? response.status : 'no response'}): ${detail}`);
    }

    const data = await response.json();
    let foundOlderCall = false;
    for (const item of Array.isArray(data.items) ? data.items : []) {
      const startTimestamp = Number(item.start_timestamp);
      if (Number.isFinite(startTimestamp) && startTimestamp < sinceMs) {
        foundOlderCall = true;
        break;
      }
      if (Number.isFinite(startTimestamp) && untilMs != null && startTimestamp >= untilMs) continue;
      const cents = Number(item.call_cost && item.call_cost.combined_cost);
      if (!Number.isFinite(cents)) continue;
      totalCents += cents;
      const clientId = item.metadata && item.metadata.client_id || 'unknown';
      byClientCents[clientId] = (byClientCents[clientId] || 0) + cents;
    }
    if (foundOlderCall || !data.has_more || !data.pagination_key) break;
    paginationKey = data.pagination_key;
  }

  const byClientUsd = Object.fromEntries(
    Object.entries(byClientCents).map(([clientId, cents]) => [clientId, cents / 100])
  );
  return {
    totalCents,
    totalUsd: totalCents / 100,
    byClientCents,
    byClientUsd
  };
}

module.exports = { spendSince };

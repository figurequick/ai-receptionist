// Public live-stats endpoint. Computes real aggregate metrics across paying
// (non-demo, non-internal) customer accounts and serves them as JSON for the
// homepage. 15-minute cache in the blob store so it stays fast.
// INTERNAL client ids are excluded — only real customer data, ever.
const store = require('../lib/store.js');
const { listClients, listConvos, getJson, putJson } = store;

const CACHE_KEY = 'system/public-stats-cache';
const CACHE_MS = 15 * 60e3;
const INTERNAL = new Set(['demo-ridgeline', 'tt-support', 'tt-sales', 'tt-outreach']);

async function compute() {
  const clients = (await listClients()).filter(c => !INTERNAL.has(c.id));
  let leads = 0, jobs = 0;
  const responseTimes = [];
  const now = Date.now();
  const monthAgo = now - 30 * 24 * 3600e3;
  for (const client of clients) {
    const convos = await listConvos(client.id);
    for (const convo of convos) {
      const created = Date.parse(convo.created_at || 0);
      if (!created || created < monthAgo) continue;
      const msgs = convo.messages || [];
      const firstIn = msgs.find(m => m.direction === 'in');
      const firstOut = msgs.find(m => m.direction === 'out');
      if (!firstIn) continue;
      leads++;
      if ((convo.outcome) === 'booked') jobs++;
      if (firstIn && firstOut) {
        const dt = (Date.parse(firstOut.at || 0) - Date.parse(firstIn.at || 0)) / 1000;
        if (dt > 0 && dt < 3600) responseTimes.push(dt);
      }
    }
  }
  responseTimes.sort((a, b) => a - b);
  const median = responseTimes.length ? Math.round(responseTimes[Math.floor(responseTimes.length / 2)]) : null;
  return {
    computed_at: new Date().toISOString(),
    leads_30d: leads,
    jobs_booked_30d: jobs,
    median_response_seconds: median,
    customers: clients.filter(c => c.status === 'active' || c.live_at).length
  };
}

exports.handler = async () => {
  try {
    const cached = await getJson(CACHE_KEY, null);
    if (cached && cached.stats && Date.now() - Date.parse(cached.computed_at || 0) < CACHE_MS) {
      return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }, body: JSON.stringify(cached.stats) };
    }
  } catch (e) {}
  try {
    const stats = await compute();
    await putJson(CACHE_KEY, { computed_at: new Date().toISOString(), stats });
    return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' }, body: JSON.stringify(stats) };
  } catch (e) {
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ leads_30d: 0, jobs_booked_30d: 0, median_response_seconds: null, customers: 0 }) };
  }
};

// Per-cron heartbeat keys. Previously all crons read-modify-wrote one shared
// blob (system/cron-heartbeats); with eventually-consistent reads, frequent
// writers (sms-recovery every 5 min) overwrote hourly writers
// (followup-sequence, review-requests), causing false CRON STALE alerts.
// Each cron now writes only its own key — no shared record, no race.
const store = require('./store');

const LEGACY_KEY = 'system/cron-heartbeats';
const keyFor = (name) => `${LEGACY_KEY}/${name}`;

async function writeHeartbeat(name, at, deps = {}) {
  const putJson = deps.putJson || store.putJson;
  const iso = at instanceof Date ? at.toISOString()
    : (typeof at === 'number' ? new Date(at).toISOString() : (at || new Date().toISOString()));
  await putJson(keyFor(name), { at: iso });
  return iso;
}

// Returns { name: isoTimestamp } merging per-cron keys with the legacy shared
// record as fallback during transition; newest timestamp wins.
async function readHeartbeats(names, deps = {}) {
  const getJson = deps.getJson || store.getJson;
  const legacy = (await getJson(LEGACY_KEY, {})) || {};
  const out = {};
  await Promise.all(names.map(async (name) => {
    let best = legacy[name] || '';
    try {
      const own = await getJson(keyFor(name), null);
      const ownAt = own && (own.at || own);
      if (ownAt && Date.parse(ownAt) > (Date.parse(best) || 0)) best = ownAt;
    } catch (e) { /* fall back to legacy */ }
    if (best) out[name] = best;
  }));
  return out;
}

module.exports = { writeHeartbeat, readHeartbeats, keyFor, LEGACY_KEY };

// First-party analytics: one event log joining visitor -> tenant -> paid.
// Design rules (Fortune-500 simple):
//  - Never break the hot path: every write is best-effort and swallowed.
//  - No PII ever: no email, phone, name, address, transcript, recording.
//  - Funnel counts are unique tenants per stage (seen-marker), not raw hits.
const crypto = require('crypto');
const store = require('./store');

const FUNNEL = [
  ['signup', 'Signed up'],
  ['setup_completed', 'Setup done'],
  ['test_confirmed', 'Heard test call'],
  ['card_saved', 'Card saved ($0)'],
  ['live', 'Live'],
  ['paid', 'Paying'],
];
const STAGES = new Set(FUNNEL.map(([k]) => k));
const ATTR_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'gclid', 'fbclid', 'msclkid', 'landing_page', 'referrer', 'anonymous_id'];
const PII_KEYS = /email|phone|name|address|transcript|recording|token|secret|password|card/i;

const clean = (v, max = 160) => {
  const s = String(v == null ? '' : v).trim().slice(0, max);
  return s || undefined;
};

function sanitizeAttribution(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of ATTR_KEYS) {
    const v = clean(raw[k], k === 'landing_page' || k === 'referrer' ? 300 : 160);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

function sanitizeProps(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(raw).slice(0, 20)) {
    if (PII_KEYS.test(k)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
    else { const s = clean(v, 80); if (s) out[k] = s; }
  }
  return out;
}

// Forward the same clean event to PostHog when POSTHOG_KEY is set, so the
// server funnel (signup -> live -> paid) sits beside page views. Shop id
// only as the person; props/attribution are already PII-scrubbed above.
// No key = dark. Never throws, never blocks the caller for long.
async function forwardToPostHog(record, deps = {}) {
  try {
    const key = deps.posthogKey != null ? deps.posthogKey
      : String(process.env.POSTHOG_KEY || '').trim();
    if (!key) return false;
    const fetchFn = deps.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return false;
    const host = String(process.env.POSTHOG_HOST || 'https://us.i.posthog.com').replace(/\/$/, '');
    const res = await fetchFn(`${host}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: key,
        event: record.event,
        distinct_id: record.tenant_id || record.anonymous_id || 'server',
        properties: {
          ...record.props,
          ...(record.attribution || {}),
          $lib: 'tradetoolsmith-server'
        },
        timestamp: record.at
      }),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined
    });
    return !!(res && res.ok);
  } catch (e) { return false; }
}

// track('signup', { tenant_id, anonymous_id, attribution, props })
async function track(event, data = {}, deps = {}) {
  try {
    const name = clean(event, 64);
    if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) return false;
    const putJson = deps.putJson || store.putJson;
    const putJsonIfNew = deps.putJsonIfNew || store.putJsonIfNew;
    const updateJson = deps.updateJson || store.updateJson;
    const now = deps.now || Date.now();
    const at = new Date(now).toISOString();
    const attribution = sanitizeAttribution(data.attribution);
    const record = {
      event: name,
      at,
      tenant_id: clean(data.tenant_id, 80) || null,
      anonymous_id: clean(data.anonymous_id || (attribution && attribution.anonymous_id), 80) || null,
      attribution,
      props: sanitizeProps(data.props),
    };
    const day = at.slice(0, 10);
    await putJson(`analytics/events/${day}/${now}-${crypto.randomBytes(4).toString('hex')}`, record);
    // Unique-tenant funnel count: first time this tenant reaches the stage.
    if (STAGES.has(name) && record.tenant_id) {
      const first = await putJsonIfNew(`analytics/funnel-seen/${name}/${record.tenant_id}`, { at });
      if (first) {
        await updateJson(`analytics/funnel/${day}`, cur => ({
          ...(cur || {}), [name]: ((cur && cur[name]) || 0) + 1,
        }));
      }
    }
    await forwardToPostHog(record, deps);
    return true;
  } catch (e) { return false; /* analytics must never throw */ }
}

async function funnelCounts(days = 30, deps = {}) {
  const getJson = deps.getJson || store.getJson;
  const totals = Object.fromEntries(FUNNEL.map(([k]) => [k, 0]));
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const row = (await getJson(`analytics/funnel/${d}`, {})) || {};
    for (const [k] of FUNNEL) totals[k] += Number(row[k]) || 0;
  }
  return FUNNEL.map(([key, label], i) => ({
    key, label, count: totals[key],
    pct_of_signup: totals.signup ? Math.round(1000 * totals[key] / totals.signup) / 10 : 0,
    pct_of_prev: i === 0 ? 100
      : (totals[FUNNEL[i - 1][0]] ? Math.round(1000 * totals[key] / totals[FUNNEL[i - 1][0]]) / 10 : 0),
  }));
}

// Owner funnel section for the monitor page. Plain words, one glance.
function renderFunnelHtml(rows, days = 30) {
  const max = Math.max(1, ...rows.map(r => r.count));
  const bars = rows.map(r => `
    <div style="display:grid;grid-template-columns:minmax(104px,170px) 1fr minmax(74px,110px);gap:12px;align-items:center;margin:8px 0">
      <div style="text-align:left;color:#e8eef4;min-width:0;overflow-wrap:break-word">${r.label}</div>
      <div style="background:#12263a;border-radius:6px;height:22px;overflow:hidden;min-width:40px">
        <div style="background:#e8873a;height:100%;width:${Math.max(r.count ? 3 : 0, Math.round(100 * r.count / max))}%"></div>
      </div>
      <div style="text-align:right;font-variant-numeric:tabular-nums"><b>${r.count}</b> <span style="color:#9db8cc">${r.pct_of_signup}%</span></div>
    </div>`).join('');
  return `<h1 style="margin-top:28px">Signup funnel <span style="font-size:12px;color:#9db8cc">(last ${days} days, unique shops)</span></h1>
  <div style="background:#0f2233;border:1px solid #2a4055;border-radius:10px;padding:16px 18px">${bars}
  <p class="note" style="margin:10px 0 0">Where shops drop off between signup and paying. % is share of signups.</p></div>`;
}

module.exports = { track, funnelCounts, renderFunnelHtml, sanitizeAttribution, sanitizeProps, forwardToPostHog, FUNNEL };

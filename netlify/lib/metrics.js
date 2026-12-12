// Lightweight metrics pipeline — fire-and-forget counters in blobs.
// Design constraint: instrumentation must NEVER break the hot path. Every write is
// best-effort and swallowed; a metrics failure costs a data point, never a customer reply.
// Counters bucket per UTC day: metrics/YYYY-MM-DD -> { sms_sent, sms_fail, ai_calls, ai_errors,
// ai_latency_total_ms, voice_events, sms_inbound, degraded_events, webhook_rejected }
const { getJson, putJson } = require('./store');

const bucket = () => 'metrics/' + new Date().toISOString().slice(0, 10);

// Lazy aggregation: multiple concurrent increments can lose each other (same blob race as convos),
// acceptable for metrics — approximate counts are fine for rate/alerting purposes.
async function incr(fields) {
  try {
    const key = bucket();
    const cur = (await getJson(key, {})) || {};
    for (const [k, v] of Object.entries(fields)) cur[k] = (cur[k] || 0) + v;
    await putJson(key, cur);
  } catch (e) { /* never throw from metrics */ }
}

const smsSent = () => incr({ sms_sent: 1 });
const smsFailed = () => incr({ sms_fail: 1 });
const aiResult = (latencyMs, errored, degraded) => incr({
  ai_calls: 1,
  ai_latency_total_ms: Math.round(latencyMs || 0),
  ...(errored ? { ai_errors: 1 } : {}),
  ...(degraded ? { degraded_events: 1 } : {})
});
const voiceEvent = () => incr({ voice_events: 1 });
const smsInbound = () => incr({ sms_inbound: 1 });
const webhookRejected = () => incr({ webhook_rejected: 1 });


// Every alert the system fires (watchdog or immediate) is recorded here so the dashboard
// can show alert history next to the metrics — one pane of glass instead of inbox archaeology.
async function alert(severity, message) {
  try {
    const key = 'alerts/' + new Date().toISOString().slice(0, 10);
    const cur = (await getJson(key, [])) || [];
    cur.push({ at: new Date().toISOString(), severity, message });
    await putJson(key, cur.slice(-100));
  } catch (e) { /* alerting must never throw */ }
}

module.exports = { incr, smsSent, smsFailed, aiResult, voiceEvent, smsInbound, webhookRejected, bucket, alert };

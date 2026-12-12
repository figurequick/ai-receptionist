// Live ops dashboard — reads the daily metrics buckets and renders a self-contained HTML page.
// No auth wall beyond obscurity for now: it exposes counts only, never customer data.
const { getJson } = require('../lib/store');

exports.handler = async () => {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const m = (await getJson('metrics/' + d, {})) || {};
    days.push({ d, ...m });
  }
  const rows = days.map(x => {
    const lat = x.ai_calls ? Math.round((x.ai_latency_total_ms || 0) / x.ai_calls) : 0;
    const failRate = (x.sms_sent || x.sms_fail) ? Math.round(100 * (x.sms_fail || 0) / ((x.sms_sent || 0) + (x.sms_fail || 0))) : 0;
    const aiErr = x.ai_calls ? Math.round(100 * (x.ai_errors || 0) / x.ai_calls) : 0;
    return `<tr><td>${x.d}</td><td>${x.voice_events || 0}</td><td>${x.sms_inbound || 0}</td><td>${x.sms_sent || 0}</td><td>${x.sms_fail || 0} (${failRate}%)</td><td>${x.sms_delivered || 0}</td><td>${x.sms_undelivered || 0}</td><td>${x.ai_calls || 0}</td><td>${aiErr}%</td><td>${lat}ms</td><td>${x.degraded_events || 0}</td><td>${x.webhook_rejected || 0}</td></tr>`;
  }).reverse().join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>TT Ops Monitor</title><style>
body{font-family:ui-monospace,monospace;background:#0b1b2b;color:#e8eef4;padding:24px;max-width:1100px;margin:0 auto}
h1{font-size:20px;color:#e8873a}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border:1px solid #2a4055;padding:6px 10px;text-align:right}th:first-child,td:first-child{text-align:left}
th{background:#12263a;color:#9db8cc}tr:nth-child(even){background:#0f2233}
.note{color:#9db8cc;font-size:12px;margin-top:14px}</style></head><body>
<h1>Trade Toolsmith — Ops Monitor <span style="font-size:12px;color:#9db8cc">(auto-refresh 60s)</span></h1>
<table><tr><th>day (UTC)</th><th>calls</th><th>sms in</th><th>sms sent</th><th>sms fail</th><th>delivered</th><th>undeliv</th><th>ai calls</th><th>ai err</th><th>ai latency</th><th>degraded</th><th>rejected</th></tr>${rows}</table>
<p class="note">Counts reset daily. sms fail % = API-level failures (carrier delivery receipts are a separate Twilio feature). Degraded = customer-facing fallback used. Rejected = bad-signature webhook hits. Watchdog cron alerts by email on spikes.</p>
</body></html>`;
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: html };
};

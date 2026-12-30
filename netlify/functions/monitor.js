// Live ops dashboard — reads the daily metrics buckets and renders a self-contained HTML page.
// Owner only, fail closed. Two ways in, either is enough:
//  1. Signed in on this browser with the owner email (OWNER_EMAIL or
//     OWNER_ALERT_EMAIL) — the normal account sign-in cookie.
//  2. A token: MONITOR_TOKEN (or ADMIN_SECRET) sent as the
//     x-monitor-token header, a Bearer token, or ?token= for a bookmark.
// Counts only, never customer data — but counts are still nobody else's.
const { getJson } = require('../lib/store');
const analytics = require('../lib/analytics');
const { safeEqual } = require('../lib/security');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const { header } = require('../lib/http');

async function isOwner(event) {
  const expected = process.env.MONITOR_TOKEN || process.env.ADMIN_SECRET || '';
  const bearer = String(header(event, 'authorization') || '').replace(/^Bearer\s+/i, '');
  const supplied = header(event, 'x-monitor-token') || bearer ||
    String((event.queryStringParameters || {}).token || '');
  if (expected && supplied && safeEqual(supplied, expected)) return true;
  try {
    const current = await session.getSession(event);
    if (!current) return false;
    const tenant = await tenants.get(current.tenant_id);
    const email = String((tenant && tenant.account_email) || '').trim().toLowerCase();
    const owners = [process.env.OWNER_EMAIL, process.env.OWNER_ALERT_EMAIL]
      .map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
    return !!email && owners.includes(email);
  } catch (e) { return false; }
}

exports.handler = async (event = {}) => {
  if (!await isOwner(event)) {
    return {
      statusCode: 401,
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' },
      body: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Trade Toolsmith — Ops Monitor</title></head><body style="font-family:system-ui,sans-serif;background:#0b1b2b;color:#e8eef4;padding:32px"><h1 style="font-size:20px">Owner sign-in needed</h1><p>This page is for the shop owner only. <a href="/signup.html" style="color:#ffb68a">Sign in</a> with the owner email on this browser, then open this page again.</p></body></html>'
    };
  }
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const m = (await getJson('metrics/' + d, {})) || {};
    days.push({ d, ...m });
  }
  // Alert history — newest first, all severities, for the all-in-one view.
  const alerts = [];
  for (let i = 0; i < 7 && alerts.length < 50; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const dayAlerts = (await getJson('alerts/' + d, [])) || [];
    for (const a of dayAlerts) alerts.push({ d, ...a });
  }
  alerts.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const alertRows = alerts.slice(0, 30).map(a => {
    const color = a.severity === 'critical' ? '#ff5f5f' : '#ffb84d';
    const when = String(a.at).replace('T', ' ').slice(0, 16) + ' UTC';
    return `<tr><td style="color:${color};font-weight:bold">${a.severity.toUpperCase()}</td><td>${when}</td><td style="text-align:left">${a.message.replace(/</g, '&lt;')}</td></tr>`;
  }).join('') || '<tr><td colspan="3" style="text-align:center;color:#5a7a94">No alerts in the last 7 days — all clear</td></tr>';

  // Overall status banner: red if any critical in last 24h, amber if warnings, green otherwise
  const cutoff = Date.now() - 86400000;
  const recent = alerts.filter(a => new Date(a.at).getTime() > cutoff);
  const hasCritical = recent.some(a => a.severity === 'critical');
  const bannerColor = hasCritical ? '#a02c2c' : recent.length ? '#8a6d1a' : '#1a6e3c';
  const bannerText = hasCritical ? 'CRITICAL — carrier filtering or severe failures in last 24h'
    : recent.length ? 'WARNING — issues detected in last 24h' : 'ALL SYSTEMS NOMINAL';

  const funnelHtml = analytics.renderFunnelHtml(await analytics.funnelCounts(30), 30);
  const rows = days.map(x => {
    const lat = x.ai_calls ? Math.round((x.ai_latency_total_ms || 0) / x.ai_calls) : 0;
    const failRate = (x.sms_sent || x.sms_fail) ? Math.round(100 * (x.sms_fail || 0) / ((x.sms_sent || 0) + (x.sms_fail || 0))) : 0;
    const aiErr = x.ai_calls ? Math.round(100 * (x.ai_errors || 0) / x.ai_calls) : 0;
    return `<tr><td>${x.d}</td><td>${x.voice_events || 0}</td><td>${x.provisioning_failures || 0}</td><td>${x.lead_persistence_failures || 0}</td><td>${x.notification_failures || 0}</td><td>${x.transfer_failures || 0}</td><td>${x.sms_inbound || 0}</td><td>${x.sms_sent || 0}</td><td>${x.sms_fail || 0} (${failRate}%)</td><td>${x.sms_delivered || 0}</td><td>${x.sms_undelivered || 0}</td><td>${x.ai_calls || 0}</td><td>${aiErr}%</td><td>${lat}ms</td><td>${x.degraded_events || 0}</td><td>${x.webhook_rejected || 0}</td><td>${x.guardrail_trips || 0}</td><td>${x.outcomes_qualified || 0}</td><td>${x.outcomes_stop || 0}</td></tr>`;
  }).reverse().join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>TT Ops Monitor</title><style>
body{font-family:ui-monospace,monospace;background:#0b1b2b;color:#e8eef4;padding:24px;max-width:1100px;margin:0 auto}
h1{font-size:20px;color:#e8873a}table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border:1px solid #2a4055;padding:6px 10px;text-align:right}th:first-child,td:first-child{text-align:left}
th{background:#12263a;color:#9db8cc}tr:nth-child(even){background:#0f2233}
.note{color:#9db8cc;font-size:12px;margin-top:14px}</style></head><body>
<h1>Trade Toolsmith — Ops Monitor <span style="font-size:12px;color:#9db8cc">(auto-refresh 60s)</span></h1>
<div style="background:${bannerColor};padding:12px 16px;border-radius:6px;font-weight:bold;margin-bottom:18px;letter-spacing:.5px">${bannerText}</div>
<table><tr><th>day (UTC)</th><th>calls</th><th>provision fail</th><th>lead save fail</th><th>notify fail</th><th>transfer fail</th><th>sms in</th><th>sms sent</th><th>sms fail</th><th>delivered</th><th>undeliv</th><th>ai calls</th><th>ai err</th><th>ai latency</th><th>degraded</th><th>rejected</th><th>guardrail</th><th>qualif</th><th>stop</th></tr>${rows}</table>
${funnelHtml}
<h1 style="margin-top:28px">Alert History <span style="font-size:12px;color:#9db8cc">(last 7 days)</span></h1>
<table><tr><th style="text-align:left">severity</th><th style="text-align:left">when</th><th style="text-align:left">what happened</th></tr>${alertRows}</table>
<p class="note">Counts reset daily. sms fail % = API-level failures (carrier delivery receipts are a separate Twilio feature). Degraded = customer-facing fallback used. Rejected = bad-signature webhook hits. Watchdog cron alerts by email on spikes.</p>
</body></html>`;
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: html };
};

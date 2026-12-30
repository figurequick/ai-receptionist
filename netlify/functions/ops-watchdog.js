// Hourly watchdog — turns metrics into alerts before customers notice problems.
// Alert conditions (email to owner):
//  1. SMS failure rate > 10% with volume — Twilio account/carrier trouble
//  2. AI error rate > 25% — Anthropic outage or a bad deploy
//  3. Avg AI latency > 8s — model degradation, customers waiting
//  4. Event-drop detection: zero inbound events today after 2pm CT on a weekday
//     while yesterday had 3+ — carrier events may not be reaching us
//  5. Webhook rejection spike (>5/day) — misconfiguration or hostile probing
const { getJson, listClients, putJson } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { spendSince } = require('../lib/retell-spend');
const { readHeartbeats, writeHeartbeat } = require('../lib/heartbeat');

const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || 'pro.flowify@gmail.com';

exports.handler = async () => {
  try { await writeHeartbeat('ops-watchdog'); } catch (e) {}
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const t = (await getJson('metrics/' + today, {})) || {};
  const y = (await getJson('metrics/' + yesterday, {})) || {};
  const alerts = [];
  const now = Date.now();
  // All 13 scheduled functions in netlify.toml. Max age is a few missed
  // runs, not one, so a single slow run never cries wolf.
  const expectedHeartbeats = {
    'sms-recovery': 30 * 60e3,        // */5
    'owner-nudge': 30 * 60e3,         // */5
    'alert-escalation': 30 * 60e3,    // */5
    'provision-sweep': 30 * 60e3,     // */5
    'lead-followups': 60 * 60e3,      // */15
    'followup-sequence': 2 * 3600e3,  // */30
    'followup-partials': 3 * 3600e3,  // hourly
    'review-requests': 3 * 3600e3,    // hourly
    'ops-watchdog': 3 * 3600e3,       // hourly (self; proves the checker ran)
    'demo-line-check': 4 * 86400e3,   // weekday mornings; weekend gap is normal
    'call-reconcile': 26 * 3600e3,    // daily
    'weekly-report': 8 * 86400e3,     // weekly
    'data-backup': 8 * 86400e3        // weekly
  };
  const heartbeats = await readHeartbeats(Object.keys(expectedHeartbeats));
  for (const [name, maxAge] of Object.entries(expectedHeartbeats)) {
    const at = Date.parse(heartbeats[name] || '');
    if (!Number.isFinite(at) || now - at > maxAge) {
      alerts.push(`CRON STALE: ${name} has no recent heartbeat — scheduled recovery/engagement may not be running`);
    }
  }
  const lastBackup = (await getJson('system/backup-last', null));
  if (lastBackup && Number(lastBackup.errors) > 0) {
    alerts.push(`BACKUP PARTIAL: last snapshot copied ${lastBackup.copied} keys with ${lastBackup.errors} errors`);
  }

  const smsTotal = (t.sms_sent || 0) + (t.sms_fail || 0);
  if (smsTotal >= 5 && (t.sms_fail || 0) / smsTotal > 0.10) {
    alerts.push(`SMS failure rate ${Math.round(100 * t.sms_fail / smsTotal)}% today (${t.sms_fail}/${smsTotal}) — check Twilio account health`);
  }
  if ((t.ai_calls || 0) >= 3 && (t.ai_errors || 0) / t.ai_calls > 0.25) {
    alerts.push(`AI error rate ${Math.round(100 * t.ai_errors / t.ai_calls)}% today (${t.ai_errors}/${t.ai_calls}) — Anthropic outage or bad deploy; fallbacks are absorbing it but quality is degraded`);
  }
  if ((t.ai_calls || 0) >= 3) {
    const avg = (t.ai_latency_total_ms || 0) / t.ai_calls;
    if (avg > 8000) alerts.push(`AI avg latency ${Math.round(avg)}ms today — customers waiting on replies; consider model swap or investigation`);
  }
  // drop detection: weekday, after 2pm CT (19:00 UTC), zero events today but yesterday was active
  const nowUtc = new Date();
  const weekday = nowUtc.getUTCDay() >= 1 && nowUtc.getUTCDay() <= 5;
  const eventsToday = (t.voice_events || 0) + (t.sms_inbound || 0);
  const eventsYesterday = (y.voice_events || 0) + (y.sms_inbound || 0);
  if (weekday && nowUtc.getUTCHours() >= 19 && eventsToday === 0 && eventsYesterday >= 3) {
    const clients = await listClients();
    if (clients.some(c => !c.demo)) {
      alerts.push(`EVENT DROP: zero inbound events today vs ${eventsYesterday} yesterday — carrier webhooks may not be reaching us. Check Twilio webhook config + Netlify function health NOW`);
    }
  }
  // output-quality distribution shifts — the production drift signal.
  const inbound = t.sms_inbound || 0;
  if (inbound >= 8) {
    // STOP rate >15% of inbound: customers rejecting the conversation itself — quality problem
    if ((t.outcomes_stop || 0) / inbound > 0.15) {
      alerts.push(`OUTPUT DRIFT: STOP rate ${Math.round(100 * t.outcomes_stop / inbound)}% of inbound today (${t.outcomes_stop}/${inbound}) — customers are rejecting the conversations; read transcripts NOW`);
    }
    // cap rate >20%: brain failing to close conversations
    if ((t.outcomes_capped || 0) / inbound > 0.20) {
      alerts.push(`OUTPUT DRIFT: ${Math.round(100 * t.outcomes_capped / inbound)}% of conversations hit AI caps today — the brain is failing to close; check prompt health`);
    }
    // zero qualifications on a day with real volume: qualification broken
    if (inbound >= 10 && (t.outcomes_qualified || 0) === 0 && (t.degraded_events || 0) === 0) {
      alerts.push(`OUTPUT DRIFT: ${inbound} inbound messages today, ZERO qualified leads — qualification pipeline may be silently broken`);
    }
  }
  if ((t.guardrail_trips || 0) >= 3) {
    alerts.push(`GUARDRAIL DRIFT: ${t.guardrail_trips} guardrail interventions today — the model is attempting out-of-bounds behavior (invented prices/human claims). Investigate prompt drift or a silent model update`);
  }
  if ((t.webhook_rejected || 0) > 5) {
    alerts.push(`${t.webhook_rejected} bad-signature webhook hits today — misconfiguration or probing; verify nothing legitimate is being rejected`);
  }
  if ((t.provisioning_failures || 0) > 0) {
    alerts.push(`${t.provisioning_failures} provisioning failure(s) today — inspect the affected tenant before it retries`);
  }
  if ((t.lead_persistence_failures || 0) > 0) {
    alerts.push(`${t.lead_persistence_failures} lead persistence failure(s) today — Retell should retry, but confirm no caller opportunity was lost`);
  }
  if ((t.notification_failures || 0) > 0) {
    alerts.push(`${t.notification_failures} owner notification failure(s) today — check delivery channels and retry state`);
  }
  if ((t.transfer_failures || 0) > 0) {
    alerts.push(`${t.transfer_failures} emergency transfer failure(s) today — verify the configured destination and fallback evidence`);
  }

  const todayStartMs = Date.parse(`${today}T00:00:00.000Z`);
  const spendWindows = [
    { date: yesterday, sinceMs: todayStartMs - 86400000, untilMs: todayStartMs },
    { date: today, sinceMs: todayStartMs }
  ];
  for (const window of spendWindows) {
    try {
      const options = window.untilMs == null ? undefined : { untilMs: window.untilMs };
      const spend = await spendSince(window.sinceMs, options);
      const threshold = Number(process.env.RETELL_DAILY_ALERT_USD || '10');
      const alertKey = `retell-spend-alert/${window.date}`;
      if (spend.totalUsd > threshold && !(await getJson(alertKey, null))) {
        const breakdown = Object.entries(spend.byClientUsd)
          .map(([clientId, dollars]) => `${clientId}: $${dollars.toFixed(2)}`)
          .join('\n');
        const result = await send({
          to: process.env.OWNER_EMAIL || OWNER_ALERT_EMAIL,
          subject: `Retell daily spend alert: $${spend.totalUsd.toFixed(2)}`,
          text: `Retell spend for UTC day ${window.date}: $${spend.totalUsd.toFixed(2)}\n\nPer client:\n${breakdown || 'No client metadata'}`
        });
        if (result && result.ok) await putJson(alertKey, { alerted_at: new Date().toISOString(), total_usd: spend.totalUsd });
      }
    } catch (error) {
      console.error(`Retell spend check failed for ${window.date}`, error);
    }
  }

  if (alerts.length) {
    const { alert: recordAlert } = require('../lib/metrics');
    for (const a of alerts) await recordAlert('warning', a);
  }
  if (alerts.length && mailEnabled()) {
    await send({
      to: OWNER_ALERT_EMAIL,
      subject: `OPS ALERT: ${alerts.length} issue(s) in the lead-response system`,
      text: alerts.map(a => '• ' + a).join('\n') + `\n\nDashboard: https://tradetoolsmith.com/.netlify/functions/monitor`
    });
  }
  console.log('watchdog run:', alerts.length ? alerts : 'all clear');
  return { statusCode: 200, body: JSON.stringify({ alerts: alerts.length }) };
};

// Monday mornings: every active customer gets a plain-language report of what the
// system caught for them last week. This is the proof-of-value artifact — renewal
// insurance in writing — plus one-tap outcome links that feed the numbers.
const store = require('../lib/store.js');
const mail = require('../lib/mail.js');
const links = require('../lib/links.js');

const { listClients, listConvos, getJson, putJson } = store;
const { send, enabled } = mail;

const WEEK = 7 * 24 * 3600e3;

const fmtPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  const n = d.length === 11 && d.startsWith('1') ? d.slice(1) : d;
  return n.length === 10 ? `(${n.slice(0, 3)}) ${n.slice(3, 6)}-${n.slice(6)}` : p;
};

async function run() {
  try {
    const beats = (await getJson('system/cron-heartbeats', {})) || {};
    beats['weekly-report'] = new Date().toISOString();
    await putJson('system/cron-heartbeats', beats);
  } catch (e) {}
  if (!enabled()) { console.log('mail not configured'); return new Response('off'); }
  const clients = await listClients();
  let sent = 0;
  for (const client of clients) {
    if (client.demo || !client.owner_email) continue;
    const convos = await listConvos(client.id);
    const since = Date.now() - WEEK;
    const active = convos.filter(c => Date.parse(c.updated_at || 0) >= since);
    if (!active.length) {
      const quietName = (client.business_name || 'your shop').trim();
      await send({
        to: client.owner_email,
        subject: `All quiet for ${quietName} — your receptionist stood watch`,
        text: `Good news from Trade Toolsmith.\n\nNo missed calls came through for ${quietName} over the past 7 days. Your receptionist stayed online 24/7 and is ready whenever a call slips past you.\n\nLead Board: ${links.boardShortUrl(client)}`
      });
      sent++;
      continue;
    }

    const leads = [];
    for (const c of active) {
      const lead = await getJson('leads/' + client.id + '/' + encodeURIComponent(c.customer_phone), null);
      leads.push({ convo: c, lead });
    }
    const qualified = leads.filter(l => l.lead);
    const urgent = leads.filter(l => (l.convo.urgency) === 'emergency').length;
    const booked = leads.filter(l => l.lead && l.lead.outcome === 'booked').length +
      leads.reduce((total, l) => total + (Array.isArray(l.convo.outcome_history)
        ? l.convo.outcome_history.filter(item =>
          item.outcome === 'booked' && Date.parse(item.outcome_at) >= since).length
        : 0), 0);
    const lost = leads.filter(l => l.lead && l.lead.outcome === 'lost').length;
    const awaiting = qualified.filter(l => !l.lead.outcome);
    const followupsSent = leads.reduce((n, l) => n + (l.convo.followup_count || 0), 0);
    const reengaged = leads.filter(l => (l.convo.followup_count || 0) > 0 && (() => {
      const msgs = l.convo.messages || [];
      const lastFu = msgs.filter(m => m.followup).slice(-1)[0];
      if (!lastFu) return false;
      return msgs.some(m => m.direction === 'in' && Date.parse(m.at || 0) > Date.parse(lastFu.at || 0));
    })()).length;

    const name = (client.business_name || 'your shop').trim();
    const lines = [];
    lines.push(`Here's what your system caught for ${name} this week.`);
    lines.push('');
    lines.push(`People who reached out: ${leads.length}`);
    lines.push(`Ready-to-close leads handed to you: ${qualified.length}`);
    const loggedRevenue = Math.round(leads.filter(l => l.convo.outcome === 'booked' && typeof l.convo.won_amount === 'number' && isFinite(l.convo.won_amount) && l.convo.won_amount > 0)
      .reduce((sum, l) => sum + l.convo.won_amount, 0) * 100) / 100;
    if (urgent) lines.push(`Emergencies caught: ${urgent}`);
    if (loggedRevenue > 0) lines.push(`Job value you logged: $${loggedRevenue.toLocaleString('en-US')}`);
    if (followupsSent) lines.push(`Follow-up texts sent to quiet leads: ${followupsSent}`);
    if (reengaged) lines.push(`Quiet leads who came back after a follow-up: ${reengaged}`);
    if (booked) lines.push(`Marked as booked jobs: ${booked}`);
    if (lost) lines.push(`Marked as lost: ${lost}`);
    lines.push('');

    if (awaiting.length) {
      lines.push(`Quick question — did these turn into jobs? One tap each:`);
      lines.push('');
      for (const l of awaiting.slice(0, 8)) {
        const who = l.convo.name || fmtPhone(l.convo.customer_phone);
        const what = l.convo.service || 'new job';
        lines.push(`${who} — ${what}`);
        lines.push(`  Booked it: ${links.outcomeUrl(client, l.convo.customer_phone, 'booked')}`);
        lines.push(`  Lost it:   ${links.outcomeUrl(client, l.convo.customer_phone, 'lost')}`);
        lines.push('');
      }
    }

    lines.push(`Your lead board (everything, always current):`);
    lines.push(`${(process.env.SITE_URL || 'https://tradetoolsmith.com')}/board.html?client=${encodeURIComponent(client.id)}&token=${encodeURIComponent(client.board_token)}`);
    lines.push('');
    lines.push(`The one habit that makes this pay: when you get an alert, call back within 10 minutes. That's the whole game — the system gets them to the table, the fast call-back seats them.`);
    lines.push('');
    lines.push(`Questions or anything acting odd? Just reply to this email.`);

    await send({
      to: client.owner_email,
      subject: `Your week: ${qualified.length} lead${qualified.length === 1 ? '' : 's'} caught for ${name}`,
      text: lines.join('\n')
    });
    sent++;
  }
  return new Response(`sent ${sent}`);
};

// Monday 7am Central (13:00 UTC in winter)

// v1 classic format — required because Netlify cannot execute streaming-mode
// (v2) functions on a schedule; v1 handlers run in buffered mode.
exports.handler = run;
exports.config = { schedule: '0 13 * * 1' };

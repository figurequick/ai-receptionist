// Hourly: emails people who entered their email in step 1 but never finished, 60–120 minutes later.
// Needs NETLIFY_API_TOKEN plus the email settings; does nothing until they are set.
const mail = require('../lib/mail.js');
const { enabled, send } = mail;
const { writeHeartbeat } = require('../lib/heartbeat');

async function run() {
  try { await writeHeartbeat('followup-partials'); } catch (e) {}
  const token = process.env.NETLIFY_API_TOKEN, site = process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
  if (!enabled() || !token || !site) { console.log('follow-ups not configured'); return new Response('off'); }
  const api = (p) => fetch(`https://api.netlify.com/api/v1/${p}`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  const forms = await api(`sites/${site}/forms`);
  const start = forms.find((f) => f.name === 'tool-start'), full = forms.find((f) => f.name === 'tool-request');
  if (!start) return new Response('no start form');
  const [starts, fulls] = await Promise.all([api(`forms/${start.id}/submissions?per_page=100`), full ? api(`forms/${full.id}/submissions?per_page=100`) : []]);
  const done = new Set(fulls.map((s) => String(s.data.email || '').toLowerCase()));
  const now = Date.now(), seen = new Set();
  let sent = 0;
  for (const s of starts) {
    const age = now - Date.parse(s.created_at), email = String(s.data.email || '').toLowerCase();
    if (age < 60 * 60e3 || age >= 120 * 60e3 || !email || done.has(email) || seen.has(email)) continue;
    seen.add(email);
    const site = process.env.SITE_URL || process.env.URL || '';
    await send({
      to: email,
      subject: 'Finish setting up your AI receptionist',
      text: `Hi,\n\nYou started setting up an AI receptionist${s.data.trade ? ` for your ${String(s.data.trade).toLowerCase()} business` : ''} but didn't finish.\n\nStart your 30-day trial online anytime: ${site}/signup.html\n\nPrefer a quick call first? Reply here or request a callback at ${site}/#final-form.\n\nTrade Toolsmith\n\nReply "stop" and we won't email you again.`
    });
    sent++;
  }
  return new Response(`sent ${sent}`);
};

exports.handler = run;

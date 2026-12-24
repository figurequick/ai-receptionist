// Netlify runs this on every verified (non-spam) form submission.
const { enabled, send, first } = require('../lib/mail');
const { putJsonIfNew } = require('../lib/store');
const { fetchWithTimeout } = require('../lib/http');

exports.handler = async (event) => {
  const { payload } = JSON.parse(event.body || '{}');
  if (!payload || payload.form_name !== 'tool-request') return { statusCode: 200, body: 'ignored' };
  const d = payload.data || {};
  const submissionId = String(payload.id || payload.submission_id || '').trim().slice(0, 200);
  if (submissionId) {
    try {
      const isNew = await putJsonIfNew('form-submission-seen/' + submissionId, { at: new Date().toISOString() });
      if (!isNew) return { statusCode: 200, body: 'duplicate' };
    } catch (error) {
      console.error('submission dedup unavailable', submissionId, error && error.message);
    }
  }
  const hot = d.intent === 'Start right away';
  const site = process.env.SITE_URL || process.env.URL || '';
  const booking = process.env.BOOKING_URL ? `\nWant to talk it through sooner? Pick a 30-minute call: ${process.env.BOOKING_URL}\n` : '';

  if (d.email) {
    await send({
      to: d.email,
      subject: 'Got it: your free plan is in progress',
      text: `Hi ${first(d.name)},\n\nThanks for telling us what happens with your leads today. Here's what you sent:\n\n"${String(d.problem || '').slice(0, 600)}"\n\nYour plan is already being drafted around what you told us — your trade, your numbers, your own words — and a real person reviews every line before it reaches you. Usually that's the same day. We may reply first with a quick question.\n${booking}\nOne thing worth trying right now: call your own business line from a friend's phone and don't answer. Whatever happens to that caller is what's costing you jobs — that's what we fix.\n\nTrade Toolsmith\n${site}\n\nYou're receiving this because you requested a plan on our website. Reply "stop" and we won't email you again.`
    });
  }

  // Instant text-back to leads who gave a phone: the product demonstrating itself.
  if (d.phone && d.sms_consent === 'yes' && process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TT_MARKETING_NUMBER) {
    try {
      const twilio = require('../lib/twilio');
      const hi = first(d.name);
      const prob = String(d.problem || '').split(/[.!\n]/)[0].slice(0, 90);
      const formText = `Hi ${hi}, it's Jacob from Trade Toolsmith — just read your note${prob ? ` about "${prob}"` : ''}. your plan is already being drafted — I review it myself before you see it, usually same-day. Quick question while it's in the works: roughly what percentage of your calls do you think you miss on a busy day? Reply here anytime. Reply STOP to opt out.`;
      const sent = await twilio.sendSms(process.env.TT_MARKETING_NUMBER, d.phone, formText);
      if (sent && sent.ok) {
        try {
          const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
          const client = await getClientByNumber(process.env.TT_MARKETING_NUMBER);
          if (client) {
            const at = new Date().toISOString();
            const convo = await getConvo(client.id, d.phone) || {
              client_id: client.id, customer_phone: d.phone, channel: 'sms',
              status: 'active', messages: [], created_at: at
            };
            convo.written_consent_at = at;
            convo.written_consent_source = 'website-form';
            convo.written_consent_page = d.page || d.landing_page || null;
            if (!Array.isArray(convo.messages)) convo.messages = [];
            convo.messages.push({ direction: 'out', body: formText, at, auto: true });
            await saveConvo(client.id, d.phone, convo);
          }
        } catch (e) { console.error('lead SMS consent record failed', e); }
      }
    } catch (e) { console.error('lead sms failed', e); }
  }

  const summary = `${hot ? 'HOT ' : ''}Lead [intent: ${d.intent || '?'}]: ${d.name || ''} (${d.business || d.trade || ''}) ${d.phone || d.email || ''}. Misses/wk: ${d.hours_per_week || '?'}, today: ${d.current_method || '?'}. ${String(d.problem || '').slice(0, 90)}`;
  if (process.env.OWNER_SMS_EMAIL) await send({ to: process.env.OWNER_SMS_EMAIL, subject: hot ? 'HOT lead' : 'New lead', text: summary.slice(0, 300) });

  // Kick off AI plan drafting in the background — the lead never waits on it.
  if (d.email) {
    try {
      const secret = process.env.INTERNAL_WEBHOOK_SECRET || '';
      const response = await fetchWithTimeout('https://tradetoolsmith.com/.netlify/functions/plan-draft-background', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret, name: d.name || '', business: d.business || '', trade: d.trade || '',
          email: d.email, phone: d.phone || '', current_method: d.current_method || '',
          hours_per_week: d.hours_per_week || '', problem: d.problem || '', intent: d.intent || ''
        }).toString()
      }, 8000);
      if (!response.ok) throw new Error(`plan worker returned ${response.status}`);
    } catch (e) { console.error('plan worker invoke failed', e); }
  }

  // Meta Conversions API: server-side Lead event, deduped with the browser pixel via shared event_id.
  if (process.env.META_CAPI_TOKEN && process.env.META_PIXEL_ID) {
    try {
      const crypto = require('crypto');
      const sha = (v) => crypto.createHash('sha256').update(String(v || '').trim().toLowerCase()).digest('hex');
      const phoneDigits = String(d.phone || '').replace(/\D/g, '');
      const userData = {};
      if (d.email) userData.em = [sha(d.email)];
      if (phoneDigits.length >= 10) userData.ph = [sha(phoneDigits.length === 10 ? '1' + phoneDigits : phoneDigits)];
      if (d.fbp) userData.fbp = d.fbp;
      if (d.fbc) userData.fbc = d.fbc;
      if (d.ua) userData.client_user_agent = d.ua;
      const body = {
        data: [{
          event_name: 'Lead',
          event_time: Math.floor(Date.now() / 1000),
          event_id: d.lead_event_id || undefined,
          action_source: 'website',
          event_source_url: d.landing_page || undefined,
          user_data: userData,
          custom_data: { content_name: 'tool-request', currency: 'USD', value: 0 }
        }]
      };
      const r = await fetchWithTimeout(`https://graph.facebook.com/v21.0/${process.env.META_PIXEL_ID}/events?access_token=${process.env.META_CAPI_TOKEN}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      }, 8000);
      if (!r.ok) console.error('capi failed', r.status, (await r.text()).slice(0, 200));
    } catch (e) { console.error('capi error', e); }
  }
  return { statusCode: 200, body: 'ok' };
};

const { send } = require('../lib/mail');

exports.handler = async (event) => {
  const { payload } = JSON.parse(event.body || '{}');
  if (!payload || !['tool-request', 'tool-request-v2'].includes(payload.form_name)) return { statusCode: 200, body: 'ignored' };

  const d = payload.data || {};
  const clean = (value, max) => String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
  const name = clean(d.name, 80);
  const phone = clean(d.phone, 30);
  const trade = clean(d.trade, 40);
  const business = clean(d.business_name, 120);
  const leadType = clean(d.lead_type, 20);
  const from = clean(d.utm_content, 80) || clean(d.page, 80);
  const money = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? `$${Math.round(n).toLocaleString('en-US')}` : ''; };
  const calc = [money(d.calc_job_value) && `job ${money(d.calc_job_value)}`,
    clean(d.calc_missed_calls, 10) && `${clean(d.calc_missed_calls, 10)} missed/wk`,
    clean(d.calc_close_rate, 10) && `${clean(d.calc_close_rate, 10)}% close`,
    money(d.calc_monthly_loss) && `est. missed ${money(d.calc_monthly_loss)}/mo (${money(Number(d.calc_monthly_loss) * 12)}/yr)`]
    .filter(Boolean).join(', ');
  const subject = `CALL BACK NOW: ${name} ${phone}`;
  const text = [`Call back same day. ${name}${business ? ` (${business})` : ''}${trade ? `, ${trade}` : ''}, ${phone}.`,
    leadType ? `Type: ${leadType}.` : '', calc ? `Calculator: ${calc}.` : '', `From: ${from}`]
    .filter(Boolean).join(' ').slice(0, 499);
  const recipients = new Map();

  [process.env.OWNER_EMAIL, process.env.OWNER_SMS_EMAIL].forEach((value) => {
    const to = String(value || '').trim();
    if (to && !recipients.has(to.toLowerCase())) recipients.set(to.toLowerCase(), to);
  });

  for (const to of recipients.values()) {
    try {
      await send({ to, subject, text });
    } catch (error) {
      console.error('owner callback alert failed', error);
    }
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
      const r = await fetch(`https://graph.facebook.com/v21.0/${process.env.META_PIXEL_ID}/events?access_token=${process.env.META_CAPI_TOKEN}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      });
      if (!r.ok) console.error('capi failed', r.status, (await r.text()).slice(0, 200));
    } catch (error) {
      console.error('capi error', error);
    }
  }

  return { statusCode: 200, body: 'ok' };
};

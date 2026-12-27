// Every 5 minutes: any owner alert still undelivered 5 minutes after sending gets
// escalated — email plus an actual VOICE CALL to the owner, the can't-ignore channel.
// Rationale: carrier-filtered owner alerts are invisible in aggregate metrics when a
// single customer is affected; one filtered alert on a hot lead reads as product failure.
const { getJson, putJson, deleteKey } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { fetchWithTimeout } = require('../lib/http');

const MAX_AGE_MS = 5 * 60e3;
const EXPIRE_MS = 24 * 3600e3; // pending records older than a day are carrier-lost; stop watching them
const OWNER_EMAIL = process.env.OWNER_ALERT_EMAIL || '';

async function placeEscalationCall(fromNumber, toNumber, businessName, accountSid) {
  const sid = accountSid || process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return { ok: false };
  const auth = Buffer.from(sid + ':' + token).toString('base64');
  const say = `This is Trade Toolsmith with an urgent delivery alert. A lead alert text message for ${businessName || 'your business'} did not reach your phone — your carrier may be filtering messages. Check your lead board and email right now. A customer may be waiting.`;
  const twimlBody = `<Response><Say voice="alice">${say.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Say></Response>`;
  const r = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: fromNumber, To: toNumber, Twiml: twimlBody }).toString()
  }, 8000);
  return { ok: r.ok };
}

async function run() {
  try {
    const { getStore } = require('@netlify/blobs');
    let store;
    try { store = getStore('lead-response'); } catch (e) {
      store = getStore({ name: 'lead-response', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN });
    }
    const listed = await store.list({ prefix: 'alert-pending/' });
    const keys = (listed.blobs || []).map(b => b.key);
    let escalated = 0, expired = 0;
    for (const key of keys) {
      const rec = await getJson(key, null);
      if (!rec || !rec.at) { await deleteKey(key); continue; }
      const age = Date.now() - Date.parse(rec.at);
      if (age > EXPIRE_MS) { await deleteKey(key); expired++; continue; }
      if (age < MAX_AGE_MS || rec.escalated_at) continue;

      // Escalate: email configured ops address + voice call to the owner using tenant subaccount when set.
      let emailOk = false;
      let callOk = false;
      const client = rec.client_id ? await getJson(`clients/${rec.client_id}`, null) : null;
      if (mailEnabled() && OWNER_EMAIL) {
        try {
          await send({
            to: OWNER_EMAIL,
            subject: `ALERT UNDELIVERED — ${rec.business_name || rec.client_id} owner alert never arrived`,
            text: `An owner alert text sent ${Math.round(age / 60e3)} minutes ago was never confirmed delivered by the carrier.\n\nClient: ${rec.business_name || rec.client_id}\nOwner phone: ${rec.owner_phone}\nCustomer waiting: ${rec.customer_phone || 'unknown'}\nKind: ${rec.kind}\n\nIf this repeats, the owner's carrier is filtering the system number — consider whitelisting instructions or a number change.`
          });
          emailOk = true;
        } catch (e) { console.error('escalation email failed', e); }
      }
      if (rec.owner_phone && rec.twilio_number) {
        try {
          const callRes = await placeEscalationCall(rec.twilio_number, rec.owner_phone, rec.business_name, client && client.twilio_subaccount_sid);
          callOk = !!(callRes && callRes.ok);
        } catch (e) { console.error('escalation call failed', e); }
      }
      if (emailOk || callOk) {
        rec.escalated_at = new Date().toISOString();
        await putJson(key, rec);
        escalated++;
      } else {
        console.error('escalation failed on all channels; will retry', key);
      }
    }
    return new Response(`escalated ${escalated}, expired ${expired}`);
  } catch (e) {
    console.error('alert-escalation error', e);
    return new Response('error', { status: 500 });
  }
}

exports.handler = run;
exports.config = { schedule: '*/5 * * * *' };

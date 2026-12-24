// Minimal Twilio REST helper (no SDK dependency).
const enabled = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
const { fetchWithTimeout } = require('./http');
const isTextableNumber = number => /^\+1\d{10}$/.test(String(number || ''));
const OPT_OUT_LINE = 'Reply STOP to opt out.';
function withOptOut(convo, body, client) {
  const priorOut = ((convo && convo.messages) || []).some(m => m.direction === 'out' && !m.failed);
  if (priorOut || !body) return body;
  const businessName = client && client.business_name;
  const prefix = businessName && !String(body).toLowerCase().includes(String(businessName).toLowerCase())
    ? `${businessName}: `
    : '';
  const suffix = /\bSTOP\b/i.test(String(body)) ? '' : ' ' + OPT_OUT_LINE;
  const availableBodyLength = 425 - prefix.length - suffix.length;
  const identifiedBody = prefix
    ? prefix + String(body).slice(0, Math.max(0, availableBodyLength))
    : body;
  return identifiedBody + suffix;
}
const missedCallSmsEnabled = client => !!client && client.sms_disabled !== true && client.missed_call_sms === true;

async function sendSms(from, to, body) {
  try {
    const client = await require('./store').getClientByNumber(from);
    if (client && client.sms_disabled === true) {
      console.log('sms disabled for', from, '— not sending');
      return { ok: false, skipped: true, disabled: true };
    }
  } catch (e) {}
  if (!enabled()) { console.log('twilio not configured; would text', to, body); return { skipped: true }; }
  const auth = Buffer.from(process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN).toString('base64');
  const r = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      From: from, To: to, Body: body,
      // Carrier delivery truth — Twilio posts queued/sent/delivered/undelivered/failed back to us.
      StatusCallback: 'https://tradetoolsmith.com/.netlify/functions/sms-status'
    }).toString()
  }, 8000);
  if (!r.ok) {
    console.error('twilio sms failed', r.status, await r.text());
    try { require('./metrics').smsFailed(); } catch (e) {}
  } else {
    try { require('./metrics').smsSent(); } catch (e) {}
  }
  let sid = null;
  if (r.ok) { try { sid = (await r.clone().json()).sid; } catch (e) {} }
  return { ok: r.ok, sid };
}

// TwiML helpers
const twiml = (inner) => `<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`;
const xmlEscape = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Verify X-Twilio-Signature so only Twilio can invoke the webhooks.
// Spec: HMAC-SHA1 of (url + sorted POST params concatenated) keyed with the auth token, base64.
function validSignature(event) {
  if (!enabled()) return true; // local/dev only; production always has the token
  const crypto = require('crypto');
  const headers = event.headers || {};
  const sig = headers['x-twilio-signature'] || headers['X-Twilio-Signature'];
  if (!sig) return false;
  const host = headers['x-forwarded-host'] || headers.host || '';
  const proto = headers['x-forwarded-proto'] || 'https';
  let rawUrl = null;
  try { rawUrl = event.rawUrl ? new URL(event.rawUrl) : null; } catch (e) {}
  const path = (rawUrl && rawUrl.pathname) || event.path || '';
  let query = rawUrl && rawUrl.search;
  if (!query && typeof event.rawQuery === 'string' && event.rawQuery) {
    query = event.rawQuery.startsWith('?') ? event.rawQuery : `?${event.rawQuery}`;
  }
  if (!query && event.queryStringParameters && Object.keys(event.queryStringParameters).length) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(event.queryStringParameters)) {
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item != null) params.append(key, String(item));
      }
    }
    const serialized = params.toString();
    if (serialized) query = `?${serialized}`;
  }
  const signedPath = path + (query || '');
  const candidates = [`${proto}://${host}${signedPath}`];
  if (host && !host.includes('tradetoolsmith.com')) candidates.push(`https://tradetoolsmith.com${signedPath}`);
  const params = new URLSearchParams(event.body || '');
  const keys = [...params.keys()].sort();
  for (const url of candidates) {
    let data = url;
    for (const k of keys) data += k + params.get(k);
    const expected = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN).update(data).digest('base64');
    if (expected === sig) return true;
  }
  return false;
}

module.exports = { enabled, isTextableNumber, sendSms, twiml, xmlEscape, validSignature, withOptOut, missedCallSmsEnabled };

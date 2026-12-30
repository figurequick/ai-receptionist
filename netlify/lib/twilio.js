// Minimal Twilio REST helper (no SDK dependency).
const enabled = () => !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
const { fetchWithTimeout } = require('./http');
const isTextableNumber = number => /^\+1\d{10}$/.test(String(number || ''));
const OPT_OUT_LINE = 'Reply STOP to opt out.';
const SUBACCOUNT_TOKEN_TTL_MS = 10 * 60 * 1000;
const subaccountTokenCache = new Map();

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

async function sendSms(from, to, body, { ownerAlert = false } = {}) {
  // GSM-clean EVERY send (owner, caller, AI reply, prospect): one em dash or
  // curly quote forces UCS-2 encoding and triples segment cost.
  body = toGsm(body);
  let accountSid = process.env.TWILIO_ACCOUNT_SID;
  try {
    const client = await require('./store').getClientByNumber(from);
    if (client && !ownerAlert && client.sms_disabled === true) {
      console.log('sms disabled for', from, '— not sending');
      return { ok: false, skipped: true, disabled: true };
    }
    if (client) accountSid = accountSidForClient(client);
  } catch (e) {}
  if (!enabled()) { console.log('twilio not configured; would text', to, body); return { skipped: true }; }
  const auth = Buffer.from(process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN).toString('base64');
  const r = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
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
function validSignature(event, authToken = process.env.TWILIO_AUTH_TOKEN) {
  // Fail closed: no token configured means nothing can be verified, so
  // nothing is trusted. (Production must have TWILIO_AUTH_TOKEN set.)
  if (!authToken) return false;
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
    const expected = crypto.createHmac('sha1', authToken).update(data).digest();
    const received = Buffer.from(String(sig), 'base64');
    if (received.length === expected.length && crypto.timingSafeEqual(received, expected)) return true;
  }
  return false;
}

function accountSidForClient(client) {
  return (client && client.twilio_subaccount_sid) || process.env.TWILIO_ACCOUNT_SID;
}

function accountMatchesClient(client, accountSid) {
  const expected = (client && client.twilio_subaccount_sid) || null;
  const got = accountSid && accountSid !== process.env.TWILIO_ACCOUNT_SID ? accountSid : null;
  return expected === got;
}

async function subaccountAuthToken(accountSid, { fresh = false } = {}) {
  if (!accountSid || !enabled() || typeof fetch !== 'function') return null;
  const cached = subaccountTokenCache.get(accountSid);
  if (!fresh && cached && Date.now() - cached.at < SUBACCOUNT_TOKEN_TTL_MS) return cached.token;
  if (fresh || cached) subaccountTokenCache.delete(accountSid);

  try {
    const auth = Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64');
    const response = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}.json`, {
      headers: { Authorization: 'Basic ' + auth }
    }, 8000);
    if (!response.ok) return null;
    const data = await response.json();
    if (data.owner_account_sid !== process.env.TWILIO_ACCOUNT_SID || data.status !== 'active' || !data.auth_token) return null;
    subaccountTokenCache.set(accountSid, { token: data.auth_token, at: Date.now() });
    return data.auth_token;
  } catch (error) {
    return null;
  }
}

async function verifyTwilioRequest(event) {
  if (!enabled()) return false; // fail closed when Twilio env is missing
  const body = event && event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event && event.body) || '';
  const accountSid = new URLSearchParams(body).get('AccountSid');
  if (!accountSid || accountSid === process.env.TWILIO_ACCOUNT_SID) return validSignature(event);

  let client;
  try {
    const clients = await require('./store').listClients();
    client = (clients || []).find(candidate => candidate.twilio_subaccount_sid === accountSid);
  } catch (error) {
    return false;
  }
  if (!client) return false;

  const token = await subaccountAuthToken(accountSid);
  if (!token) return false;
  if (validSignature(event, token)) return true;

  const freshToken = await subaccountAuthToken(accountSid, { fresh: true });
  return !!freshToken && validSignature(event, freshToken);
}

function toGsm(text) {
  return String(text == null ? '' : text)
    .replace(/[—–]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/\u00a0/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\n]/g, '');
}

function _resetSubaccountTokenCache() {
  subaccountTokenCache.clear();
}

module.exports = {
  enabled,
  isTextableNumber,
  sendSms,
  twiml,
  xmlEscape,
  validSignature,
  verifyTwilioRequest,
  accountSidForClient,
  accountMatchesClient,
  subaccountAuthToken,
  _resetSubaccountTokenCache,
  toGsm,
  withOptOut,
  missedCallSmsEnabled
};

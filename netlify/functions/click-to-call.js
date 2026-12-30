// Click-to-call bridge for cold outreach.
// Jacob taps "call" in the pipeline -> we ring HIS cell from the business number,
// then connect the prospect. The prospect sees the local 318 number as caller ID,
// never Jacob's personal cell.
// POST { token, to } -> { ok: true } or error
const { fetchWithTimeout } = require('../lib/http');
const { safeEqual } = require('../lib/security');
const OWNER_CELL = process.env.PIPELINE_OWNER_CELL || '+13373290173';
const CALLER_ID = process.env.PIPELINE_CALLER_ID || '+13185158267';

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method not allowed' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!safeEqual(d.token, process.env.ADMIN_SECRET)) return { statusCode: 403, body: 'forbidden' };

  // Strict E.164 validation — this endpoint spends real money, so the target must be a plain US number.
  const to = String(d.to || '').replace(/[^\d+]/g, '');
  if (!/^\+1\d{10}$/.test(to)) return { statusCode: 400, body: 'invalid number' };

  const sid = process.env.TWILIO_ACCOUNT_SID;
  const tokenAuth = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !tokenAuth) return { statusCode: 500, body: 'twilio not configured' };

  const connectUrl = 'https://tradetoolsmith.com/.netlify/functions/click-to-call-connect?to=' + encodeURIComponent(to);
  try {
    const res = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + Buffer.from(sid + ':' + tokenAuth).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: new URLSearchParams({
        To: OWNER_CELL,
        From: CALLER_ID,
        Url: connectUrl,
        Timeout: '20'
      }).toString()
    }, 8000);
    const data = await res.json();
    if (!res.ok) {
      console.error('click-to-call twilio error', data);
      return { statusCode: 502, body: JSON.stringify({ error: data.message || 'twilio error' }) };
    }
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, sid: data.sid }) };
  } catch (e) {
    console.error('click-to-call failed', e);
    return { statusCode: 500, body: 'call failed' };
  }
};

const { getJson, putJson } = require('../lib/store');
const { send } = require('../lib/mail');
const { CHECK_FROM } = require('../lib/demo-check');

const DEMO = process.env.TT_DEMO_NUMBER;
const EXPECTED_VOICE_URL = (process.env.SITE_URL || 'https://tradetoolsmith.com') + '/.netlify/functions/twilio-voice';
const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || 'pro.flowify@gmail.com';
const FIVE_MINUTES = 5 * 60 * 1000;

function result(body) {
  return { statusCode: 200, body: JSON.stringify(body) };
}

async function twilioRequest(path, options = {}) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!accountSid || !authToken) throw new Error('Twilio credentials are not configured');

  const authorization = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/${path}`, {
    method: options.method || 'GET',
    headers: Object.assign({ Authorization: authorization }, options.headers || {}),
    ...(options.body === undefined ? {} : { body: options.body })
  });
  if (!response.ok) throw new Error(`Twilio API request failed (${response.status})`);
  return response.json();
}

async function notifyFailure(reasons) {
  try {
    const result = await send({
      to: OWNER_ALERT_EMAIL,
      subject: 'Demo line check FAILED',
      text: `Demo line check failed:\n\n${reasons.map(reason => `- ${reason}`).join('\n')}\n\nCall (318) 515-8267 to confirm`
    });
    return result && (result.ok === true || result.skipped === true);
  } catch (error) {
    console.error('demo line check failure email failed', error && error.message);
    return false;
  }
}

async function finish(key, state, timestamp, reasons) {
  const notified = !reasons.length || await notifyFailure(reasons);
  if (!notified) {
    const pending = Object.assign({}, state);
    delete pending.done;
    await putJson(key, pending);
    return result({ done: false, failed: true, retry: true, reasons });
  }

  const completed = Object.assign({}, state, {
    done: true,
    completed_at: new Date(timestamp).toISOString()
  });
  await putJson(key, completed);
  return result({ done: true, failed: reasons.length > 0, reasons });
}

async function verify(today, placedAt) {
  const reasons = [];

  try {
    const data = await twilioRequest(`IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(DEMO)}`);
    const number = (data.incoming_phone_numbers || []).find(entry => entry.phone_number === DEMO);
    if (!number) {
      reasons.push(`Twilio number ${DEMO} was not found.`);
    } else {
      if (number.voice_url !== EXPECTED_VOICE_URL) {
        reasons.push(`Twilio voice URL is ${number.voice_url || '(empty)'}, expected ${EXPECTED_VOICE_URL}.`);
      }
      if (number.voice_method !== 'POST') {
        reasons.push(`Twilio voice method is ${number.voice_method || '(empty)'}, expected POST.`);
      }
    }
  } catch (error) {
    reasons.push(`Could not verify Twilio number configuration: ${error.message}`);
  }

  let inboundCalls = [];
  try {
    const query = new URLSearchParams({
      To: DEMO,
      From: CHECK_FROM,
      'StartTime>': today
    });
    const data = await twilioRequest(`Calls.json?${query}`);
    inboundCalls = (data.calls || []).filter(call =>
      call.direction === 'inbound' &&
      call.from === CHECK_FROM &&
      call.to === DEMO &&
      Date.parse(call.start_time) >= placedAt - 60000
    );
    if (!inboundCalls.length) {
      reasons.push(`No inbound call from ${CHECK_FROM} to ${DEMO} was found for ${today}.`);
    }
  } catch (error) {
    reasons.push(`Could not verify the demo call log: ${error.message}`);
  }

  if (inboundCalls.length) {
    let sipChildFound = false;
    const childErrors = [];
    for (const inbound of inboundCalls) {
      if (!inbound.sid) continue;
      try {
        const query = new URLSearchParams({ ParentCallSid: inbound.sid });
        const data = await twilioRequest(`Calls.json?${query}`);
        if ((data.calls || []).some(call =>
          typeof call.to === 'string' &&
          call.to.toLowerCase().startsWith('sip:') &&
          call.to.toLowerCase().includes('sip.retellai.com') &&
          call.status === 'completed' &&
          Number(call.duration) >= 10
        )) {
          sipChildFound = true;
          break;
        }
      } catch (error) {
        childErrors.push(`Could not verify child calls for inbound call ${inbound.sid}: ${error.message}`);
      }
    }
    if (!sipChildFound) {
      if (childErrors.length) reasons.push(...childErrors);
      else reasons.push('No completed SIP child call to sip.retellai.com lasting at least 10 seconds was found.');
    }
  }

  const webhookRecord = await getJson(`demo-line-check-call/${today}`, null);
  if (!webhookRecord) {
    reasons.push('The Retell webhook record for the demo check call is missing.');
  } else {
    if (!(Date.parse(webhookRecord.at) >= placedAt)) {
      reasons.push('The Retell webhook record predates the demo check call or has an invalid timestamp.');
    }
    if (webhookRecord.greeting_ok !== true) {
      reasons.push('The demo call transcript did not include "virtual assistant".');
    }
  }

  return reasons;
}

async function run(now = Date.now()) {
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  const nowIso = new Date(timestamp).toISOString();
  const today = nowIso.slice(0, 10);
  const key = `demo-line-check/${today}`;
  let state = await getJson(key, null);

  if (state && state.done) return result({ done: true, skipped: true });

  if (!state) {
    let call;
    try {
      if (!DEMO) throw new Error('TT_DEMO_NUMBER is not configured');
      call = await twilioRequest('Calls.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          To: DEMO,
          From: CHECK_FROM,
          Twiml: '<Response><Pause length="20"/></Response>'
        })
      });
      if (!call.sid) throw new Error('Twilio did not return a call SID');
    } catch (error) {
      const reason = `Could not place the demo line test call: ${error.message}`;
      return finish(key, { placed_at: nowIso, call_sid: null, failure: reason }, timestamp, [reason]);
    }

    state = { call_sid: call.sid, placed_at: nowIso };
    await putJson(key, state);
    return result({ placed: true, call_sid: call.sid });
  }

  const placedAt = Date.parse(state.placed_at || '');
  if (Number.isFinite(placedAt) && timestamp - placedAt < FIVE_MINUTES) {
    return result({ waiting: true, call_sid: state.call_sid || null });
  }

  const reasons = [];
  if (state.failure) reasons.push(state.failure);
  if (!state.call_sid || !Number.isFinite(placedAt)) {
    reasons.push('The stored demo call state is missing its call SID or placement time.');
  }
  reasons.push(...await verify(today, placedAt));
  return finish(key, state, timestamp, reasons);
}

exports.handler = async () => run();
exports.run = run;

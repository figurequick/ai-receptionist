// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting and offers explicit keypad consent for a text.
const { twiml, xmlEscape, validSignature, verifyTwilioRequest, accountMatchesClient, isTextableNumber } = require('../lib/twilio');
const { formatPhone } = require('../lib/phone');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { registerPhoneCall } = require('../lib/retell');
const { sendMissedCallAlert } = require('../lib/missed-call-alert');
const { sendFounderText } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { observeInbound, maybeAutoActivate } = require('../lib/provisioning');
const { isDemoCheckCall, personalDemoFor } = require('../lib/demo-check');

async function handle(event, background) {
  const params = new URLSearchParams(event.body || '');
  const accountSid = params.get('AccountSid');
  const verified = accountSid && accountSid !== process.env.TWILIO_ACCOUNT_SID
    ? await verifyTwilioRequest(event)
    : validSignature(event);
  if (!verified) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
  const caller = params.get('From') || '';
  const callerTextable = isTextableNumber(caller);
  const toNumber = params.get('To') || params.get('Called') || '';
  const callSid = params.get('CallSid') || '';
  const demoCheck = isDemoCheckCall(caller, toNumber);
  const personalDemo = demoCheck ? null : await personalDemoFor(caller, toNumber);

  // Dedup retried voice webhooks — a retry must not re-send the opening text or owner alerts.
  if (callSid) {
    const { getJson, putJson } = require('../lib/store');
    const seenKey = 'voice-seen/' + callSid;
    if (await getJson(seenKey, null)) {
      console.log('duplicate voice delivery suppressed', callSid);
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Hangup/>') };
    }
    await putJson(seenKey, { at: new Date().toISOString() });
  }
  if (personalDemo && callSid) {
    try {
      const { updateJson } = require('../lib/store');
      await updateJson(`personal-demo-call/${callSid}`, current =>
        current || { at: new Date().toISOString() },
      { consistency: 'strong' });
    } catch (error) {
      console.error('personal demo call marker failed', callSid, error.message);
    }
  }

  if (process.env.TT_DEMO_NUMBER && toNumber === process.env.TT_DEMO_NUMBER && !demoCheck) {
    const time = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago',
      hour: 'numeric',
      minute: '2-digit'
    }).format(new Date());
    background.push(sendFounderText(
      `Demo line call from ${/^\+\d{8,15}$/.test(caller) ? formatPhone(caller) : 'a hidden number'} at ${time}.`
    ).catch(error => console.error('demo line founder text failed', error && error.message)));
  }

  try { require('../lib/metrics').voiceEvent(); } catch (e) {}
  const client = await getClientByNumber(toNumber);

  if (!client) {
    console.error('no client for number', toNumber);
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(`<Say voice="Google.en-US-Neural2-F">Thanks for calling. Please try again in a moment.</Say><Hangup/>`) };
  }
  if (!accountMatchesClient(client, accountSid)) return { statusCode: 403, body: 'forbidden' };

  if (client.self_serve && !personalDemo) {
    const destination = client.transfer_number || client.owner_phone;
    if (client.service_suspended) {
      const body = destination && params.get('ForwardedFrom') !== destination
        ? `<Dial timeout="25">${xmlEscape(destination)}</Dial>`
        : '<Say>Sorry, we cannot take your call right now.</Say><Hangup/>';
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(body) };
    }
    try {
      const obs = await observeInbound(client, params);
      if (obs && obs.isAutoTest) {
        if (obs.autoActivate) {
          try { await maybeAutoActivate(client.id); } catch (err) { console.error('auto activate failed', err && err.message); }
        }
        return {
          statusCode: 200,
          headers: { 'Content-Type': 'text/xml' },
          body: twiml('<Say voice="Polly.Joanna-Generative">Forwarding test passed. Your Trade Toolsmith receptionist is connected and ready.</Say><Hangup/>')
        };
      }
    }
    catch (error) { console.error('forwarding observation failed', error.message); }
  }

  if (!personalDemo && client.ring_owner_first === true && client.owner_phone) {
    const bridgeUrl = `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step: 'owner-ring-done', to: toNumber }).toString()}`;
    const callerId = callerTextable ? '' : ` callerId="${xmlEscape(toNumber)}"`;
    const body = twiml(
      `<Dial${callerId} timeout="12" action="${xmlEscape(bridgeUrl)}" method="POST">${xmlEscape(client.owner_phone)}</Dial>`
    );
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
  }

  let callerOptedOut = false;
  if (!demoCheck && !personalDemo) {
    const now = new Date().toISOString();
    let convo = await getConvo(client.id, caller);
    // A caller who texted STOP (closed thread) is never asked about texting again.
    callerOptedOut = !!(convo && convo.status === 'closed');
    if (!convo) {
      convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    }

    convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: callSid, voice_only: true });
    await saveConvo(client.id, caller, convo);
  }

  if (client.ai_receptionist === true && process.env.RETELL_API_KEY && process.env.RETELL_AGENT_ID) {
    let retellCallId = null;
    // Ask the text-consent question only when this shop allows customer
    // texting, the caller's number can receive texts, and they have not
    // opted out. Demo calls never ask. A clear yes is recorded after the
    // call (retell-webhook) before any text is sent.
    const textOk = !demoCheck && !personalDemo && client.demo !== true && callerTextable && !callerOptedOut &&
      client.sms_disabled !== true && client.missed_call_sms === true;
    try {
      retellCallId = await registerPhoneCall({
        client, caller, toNumber, callSid, textOk, hasCallerId: callerTextable, personalDemo
      });
    }
    catch (error) { console.error('Retell call registration failed', error && error.message); }
    if (retellCallId) {
      const bridgeUrl = step => `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step, to: toNumber }).toString()}`;
      const sipUri = `sip:${retellCallId}@sip.retellai.com;transport=tcp`;
      const body = twiml(
        `<Dial action="${xmlEscape(bridgeUrl('done'))}" referUrl="${xmlEscape(bridgeUrl('refer'))}" method="POST" referMethod="POST" timeout="10">` +
        `<Sip>${xmlEscape(sipUri)}</Sip></Dial>`
      );
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
    }
  }

  if (demoCheck || personalDemo) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Hangup/>') };
  }

  await sendMissedCallAlert(client, toNumber, caller);
  const body = pressTwoTwiml(client);
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
}

const FOUNDER_TEXT_WAIT_MS = 2000;
exports.handler = async (event) => {
  const background = [];
  const response = await handle(event, background);
  if (background.length) {
    let timer;
    await Promise.race([
      Promise.allSettled(background),
      new Promise(resolve => { timer = setTimeout(resolve, FOUNDER_TEXT_WAIT_MS); })
    ]);
    clearTimeout(timer);
  }
  return response;
};

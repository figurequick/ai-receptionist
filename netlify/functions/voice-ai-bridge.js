// Twilio callback endpoint for the Retell AI receptionist bridge.
const { twiml, xmlEscape, verifyTwilioRequest, accountMatchesClient } = require('../lib/twilio');
const { formatPhone } = require('../lib/phone');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { sendMissedCallAlert } = require('../lib/missed-call-alert');
const { notifyOwner } = require('../lib/notify');
const { getClientByNumber, getConvo, saveConvo, updateJson, mergeBoardEntry } = require('../lib/store');

function queryParams(event) {
  const raw = String(event.rawUrl || '');
  const query = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : '';
  const params = new URLSearchParams(String(query).replace(/^\?/, ''));
  for (const [key, value] of Object.entries(event.queryStringParameters || {})) {
    if (params.has(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  return params;
}

function xmlResponse(body) {
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
}

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) return { statusCode: 403, body: 'forbidden' };
  const query = queryParams(event);
  const step = query.get('step') || '';
  const toNumber = query.get('to') || '';
  const form = new URLSearchParams(event.body || '');

  // Always verify tenant and Twilio account ownership before any side effect or confirmation copy.
  const client = await getClientByNumber(toNumber);
  if (!client) {
    return xmlResponse(twiml('<Say voice="Polly.Joanna-Generative"><s>Thanks for calling.</s><break time="400ms"/><s>Please try again in a moment.</s></Say><Hangup/>'));
  }

  const accountSid = form.get('AccountSid');
  if (!accountMatchesClient(client, accountSid)) return { statusCode: 403, body: 'forbidden' };

  if (step === 'transfer-done') {
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    const caller = form.get('From') || '';
    const callSid = form.get('CallSid') || '';
    let alreadyAlerted = false;
    if (callSid) {
      await updateJson(`transfer-alert-seen/${callSid}`, current => {
        if (current) { alreadyAlerted = true; return undefined; }
        return { client_id: client.id, at: new Date().toISOString() };
      });
    }
    let alerted = alreadyAlerted;
    if (!alreadyAlerted) {
      const now = new Date().toISOString();
      if (caller) {
        try {
          await updateJson(`convos/${client.id}/${encodeURIComponent(caller)}`, current => {
            const next = current ? { ...current } : {
              client_id: client.id, customer_phone: caller, channel: 'voice', status: 'active', messages: [], created_at: now
            };
            next.urgency = 'emergency';
            next.messages = [...(Array.isArray(next.messages) ? next.messages : []), {
              direction: 'in', body: '[emergency transfer unanswered]', at: now, call_sid: callSid, voice_only: true
            }];
            next.updated_at = now;
            return next;
          });
          await mergeBoardEntry(client.id, caller);
        } catch (e) { console.error('emergency transfer convo save failed', e.message); }
      }
      let smsOk = false;
      let emailOk = false;
      try {
        const res = await sendMissedCallAlert(client, toNumber, caller);
        smsOk = !!(res && res.smsOk);
        emailOk = !!(res && res.emailOk);
      } catch (e) { console.error('emergency transfer sms alert failed', e.message); }
      if (!emailOk && client.owner_email) {
        try {
          const emailRes = await notifyOwner(client, {
            kind: 'emergency-transfer-missed',
            subject: `URGENT: Unanswered emergency transfer from ${formatPhone(caller) || 'caller'}`,
            text: `An emergency transfer call for ${client.business_name || client.id} could not reach you.
Caller: ${formatPhone(caller) || 'Unknown'}
CallSid: ${callSid || 'n/a'}
Please call back immediately.`
          });
          emailOk = !!(emailRes && emailRes.ok);
        } catch (e) { console.error('emergency transfer email alert failed', e.message); }
      }
      alerted = smsOk || emailOk;
    }
    if (alerted) {
      return xmlResponse(twiml(
        `<Say voice="Polly.Joanna-Generative"><s>We couldn't reach the owner.</s><break time="400ms"/><s>Your emergency has been marked, and the owner has been alerted.</s><break time="400ms"/><s>If anyone is in danger, hang up and call nine-one-one.</s></Say><Hangup/>`
      ));
    }
    return xmlResponse(twiml(
      `<Say voice="Polly.Joanna-Generative"><s>We couldn't reach the owner right now.</s><break time="400ms"/><s>Please try calling again shortly.</s><break time="400ms"/><s>If anyone is in danger, hang up and call nine-one-one.</s></Say><Hangup/>`
    ));
  }

  if (step === 'owner-ring-done') {
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    const caller = form.get('From') || '';
    const now = new Date().toISOString();
    const convo = await getConvo(client.id, caller) ||
      { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: form.get('CallSid') || '', voice_only: true });
    await saveConvo(client.id, caller, convo);
    try { await sendMissedCallAlert(client, toNumber, caller); }
    catch (e) { console.error('missed call owner alert failed', e); }
    return xmlResponse(pressTwoTwiml(client));
  }

  if (step === 'refer') {
    if (!client.owner_phone) {
      return xmlResponse(twiml('<Say voice="Polly.Joanna-Generative"><s>Sorry, nobody could pick up.</s><break time="400ms"/><s>The team will call you back.</s></Say><Hangup/>'));
    }
    const transferDoneUrl = `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step: 'transfer-done', to: toNumber }).toString()}`;
    return xmlResponse(twiml(
      `<Dial callerId="${xmlEscape(toNumber)}" timeout="25" action="${xmlEscape(transferDoneUrl)}" method="POST">${xmlEscape(client.transfer_number || client.owner_phone)}</Dial>`
    ));
  }

  if (step === 'done') {
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    try { await sendMissedCallAlert(client, toNumber, form.get('From') || ''); }
    catch (e) { console.error('missed call owner alert failed', e); }
    return xmlResponse(pressTwoTwiml(client));
  }

  return xmlResponse(twiml('<Hangup/>'));
};

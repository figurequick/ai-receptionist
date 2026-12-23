const { sendOwnerAlert, aiCallAlertSms } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo, saveLead, putJson, putJsonIfNew, deleteKey } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { boardShortUrl } = require('../lib/links');
const { verifyWebhookSignature } = require('../lib/retell');
const { workerBaseUrl } = require('../lib/worker-url');
const { isTextableNumber } = require('../lib/twilio');
const { bookLead } = require('../lib/jobber');
const { isDemoCheckCall } = require('../lib/demo-check');
const { notifyOwner } = require('../lib/notify');
const { recordTestCall } = require('../lib/provisioning');

const response = (statusCode, body) => ({ statusCode, body });

function rawBody(event) {
  const body = typeof event.body === 'string' ? event.body : '';
  return event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

function workerUrl(event) {
  return `${workerBaseUrl(event)}/.netlify/functions/voice-texter-background`;
}

function normalizeCallbackNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return '';
}

exports.handler = async (event) => {
  const body = rawBody(event);
  const headers = event.headers || {};
  const signature = headers['x-retell-signature'] || headers['X-Retell-Signature'];
  if (!verifyWebhookSignature(body, signature, process.env.RETELL_WEBHOOK_KEY || process.env.RETELL_API_KEY)) {
    return response(401, 'unauthorized');
  }

  let payload;
  try { payload = JSON.parse(body); } catch (error) { return response(400, 'bad json'); }
  if (!payload || payload.event !== 'call_analyzed') return response(200, 'ignored');

  const call = payload.call || {};
  const callId = call.call_id || '';
  const metadata = call.metadata || {};
  const caller = call.from_number || '';
  const toNumber = call.to_number || '';
  const clientId = metadata.client_id || '';
  const callSid = metadata.call_sid || call.call_sid || callId;
  if (!callId || !caller || !toNumber || !clientId || !callSid) return response(400, 'missing call data');

  const client = await getClientByNumber(toNumber);
  if (!client || client.id !== clientId) return response(404, 'no client');

  const now = new Date().toISOString();
  const seenKey = `retell-seen/${callId}`;
  let isNew;
  try { isNew = await putJsonIfNew(seenKey, { at: now }); }
  catch (error) { return response(500, 'dedup unavailable'); }
  if (!isNew) return response(200, 'duplicate');

  if (isDemoCheckCall(caller, toNumber)) {
    const at = new Date().toISOString();
    try {
      await putJson(`demo-line-check-call/${at.slice(0, 10)}`, {
        call_id: callId,
        at,
        greeting_ok: /virtual assistant/i.test(call.transcript || '')
      });
    } catch (error) {
      try { await deleteKey(seenKey); } catch (deleteError) {}
      return response(500, 'demo check save failed');
    }
    return response(200, 'demo check');
  }

  const analysis = call.call_analysis || {};
  const fields = analysis.custom_analysis_data || {};
  const name = String(fields.caller_name || '').trim();
  const job = String(fields.job_description || '').trim();
  const address = String(fields.service_address || '').trim();
  const spokenE164 = normalizeCallbackNumber(fields.callback_number);
  const leadPhone = isTextableNumber(caller) ? caller : (spokenE164 || `hidden-${callId}`);
  const callbackTime = String(fields.callback_time || '').trim();
  const rawUrgency = String(fields.urgency || '').toLowerCase();
  const urgency = ['emergency', 'urgent', 'routine'].includes(rawUrgency) ? rawUrgency : 'routine';
  const summary = String(analysis.call_summary || job || '').trim();
  let convo;
  try {
    convo = await getConvo(client.id, leadPhone) || {
      client_id: client.id,
      customer_phone: leadPhone,
      channel: 'sms',
      status: 'active',
      messages: [],
      created_at: now
    };
  } catch (error) {
    try { await deleteKey(seenKey); } catch (deleteError) {}
    return response(500, 'load failed');
  }
  if (!Array.isArray(convo.messages)) convo.messages = [];
  if (name) convo.name = name;
  if (job) convo.service = job;
  if (address) convo.address = address;
  convo.urgency = urgency;
  convo.summary = summary;
  convo.messages.push({ direction: 'in', body: '[AI call] ' + summary, at: now, call_sid: callSid, voice_only: true });

  const textConsent = fields.text_consent === true;
  if (textConsent) {
    convo.sms_consent = {
      method: 'verbal-ai',
      call_sid: callSid,
      retell_call_id: callId,
      number: toNumber,
      at: now,
      script_version: 'ai-2026-12-16'
    };
  }

  if (fields.is_spam !== true && convo.outcome) {
    convo.outcome_history = Array.isArray(convo.outcome_history) ? convo.outcome_history : [];
    convo.outcome_history.push({ outcome: convo.outcome, outcome_at: convo.outcome_at });
    convo.outcome = null;
    convo.outcome_at = null;
    convo.status = 'active';
  }

  try {
    await saveConvo(client.id, leadPhone, convo);
  } catch (error) {
    try { await deleteKey(seenKey); } catch (deleteError) {}
    return response(500, 'save failed');
  }

  const lead = {
    client_id: client.id,
    customer_phone: leadPhone,
    name: name || null,
    service: job || null,
    urgency,
    address: address || null,
    status: convo.status,
    summary: summary || null,
    created_at: convo.created_at,
    channel: 'voice',
    retell_call_id: callId
  };
  if (fields.is_spam !== true) {
    try {
      await saveLead(client.id, leadPhone, lead);
    } catch (error) { console.error('AI call lead save failed', client.id, leadPhone, error); }
  }

  if (client.self_serve && fields.is_spam !== true) {
    try { await recordTestCall(client); }
    catch (error) { console.error('test call record failed', client.id, error.message); }
  }

  if (fields.is_spam !== true) {
    const callbackLabel = isTextableNumber(caller)
      ? caller
      : (spokenE164 || 'number not given (caller ID hidden)');
    const label = `New lead from AI call: ${name || 'Caller'} — ${job || 'service request'} — ${address || 'not provided'} — ${urgency}. Call back: ${callbackLabel}.`;
    const alertBody = aiCallAlertSms({
      urgency,
      name,
      job,
      address,
      callback: callbackLabel,
      callbackTime,
      board: boardShortUrl(client).replace(/^https:\/\//, '')
    });
    const emailBody = `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}${label}${callbackTime ? ` Best callback time: ${callbackTime}.` : ''} Board: ${boardShortUrl(client)}`;
    if (client.owner_phone) {
      try {
        await sendOwnerAlert(
          Object.assign({}, client, { twilio_number: toNumber }),
          alertBody,
          { kind: 'ai-call', customer_phone: leadPhone }
        );
      } catch (error) { console.error('AI call owner alert failed', error); }
    }
    if ((mailEnabled() && client.owner_email) || client.self_serve) {
      await notifyOwner(client, {
        kind: 'ai-call',
        subject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New lead from AI call — ${name || leadPhone}`,
        text: emailBody
      });
    }
  }

  if (fields.is_spam !== true && client.jobber_connected_at) {
    try {
      const booking = await bookLead(client, Object.assign({}, lead, { callback_time: callbackTime }), convo);
      const savedConvo = await getConvo(client.id, leadPhone);
      if (!savedConvo) throw new Error('Conversation missing after Jobber booking');
      Object.assign(savedConvo, booking, { jobber_booked_at: new Date().toISOString() });
      await saveConvo(client.id, leadPhone, savedConvo);
    } catch (error) {
      console.error('Jobber booking failed', client.id, error);
      if (error && error.jobberPartial) {
        try {
          const savedConvo = await getConvo(client.id, leadPhone);
          if (!savedConvo) throw new Error('Conversation missing after partial Jobber booking');
          const partial = error.jobberPartial;
          const replacesClient = partial.jobber_client_id &&
            partial.jobber_client_id !== savedConvo.jobber_client_id;
          const replacesAccount = partial.jobber_account_id != null &&
            partial.jobber_account_id !== savedConvo.jobber_account_id;
          if (replacesClient || replacesAccount) {
            delete savedConvo.jobber_property_id;
            delete savedConvo.jobber_property_address;
          }
          const partialIds = Object.fromEntries(
            Object.entries(partial).filter(([, value]) => value != null)
          );
          Object.assign(savedConvo, partialIds);
          await saveConvo(client.id, leadPhone, savedConvo);
        } catch (partialSaveError) {
          console.error('Jobber partial booking save failed', client.id, partialSaveError);
        }
      }
      if (process.env.OWNER_EMAIL) {
        try {
          const result = await send({
            to: process.env.OWNER_EMAIL,
            subject: `Jobber booking failed: ${client.business_name}`,
            text: [
              `Business: ${client.business_name}`,
              `Name: ${name || 'Caller'}`,
              `Phone: ${leadPhone}`,
              `Service: ${job || 'Service request'}`,
              `Urgency: ${urgency}`,
              `Callback time: ${callbackTime || 'Not provided'}`,
              `Address: ${address || 'Not provided'}`,
              `Summary: ${summary || 'Not provided'}`,
              `Error: ${error && error.message || error}`,
              'The lead is on their board and the owner was alerted.'
            ].join('\n')
          });
          if (result && result.ok === false) console.error('Jobber booking failure email failed', client.id);
        } catch (emailError) {
          console.error('Jobber booking failure email failed', client.id, emailError);
        }
      }
    }
  }

  if (textConsent && isTextableNumber(caller) && client.sms_disabled !== true) {
    try {
      await fetch(workerUrl(event), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '',
          caller,
          toNumber,
          clientId: client.id,
          callSid
        }).toString()
      });
    } catch (error) { console.error('AI call text worker invoke failed', error); }
  }

  return response(200, 'ok');
};

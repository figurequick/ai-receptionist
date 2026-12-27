const { sendOwnerAlert, aiCallAlertSms } = require('../lib/alerts');
const { getClientByNumber, getConvo, getJson, saveConvo, saveLead, putJson, putJsonIfNew, deleteKey } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { boardShortUrl } = require('../lib/links');
const { verifyWebhookSignature } = require('../lib/retell');
const { workerBaseUrl } = require('../lib/worker-url');
const { isTextableNumber } = require('../lib/twilio');
const { fetchWithTimeout } = require('../lib/http');
const { notifyOwner } = require('../lib/notify');
const { recordTestCall } = require('../lib/provisioning');
const { isDemoCheckCall } = require('../lib/demo-check');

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
  if (!verifyWebhookSignature(body, signature, process.env.RETELL_API_KEY)) {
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
  const demoCheck = isDemoCheckCall(caller, toNumber);
  const personalDemo = metadata.personal_demo === true;

  const now = new Date().toISOString();
  const seenKey = `retell-seen/${callId}`;
  let isNew;
  try { isNew = await putJsonIfNew(seenKey, { at: now }); }
  catch (error) { return response(500, 'dedup unavailable'); }
  if (!isNew) return response(200, 'duplicate');

  if (demoCheck || personalDemo) {
    if (demoCheck) {
      try {
        await putJson(`demo-line-check-call/${now.slice(0, 10)}`, {
          call_id: callId,
          at: now,
          greeting_ok: /virtual assistant/i.test(call.transcript || '')
        });
      } catch (error) {
        try { await deleteKey(seenKey); } catch (deleteError) {}
        return response(500, 'demo check save failed');
      }
    }
    return response(200, demoCheck ? 'demo check' : 'personal demo');
  }

  const analysis = call.call_analysis || {};
  const fields = analysis.custom_analysis_data || {};
  const name = String(fields.caller_name || '').trim();
  const job = String(fields.job_description || '').trim();
  const address = String(fields.service_address || '').trim();
  const spokenE164 = normalizeCallbackNumber(fields.callback_number);
  const leadPhone = spokenE164 || (isTextableNumber(caller) ? caller : `hidden-${callId}`);
  const callbackTime = String(fields.callback_time || '').trim();
  const preferredServiceTime = String(fields.preferred_service_time || '').trim();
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
  if (callbackTime) convo.callback_time = callbackTime;
  if (preferredServiceTime) convo.preferred_service_time = preferredServiceTime;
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
    convo.lead_status = null;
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
    callback_time: callbackTime || null,
    preferred_service_time: preferredServiceTime || null,
    status: convo.status,
    summary: summary || null,
    created_at: convo.created_at,
    channel: 'voice',
    retell_call_id: callId
  };
  let leadSaved = false;
  if (fields.is_spam !== true) {
    try {
      await saveLead(client.id, leadPhone, lead);
      leadSaved = true;
    } catch (error) {
      console.error('AI call lead save failed', client.id, leadPhone, error);
      try { await deleteKey(seenKey); } catch (deleteError) {}
      try { await require('../lib/metrics').incr({ lead_persistence_failures: 1 }); } catch (metricError) {}
      return response(500, 'lead save failed');
    }
  }
  let ownerSmsOk = false;
  let ownerEmailOk = false;
  let ownerSmsSid = '';
  if (fields.is_spam !== true) {
    const callbackLabel = spokenE164 || (isTextableNumber(caller)
      ? caller
      : 'No callback number');
    const labelLines = [
      `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead`,
      `Caller: ${name || 'Not provided'}`,
      `Service: ${job || 'Not provided'}`,
      `Address: ${address || 'Not provided'}`,
      `Urgency: ${urgency}`,
      `Call: ${callbackLabel}`
    ];
    if (preferredServiceTime) labelLines.push(`Preferred service time: ${preferredServiceTime}`);
    if (callbackTime) labelLines.push(`Preferred callback time: ${callbackTime}`);
    labelLines.push(`Board: ${boardShortUrl(client)}`);
    const label = labelLines.join('\n');
    const alertBody = aiCallAlertSms({
      urgency,
      name,
      job,
      address,
      callback: callbackLabel,
      callbackTime,
      preferredServiceTime,
      board: boardShortUrl(client).replace(/^https:\/\//, '')
    });
    const emailBody = label;
    if (client.owner_phone) {
      try {
        const result = await sendOwnerAlert(
          Object.assign({}, client, { twilio_number: toNumber }),
          alertBody,
          { kind: 'ai-call', customer_phone: leadPhone }
        );
        ownerSmsOk = !!(result && result.ok && result.sid);
        ownerSmsSid = ownerSmsOk ? result.sid : '';
      } catch (error) { console.error('AI call owner alert failed', error); }
    }
    if (mailEnabled() && client.owner_email) {
      try {
        if (client.self_serve) {
          const result = await notifyOwner(client, {
            subject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead — ${name || leadPhone}`,
            kind: 'ai-call',
            text: emailBody
          });
          ownerEmailOk = !!(result && result.ok);
        } else {
          await send({
            to: client.owner_email,
            subject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead — ${name || leadPhone}`,
            text: emailBody
          });
        }
      } catch (error) { console.error('AI call email failed', error); }
    }
  }
  if (client.self_serve && fields.is_spam !== true && leadSaved && ownerSmsOk && ownerEmailOk) {
    try {
      await putJson(`test-call-pending/${ownerSmsSid}`, {
        client_id: client.id, call_id: callId, lead_phone: leadPhone, at: now
      });
      const delivery = await getJson(`sms-status/${ownerSmsSid}`, null);
      if (delivery && delivery.status === 'delivered') {
        await recordTestCall(client);
        await deleteKey(`test-call-pending/${ownerSmsSid}`);
      }
    } catch (error) { console.error('test call verification record failed', client.id, error.message); }
  }

  if (textConsent && isTextableNumber(caller) && client.sms_disabled !== true) {
    try {
      const response = await fetchWithTimeout(workerUrl(event), {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '',
          caller,
          toNumber,
          clientId: client.id,
          callSid
        }).toString()
      }, 8000);
      if (!response.ok) throw new Error(`voice text worker returned ${response.status}`);
    } catch (error) { console.error('AI call text worker invoke failed', error); }
  }

  return response(200, 'ok');
};

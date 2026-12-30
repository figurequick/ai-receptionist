const { sendOwnerAlert, aiCallAlertSms, leadAlertEmail, sendTeamLeadAlerts } = require('../lib/alerts');
const { formatPhone } = require('../lib/phone');
const ladder = require('../lib/alert-ladder');
const { getClientByNumber, getConvo, getJson, saveConvo, saveLead, putJson, putJsonIfNew, deleteKey, updateJson } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { boardShortUrl } = require('../lib/links');
const { verifyWebhookSignature } = require('../lib/retell');
const { workerBaseUrl } = require('../lib/worker-url');
const { isTextableNumber } = require('../lib/twilio');
const { fetchWithTimeout } = require('../lib/http');
const { notifyOwner } = require('../lib/notify');
const { recordTestCall } = require('../lib/provisioning');
const jobber = require('../lib/jobber');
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

function safeHttpsUrl(value) {
  const s = String(value || '').trim();
  return /^https:\/\/[^\s"'<>]{8,600}$/i.test(s) ? s : null;
}

function extractTranscript(call) {
  let raw = '';
  if (typeof call.transcript === 'string' && call.transcript.trim()) {
    raw = call.transcript;
  } else if (Array.isArray(call.transcript_object)) {
    raw = call.transcript_object
      .map(turn => {
        const speaker = turn && turn.role === 'agent' ? 'Receptionist' : 'Caller';
        const line = turn && turn.content ? String(turn.content).trim() : '';
        return line ? `${speaker}: ${line}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 4000) || null;
}

function extractDurationSec(call) {
  if (typeof call.duration_ms === 'number' && Number.isFinite(call.duration_ms) && call.duration_ms >= 0) {
    return Math.min(7200, Math.round(call.duration_ms / 1000));
  }
  if (typeof call.start_timestamp === 'number' && typeof call.end_timestamp === 'number' && call.end_timestamp >= call.start_timestamp) {
    const diff = call.end_timestamp - call.start_timestamp;
    const sec = diff > 100000 ? Math.round(diff / 1000) : Math.round(diff);
    return Math.min(7200, Math.max(0, sec));
  }
  return null;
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
  const isSpam = fields.is_spam === true;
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
  const recordingUrl = client.recording_enabled === false ? null : safeHttpsUrl(call.recording_url || call.recording_multi_channel_url);
  const transcript = extractTranscript(call);
  const durationSec = extractDurationSec(call);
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
  convo.is_spam = isSpam;
  const spam = ladder.spamDecision(client, { isSpam, urgency, job, name, durationSec });
  if (spam.suspected && !isSpam) convo.spam_suspected = true;
  const alertPlan = ladder.initialPlan(client, urgency);
  if (spam.saveLead) {
    convo.owner_alerted = true;
    convo.qualified_at = now;
    convo.alert_tier = alertPlan.tier;
    convo.digest_pending = alertPlan.digest || spam.digest;
    convo.nudge_count = 0;
    convo.owner_ack_at = null;
    convo.board_opened_at = null;
    convo.callback_detected_at = null;
    convo.alert_delivered_at = null;
  }
  convo.retell_call_id = callId;
  if (recordingUrl) convo.recording_url = recordingUrl;
  if (transcript) convo.transcript = transcript;
  if (durationSec != null) convo.duration_sec = durationSec;
  convo.messages.push({ direction: 'in', body: '[AI call] ' + summary, at: now, call_sid: callSid, voice_only: true });

  // A clear yes to the full spoken consent question is the consent basis
  // for the text-back, and for later follow-up/review texts about this
  // request (those stay gated on written_consent_at). A caller who already
  // opted out (closed thread) grants nothing here and is never texted.
  const textConsent = fields.text_consent === true && convo.status !== 'closed';
  if (textConsent) {
    convo.sms_consent = {
      method: 'verbal-ai',
      call_sid: callSid,
      retell_call_id: callId,
      number: toNumber,
      at: now,
      script_version: 'ai-2026-12-16'
    };
    if (!convo.written_consent_at) {
      convo.written_consent_at = now;
      convo.written_consent_source = 'voice-call';
      convo.written_consent_call_sid = callSid;
    }
  }
  if (fields.human_requested === true) convo.human_requested = true;
  if (typeof fields.caller_language === 'string' && fields.caller_language.trim()) {
    convo.caller_language = fields.caller_language.trim().slice(0, 16);
  }

  if (spam.saveLead && convo.outcome) {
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
    retell_call_id: callId,
    recording_url: recordingUrl,
    transcript,
    duration_sec: durationSec
  };
  let leadSaved = false;
  if (spam.saveLead) {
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
  try {
    await updateJson(`client-stats/${client.id}`, prev => ({
      calls_answered: ((prev && prev.calls_answered) || 0) + 1,
      emergency_calls: ((prev && prev.emergency_calls) || 0) + (spam.saveLead && urgency === 'emergency' ? 1 : 0),
      spam_blocked: ((prev && prev.spam_blocked) || 0) + (spam.suspected ? 1 : 0),
      updated_at: now
    }));
  } catch (statsError) {
    console.error('AI call client stats update failed', client.id, statsError && statsError.message);
  }
  await require('../lib/analytics').track('call_outcome', { tenant_id: client.id, props: { urgency, is_spam: isSpam, lead_saved: leadSaved, duration_sec: durationSec || 0 } });
  let ownerSmsOk = false;
  let ownerEmailOk = false;
  let ownerSmsSid = '';
  if (spam.email) {
    const callbackLabel = spokenE164 || (isTextableNumber(caller)
      ? caller
      : 'No callback number');
    const rich = leadAlertEmail({
      shop: client.business_name,
      heading: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead${name ? ' - ' + name : ''}`,
      name: name || 'Not provided', job: job || 'Not provided', urgency,
      phone: callbackLabel, address: address || '',
      preferredServiceTime, callbackTime,
      summary: summary || '', transcript: transcript || '',
      recordingUrl: recordingUrl || '', board: boardShortUrl(client)
    });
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
    const emailBody = rich.text;
    if (client.owner_phone && alertPlan.sms && spam.sms) {
      try {
        const result = await sendOwnerAlert(
          Object.assign({}, client, { twilio_number: toNumber }),
          alertBody,
          { kind: 'ai-call', customer_phone: leadPhone, urgency, tier: alertPlan.tier }
        );
        ownerSmsOk = !!(result && result.ok && result.sid);
        ownerSmsSid = ownerSmsOk ? result.sid : '';
      } catch (error) { console.error('AI call owner alert failed', error); }
    }
    if (mailEnabled() && client.owner_email) {
      try {
        if (client.self_serve) {
          const result = await notifyOwner(client, {
            subject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead — ${name || formatPhone(leadPhone)}`,
            kind: 'ai-call',
            text: emailBody,
            html: rich.html
          });
          ownerEmailOk = !!(result && result.ok);
        } else {
          await send({
            to: client.owner_email,
            subject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead — ${name || formatPhone(leadPhone)}`,
            text: emailBody,
            html: rich.html
          });
        }
      } catch (error) { console.error('AI call email failed', error); }
    }
  }
  if (spam.email) {
    try {
      await sendTeamLeadAlerts(Object.assign({}, client, { twilio_number: toNumber }), {
        smsBody: aiCallAlertSms({ urgency, name, job, address, callback: spokenE164 || (isTextableNumber(caller) ? caller : 'No callback number'), callbackTime, preferredServiceTime, board: boardShortUrl(client).replace(/^https:\/\//, '') }),
        sms: alertPlan.sms && spam.sms, email: true,
        emailSubject: `${urgency === 'emergency' ? 'EMERGENCY: ' : ''}New AI-call lead — ${name || formatPhone(leadPhone)}`,
        emailText: leadAlertEmail({ shop: client.business_name, heading: 'New AI-call lead', name: name || 'Not provided', job: job || 'Not provided', urgency, phone: spokenE164 || caller, address, summary, board: boardShortUrl(client) }).text
      });
    } catch (e) { console.error('team lead alert failed', e); }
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

  // Qualified lead -> shop's other software (Jobber / lead webhook), only
  // after the lead is saved above and the owner alerted. Spam never goes.
  if (spam.saveLead && leadSaved && (client.jobber_connected_at || client.lead_webhook_url)) {
    try {
      await jobber.pushQualifiedLead(client, lead, convo);
      await saveConvo(client.id, leadPhone, convo);
    } catch (error) { console.error('lead push failed', client.id, error && error.message); }
  }

  if (textConsent && isTextableNumber(caller) && client.sms_disabled !== true && convo.status !== 'closed') {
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

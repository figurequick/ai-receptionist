// Gap-closing QA — covers what run.js can't: nudge timing chain, warm text,
// payment trigger, STOP compliance, plan pipeline, reporting machinery.
// Uses module interception so no real texts/emails fire; blob writes use qa-* keys.
// Usage: NETLIFY_SITE_ID/NETLIFY_API_TOKEN/TWILIO_AUTH_TOKEN in env → node tools/full-qa/gap-tests.js

const results = [];
let failures = 0;
function check(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass });
  if (!pass) failures++;
  console.log(`${pass ? '  ✓' : '  ✗ FAIL'} [${id}] ${name}${detail ? ' — ' + detail : ''}`);
}

const BASE = 'https://tradetoolsmith.com';
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || 'qa-local';
process.env.LEAD_FROM = process.env.LEAD_FROM || 'qa@example.com';

function signTwilio(url, params, token) {
  const crypto = require('crypto');
  let s = url;
  for (const k of Object.keys(params).sort()) s += k + params[k];
  return crypto.createHmac('sha1', token).update(s).digest('base64');
}
async function sendFakeInbound(bodyText, from, token) {
  const url = BASE + '/.netlify/functions/twilio-sms';
  const params = {
    From: from, To: '+18556795203', Body: bodyText,
    MessageSid: 'SMgap' + require('crypto').createHash('md5').update(bodyText + from + Date.now()).digest('hex').slice(0, 24),
    NumMedia: '0'
  };
  const sig = signTwilio(url, params, token);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': sig, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  return r.status;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  console.log('GAP-CLOSING QA — reliability coverage for launch\n');

  // ── interception harness: capture sms/mail instead of sending ──────────
  const sent = { sms: [], mail: [] };
  const twilioLib = require('../../netlify/lib/twilio.js');
  const mailLib = require('../../netlify/lib/mail.js');
  const realSendSms = twilioLib.sendSms;
  twilioLib.sendSms = async (to, frm, body) => { sent.sms.push({ to, frm, body }); return { sid: 'QA' + Date.now() }; };
  if (mailLib.send) {
    mailLib.send = async (opts) => { sent.mail.push(opts); return { ok: true }; };
  }
  const store = require('../../netlify/lib/store.js');

  // ── closed-thread voice regressions ───────────────────────────────────
  console.log('Closed-thread voice regressions');
  {
    const caller = '+15005550199';
    const toNumber = '+18556795203';
    const demoClient = await store.getClientByNumber(toNumber);
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realValidSignature = twilioLib.validSignature;
    const realQaSendSms = twilioLib.sendSms;
    let thinkCalls = 0;
    brain.think = async () => { thinkCalls++; return { reply: 'QA repeat caller opener' }; };
    twilioLib.validSignature = () => true;

    const resetConvo = async (convo) => {
      const encoded = encodeURIComponent(caller);
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      await store.saveConvo(clientId, caller, convo);
    };
    const clearVoiceConvo = async () => {
      const encoded = encodeURIComponent(caller);
      await store.deleteKey(`convos/${clientId}/${encoded}`);
      await store.deleteKey(`convo/${clientId}/${encoded}`);
      const convoIndex = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete convoIndex[caller];
      await store.putJson(`convos-index/${clientId}`, convoIndex);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
    };
    const oldOutbound = new Date(Date.now() - 10 * 60e3).toISOString();
    const makeConvo = (status) => ({
      client_id: clientId, customer_phone: caller, channel: 'sms', status,
      messages: [
        { direction: 'in', body: 'QA voice test', at: new Date(Date.now() - 11 * 60e3).toISOString() },
        { direction: 'out', body: 'Previous reply', at: oldOutbound }
      ],
      created_at: new Date(Date.now() - 12 * 60e3).toISOString()
    });

    try {
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const background = require('../../netlify/functions/voice-texter-background.js');
      await resetConvo(makeConvo('closed'));
      sent.sms.length = 0; sent.mail.length = 0;
      const closedBefore = await store.getConvo(clientId, caller);
      const closedResult = await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaClosedThread'
        }).toString()
      });
      const closedAfter = await store.getConvo(clientId, caller);
      const callerSms = sent.sms.filter(m => m.frm === caller);
      const ownerEmails = sent.mail.filter(m => m.to === demoClient?.owner_email);
      check('G-closed-1', 'closed missed-call thread stays silent and notifies owner once',
        !!demoClient && closedResult.statusCode === 200 &&
        closedResult.body === 'closed thread — owner notified, no text' &&
        callerSms.length === 0 && ownerEmails.length === 1 &&
        ownerEmails[0].subject === `Missed call from opted-out/closed contact — ${caller}` &&
        /system did NOT text them/i.test(ownerEmails[0].text) &&
        closedAfter.messages.length === closedBefore.messages.length &&
        !closedAfter.opener_pending_at && !closedAfter.opener_call_sid,
        `status=${closedResult.statusCode}, caller SMS=${callerSms.length}, owner email=${ownerEmails.length}`);

      await resetConvo(makeConvo('active'));
      sent.sms.length = 0; sent.mail.length = 0;
      await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaActiveRepeat'
        }).toString()
      });
      const repeatCallerSms = sent.sms.filter(m => m.frm === caller);
      check('G-closed-2', 'active repeat caller still gets an opener after five quiet minutes',
        repeatCallerSms.length === 1 && repeatCallerSms[0].body === 'QA repeat caller opener',
        `caller SMS=${repeatCallerSms.length}`);

      const voiceAction = require('../../netlify/functions/twilio-voice-action.js');
      const speech = 'Please call about a roof leak.';
      await resetConvo(makeConvo('closed'));
      sent.sms.length = 0; sent.mail.length = 0;
      const thinkCallsBefore = thinkCalls;
      const actionResult = await voiceAction.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, SpeechResult: speech }).toString()
      });
      const recorded = await store.getConvo(clientId, caller);
      const voiceCallerSms = sent.sms.filter(m => m.frm === caller);
      const voiceOwnerEmails = sent.mail.filter(m => m.to === demoClient?.owner_email);
      check('G-closed-3', 'closed voice message is recorded without caller text or AI response',
        !!demoClient && actionResult.statusCode === 200 &&
        actionResult.body.includes("Got it — we've passed your message to the team.") &&
        voiceCallerSms.length === 0 &&
        recorded.messages.some(m => m.direction === 'in' && m.body === speech + ' [left by voice]') &&
        voiceOwnerEmails.length === 1 &&
        voiceOwnerEmails[0].subject === `Voice message from opted-out/closed contact — ${caller}` &&
        /system did NOT text them/i.test(voiceOwnerEmails[0].text) &&
        /Message: Please call about a roof leak\./.test(voiceOwnerEmails[0].text) &&
        thinkCalls === thinkCallsBefore,
        `caller SMS=${voiceCallerSms.length}, recorded=${recorded.messages.some(m => m.body === speech + ' [left by voice]')}`);

      const emptyConvo = {
        client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
        messages: [], created_at: new Date().toISOString()
      };
      await resetConvo(emptyConvo);
      twilioLib.sendSms = async (from, recipient, body) => {
        sent.sms.push({ to: from, frm: recipient, body });
        return recipient === caller ? { ok: false } : { ok: true };
      };
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const failedBackground = require('../../netlify/functions/voice-texter-background.js');
      sent.sms.length = 0; sent.mail.length = 0;
      await failedBackground.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaFailedFirst'
        }).toString()
      });
      const afterFailure = await store.getConvo(clientId, caller);
      const lastFailedOutbound = [...afterFailure.messages].reverse().find(m => m.direction === 'out');
      const failedOwnerAlert = sent.sms.find(m => m.frm === demoClient?.owner_phone && /FAILED/.test(m.body));
      check('G-failed-1', 'failed opener is marked failed and owner receives failure alert',
        !!lastFailedOutbound && lastFailedOutbound.failed === true && !!failedOwnerAlert,
        `failed=${!!(lastFailedOutbound && lastFailedOutbound.failed)}, owner alert=${!!failedOwnerAlert}`);

      twilioLib.sendSms = async (from, recipient, body) => {
        sent.sms.push({ to: from, frm: recipient, body });
        return { ok: true };
      };
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const retryBackground = require('../../netlify/functions/voice-texter-background.js');
      sent.sms.length = 0; sent.mail.length = 0;
      await retryBackground.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaFailedRetry'
        }).toString()
      });
      const retrySms = sent.sms.filter(m => m.frm === caller);
      check('G-failed-2', 'repeat call retries after a failed opener within one minute',
        retrySms.length === 1 && retrySms[0].body === 'QA repeat caller opener',
        `caller SMS=${retrySms.length}`);

      const voiceWorkerUrl = 'https://tradetoolsmith.com/.netlify/functions/voice-texter-background';
      const originalFetch = global.fetch;
      const workerFetches = [];
      twilioLib.validSignature = () => true;
      global.fetch = async (url, options) => {
        const requestedUrl = String(url);
        if (requestedUrl === voiceWorkerUrl) {
          workerFetches.push({ url: requestedUrl, options });
          return { ok: true, status: 200 };
        }
        return originalFetch(url, options);
      };
      try {
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice.js')];
        const voice = require('../../netlify/functions/twilio-voice.js');
        const recentFailed = {
          client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
          messages: [{ direction: 'out', body: 'Failed opener', at: new Date(Date.now() - 30e3).toISOString(), auto: true, failed: true }],
          created_at: new Date(Date.now() - 60e3).toISOString()
        };
        await resetConvo(recentFailed);
        const failedCallSid = 'CAqaFailed' + Date.now();
        await voice.handler({
          headers: {},
          body: new URLSearchParams({ CallSid: failedCallSid, To: toNumber, From: caller }).toString()
        });
        check('G-failed-3', 'voice gate invokes worker when only recent outbound failed',
          workerFetches.length === 1 && workerFetches[0].url === voiceWorkerUrl,
          `worker fetches=${workerFetches.length}`);

        const recentSuccessful = {
          client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
          messages: [{ direction: 'out', body: 'Successful opener', at: new Date(Date.now() - 30e3).toISOString(), auto: true }],
          created_at: new Date(Date.now() - 60e3).toISOString()
        };
        await resetConvo(recentSuccessful);
        workerFetches.length = 0;
        await voice.handler({
          headers: {},
          body: new URLSearchParams({ CallSid: 'CAqaRecentSuccess' + Date.now(), To: toNumber, From: caller }).toString()
        });
        check('G-failed-4', 'voice gate still suppresses opener after recent successful outbound',
          workerFetches.length === 0,
          `worker fetches=${workerFetches.length}`);
      } finally {
        global.fetch = originalFetch;
        twilioLib.validSignature = realValidSignature;
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice.js')];
      }
      await clearVoiceConvo();
    } finally {
      brain.think = realThink;
      twilioLib.validSignature = realValidSignature;
      twilioLib.sendSms = realQaSendSms;
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      delete require.cache[require.resolve('../../netlify/functions/twilio-voice-action.js')];
    }
  }

  // ── STOP opt-out behavior through the local SMS handler ────────────────
  console.log('STOP opt-out behavior (local webhook handler)');
  {
    const caller = '+15005550198';
    const toNumber = '+18556795203';
    const demoClient = await store.getClientByNumber(toNumber);
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const encoded = encodeURIComponent(caller);
    const suffix = Date.now();
    const stopSid = `SMqaStop${suffix}`;
    const followupSid = `SMqaStopFollowup${suffix}`;
    const seenKeys = [`sms-seen/${stopSid}`, `sms-seen/${followupSid}`];
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realValidSignature = twilioLib.validSignature;
    const realQaSendSms = twilioLib.sendSms;
    let thinkCalls = 0;

    const clearStopConvo = async () => {
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      const convoIndex = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete convoIndex[caller];
      await store.putJson(`convos-index/${clientId}`, convoIndex);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
      for (const key of seenKeys) await store.deleteKey(key);
    };
    const seedActiveConvo = async () => {
      await clearStopConvo();
      await store.saveConvo(clientId, caller, {
        client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
        messages: [
          { direction: 'in', body: 'QA prior question', at: new Date(Date.now() - 2 * 60e3).toISOString() },
          { direction: 'out', body: 'QA prior reply', at: new Date(Date.now() - 60e3).toISOString() }
        ],
        created_at: new Date(Date.now() - 3 * 60e3).toISOString()
      });
    };

    brain.think = async () => { thinkCalls++; return { reply: 'QA should not reply after STOP' }; };
    twilioLib.validSignature = () => true;
    twilioLib.sendSms = async (from, recipient, body) => {
      sent.sms.push({ to: from, frm: recipient, body });
      return { ok: true };
    };
    delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
    delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
    try {
      await seedActiveConvo();
      const smsHandler = require('../../netlify/functions/twilio-sms.js');
      sent.sms.length = 0;
      const stopResult = await smsHandler.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, Body: 'STOP', MessageSid: stopSid }).toString()
      });
      const afterStop = await store.getConvo(clientId, caller);
      check('G-stop-1', 'STOP closes the conversation without AI or caller SMS',
        !!demoClient && afterStop?.status === 'closed' && thinkCalls === 0 &&
        sent.sms.every(m => m.frm !== caller) && !/<Message\b/i.test(stopResult.body),
        `status=${afterStop?.status}, think calls=${thinkCalls}, caller SMS=${sent.sms.filter(m => m.frm === caller).length}`);

      sent.sms.length = 0;
      const followupResult = await smsHandler.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, Body: 'Are you still there?', MessageSid: followupSid }).toString()
      });
      const afterFollowup = await store.getConvo(clientId, caller);
      check('G-stop-2', 'closed-thread follow-up is recorded silently without AI',
        afterFollowup?.status === 'closed' &&
        afterFollowup.messages.some(m => m.direction === 'in' && m.body === 'Are you still there?') &&
        thinkCalls === 0 && sent.sms.every(m => m.frm !== caller) &&
        !/<Message\b/i.test(followupResult.body),
        `status=${afterFollowup?.status}, think calls=${thinkCalls}, SMS recipients=${sent.sms.map(m => m.frm).join(',') || 'none'}`);

      sent.sms.length = 0;
      const background = require('../../netlify/functions/voice-texter-background.js');
      await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaStopClosed' + suffix
        }).toString()
      });
      const afterVoice = await store.getConvo(clientId, caller);
      check('G-stop-3', 'closed-thread voice opener stays silent after STOP',
        afterVoice?.status === 'closed' && sent.sms.every(m => m.frm !== caller),
        `status=${afterVoice?.status}, caller SMS=${sent.sms.filter(m => m.frm === caller).length}`);
    } finally {
      brain.think = realThink;
      twilioLib.validSignature = realValidSignature;
      twilioLib.sendSms = realQaSendSms;
      delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      await clearStopConvo();
    }
  }

  // ── GAP 1+5: nudge timing chain + warm text ────────────────────────────
  console.log('Gap 1/5 — nudge escalation chain + customer warm text');
  {
    // construct a qualified, unacknowledged lead aged 20 minutes on a qa client
    const qaClient = {
      id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
      owner_email: 'qa@example.com', twilio_number: '+18556795203', board_token: 'qa-token', trade: 'plumbing'
    };
    await store.putJson('clients/qa-gaptest', qaClient);
    // ensure listClients includes it — check how clients are listed
    const ids = (await store.getJson('clients/ids', [])) || [];
    if (!ids.includes('qa-gaptest')) { ids.push('qa-gaptest'); await store.putJson('clients/ids', ids); }

    const phone = '+15551110001';
    const convo = {
      client_id: 'qa-gaptest', customer_phone: phone, channel: 'sms', status: 'active',
      messages: [{ direction: 'in', body: 'my pipe burst', at: new Date(Date.now() - 20 * 60e3).toISOString() }],
      created_at: new Date(Date.now() - 25 * 60e3).toISOString(),
      owner_alerted: true, qualified: true, qualified_at: new Date(Date.now() - 20 * 60e3).toISOString(),
      name: 'Test Customer', service: 'burst pipe', urgency: 'emergency', updated_at: new Date(Date.now() - 20 * 60e3).toISOString()
    };
    try { await store.deleteKey('convos/qa-gaptest/' + encodeURIComponent(phone)); } catch (e) {}
    try { await store.deleteKey('convo/qa-gaptest/' + encodeURIComponent(phone)); } catch (e) {}
    try { await store.deleteKey('convos/qa-gaptest/' + phone); } catch (e) {}
    try { await store.deleteKey('convo/qa-gaptest/' + phone); } catch (e) {}
    await store.saveConvo('qa-gaptest', phone, convo);

    sent.sms.length = 0; sent.mail.length = 0;
    // fresh-require owner-nudge AFTER interception is in place
    delete require.cache[require.resolve('../../netlify/functions/owner-nudge.js')];
    const nudge = require('../../netlify/functions/owner-nudge.js');
    await (nudge.handler ? nudge.handler({}) : Promise.resolve());

    const ownerNudge = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.1', 'nudge fires at 15+ min unacknowledged', !!ownerNudge, ownerNudge ? '' : 'no nudge captured');
    check('G1.2', 'nudge contains customer identity and minutes', ownerNudge && /Test Customer/.test(ownerNudge.body) && /2\d min/.test(ownerNudge.body), ownerNudge ? ownerNudge.body.slice(0, 80) : 'none');
    const warm = sent.sms.find(m => /next in line|finishing up on a job/i.test(m.body));
    check('G5.1', 'customer warm text sent (once)', !!warm, warm ? '' : 'no warm text captured');
    check('G5.2', 'warm text branded with business name', warm && /QA Gap Test Plumbing/.test(warm.body), warm ? '' : 'missing');

    // second run: warm text must NOT repeat, nudge count should increment then cap
    sent.sms.length = 0;
    await (nudge.handler ? nudge.handler({}) : Promise.resolve());
    const warm2 = sent.sms.find(m => /next in line|finishing up on a job/i.test(m.body));
    check('G5.3', 'warm text never repeats', !warm2, warm2 ? 'DUPLICATE WARM TEXT' : 'correctly absent');

    // simulate nudge cap: set nudge_count to 2, run again → no nudge
    const convo2 = await store.getConvo('qa-gaptest', phone);
    convo2.nudge_count = 2; convo2.last_nudge_at = new Date().toISOString();
    await store.saveConvo('qa-gaptest', phone, convo2);
    sent.sms.length = 0;
    // age the last_nudge so throttle doesn't mask the cap test
    convo2.last_nudge_at = new Date(Date.now() - 20 * 60e3).toISOString();
    await store.saveConvo('qa-gaptest', phone, convo2);
    delete require.cache[require.resolve('../../netlify/functions/owner-nudge.js')];
    const nudge2 = require('../../netlify/functions/owner-nudge.js');
    await (nudge2.handler ? nudge2.handler({}) : Promise.resolve());
    const nudge3 = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.3', 'nudges cap at 2 then permanent silence', !nudge3, nudge3 ? 'CAP VIOLATED' : 'correctly silent');

    // outcome marked → no nudges (board-is-ack behavior)
    convo2.outcome = 'booked';
    await store.saveConvo('qa-gaptest', phone, convo2);
    sent.sms.length = 0;
    await (nudge2.handler ? nudge2.handler({}) : Promise.resolve());
    const nudge4 = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.4', 'marked outcome suppresses all nudges', !nudge4, nudge4 ? 'nudge fired despite outcome' : 'correctly silent');
  }

  // ── GAP 2: payment trigger — first booked job ──────────────────────────
  console.log('Gap 2 — payment trigger (founding first booked job)');
  {
    const lo = require('../../netlify/functions/lead-outcome.js');
    const client = {
      id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
      twilio_number: '+18556795203', terms: 'founding', board_token: 'qa-token'
    };
    const originalPaymentLink = process.env.FOUNDING_PAYMENT_LINK;
    process.env.FOUNDING_PAYMENT_LINK = 'https://qa.example/payment';
    sent.sms.length = 0; sent.mail.length = 0;
    const convo = { customer_phone: '+15551110001', outcome: 'booked', name: 'Test Customer' };
    await lo.triggerPaymentCheck(client, convo);
    const congrats = sent.sms.find(m => /first booked job/i.test(m.body) || /congrats/i.test(m.body));
    check('G2.1', 'payment trigger fires on first booked', !!congrats || sent.mail.length > 0, `sms=${sent.sms.length} mail=${sent.mail.length}`);
    const splitCopy = sent.sms.find(m => /\$333/.test(m.body) && /3 monthly/.test(m.body)) || sent.mail.find(m => m.text && /\$333/.test(m.text));
    check('G2.2', 'payment split stated as $333 x 3 months', !!splitCopy, congrats ? congrats.body.slice(0, 120) : 'no message captured');
    const alertMail = sent.mail.find(m => /PAYMENT TRIGGER/i.test(m.subject || ''));
    check('G2.3', 'founder notification email fired', !!alertMail, alertMail ? '' : 'no mail captured');

    // idempotency: payment_triggered_at set → second trigger does nothing
    sent.sms.length = 0; sent.mail.length = 0;
    const client2 = Object.assign({}, client, { payment_triggered_at: new Date().toISOString() });
    await lo.triggerPaymentCheck(client2, convo);
    check('G2.4', 'payment trigger fires only once ever', sent.sms.length === 0 && sent.mail.length === 0, `sms=${sent.sms.length} mail=${sent.mail.length}`);

    // missing-link regression: no "undefined" may ever reach the customer, congrats still sends
    const savedLink = process.env.FOUNDING_PAYMENT_LINK;
    delete process.env.FOUNDING_PAYMENT_LINK;
    sent.sms.length = 0; sent.mail.length = 0;
    await lo.triggerPaymentCheck(Object.assign({}, client, { id: 'qa-gaptest-nolink', payment_triggered_at: undefined }), convo);
    const allBodies = sent.sms.map(m => m.body).join(' ') + ' ' + sent.mail.map(m => (m.text || '') + (m.subject || '')).join(' ');
    check('G2.5', 'no literal "undefined" in any payment-trigger message without link configured', !/undefined/.test(allBodies), allBodies.slice(0, 100));
    const fallbackCopy = sent.sms.find(m => /personally follow up/i.test(m.body));
    check('G2.6', 'without link: customer gets congrats + personal-followup message', !!fallbackCopy, fallbackCopy ? '' : 'no fallback copy captured');
    if (originalPaymentLink === undefined) delete process.env.FOUNDING_PAYMENT_LINK;
    else process.env.FOUNDING_PAYMENT_LINK = originalPaymentLink;
  }

  // ── GAP 4: STOP compliance through the live webhook ────────────────────
  console.log('Gap 4 — STOP compliance (live production webhook)');
  {
    const token = process.env.TWILIO_AUTH_TOKEN;
    if (process.env.G2_ALLOW_LIVE !== '1') {
      console.log('  Skipped live STOP webhook checks; G2_ALLOW_LIVE=1 is required');
    } else if (!token) {
      check('G4.1', 'STOP compliance', false, 'no TWILIO_AUTH_TOKEN — skipped');
    } else {
      const phone = '+13185559966';
      await sendFakeInbound('my sink is leaking', phone, token);
      await sleep(8000);
      await sendFakeInbound('STOP', phone, token);
      await sleep(4000);
      await sendFakeInbound('hello? anyone there?', phone, token);
      await sleep(7000);
      const convo = await store.getConvo('demo-ridgeline', phone);
      const stopIdx = convo ? convo.messages.findIndex(m => /stop/i.test(m.body)) : -1;
      const outsAfterStop = convo && stopIdx >= 0 ? convo.messages.filter((m, i) => m.direction === 'out' && i > stopIdx) : [];
      check('G4.1', 'convo closed after STOP', convo && convo.status === 'closed', convo ? `status=${convo.status}` : 'no convo');
      check('G4.2', 'zero outbound messages after STOP', outsAfterStop.length === 0, `${outsAfterStop.length} sent after stop`);
    }
  }

  // ── GAP 3: plan pipeline ───────────────────────────────────────────────
  console.log('Gap 3 — plan pipeline');
  {
    // verify the drafting + rendering machinery loads and produces content for sample input
    try {
      const plangen = require('../../netlify/lib/plangen.js');
      check('G3.1', 'plangen module loads with required exports', typeof plangen.draftPlanContent === 'function' && typeof plangen.renderPlanHtml === 'function');
      const scen = { title: 'AC dies', customer: 'ac died', reply: 'on it', outcome: 'booked' };
      const html = plangen.renderPlanHtml(
        { business: 'QA Test Plumbing', name: 'QA Test Plumbing', trade: 'plumbing' },
        { opening: 'Test opening', leak_math: 'math', how_it_works: 'how',
          sample_scenario_1: scen, sample_scenario_2: scen, sample_scenario_3: scen,
          owner_experience: 'exp', recovery_math: 'rec', close: 'close' });
      check('G3.2', 'plan HTML renders with content sections', html && html.includes('QA Test Plumbing') && html.includes('Test opening') && html.length > 3000, html ? `${html.length} chars` : 'empty');
      check('G3.3', 'plan HTML escapes injected markup', !plangen.renderPlanHtml({ business: '<script>alert(1)</script>', name: 'x' }, { opening: '<img src=x onerror=alert(1)>', leak_math: '', how_it_works: '', owner_experience: '', recovery_math: '', close: '' }).includes('<script>alert'));
    } catch (e) {
      check('G3.1', 'plangen module loads', false, e.message);
    }
    // live: the previously generated real test plan renders
    // read the real stored plan to get its id + token, then verify live view
    let planChecked = false;
    try {
      const storeMod = require('../../netlify/lib/store.js');
      const { getStore } = require('@netlify/blobs');
      const bs = getStore({ name: 'lead-response', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN });
      const listed = await bs.list({ prefix: 'plans/' });
      const key = (listed.blobs || []).map(b => b.key).find(k => k.split('/').length === 2);
      if (key) {
        const id = key.split('/')[1];
        const plan = await storeMod.getJson(key, null);
        if (plan && plan.token) {
          const pv = await fetch(`${BASE}/.netlify/functions/plan-view?id=${encodeURIComponent(id)}&token=${encodeURIComponent(plan.token)}`);
          const body = await pv.text();
          check('G3.4', 'real generated plan viewable in production', pv.status === 200 && body.length > 1000, `${pv.status}`);
          planChecked = true;
        }
      }
    } catch (e) {}
    if (!planChecked) check('G3.4', 'real generated plan viewable in production', false, 'no plan found in store');
  }

  // ── GAP 6: reporting machinery ─────────────────────────────────────────
  console.log('Gap 6 — weekly report + backup');
  {
    try {
      // recreate the qa client with a conversation so the report exercises the real math path
      const qaClient = {
        id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
        owner_email: 'qa@example.com', twilio_number: '+18556795203', board_token: 'qa-token', trade: 'plumbing'
      };
      await store.putJson('clients/qa-gaptest', qaClient);
      const ids = (await store.getJson('clients/ids', [])) || [];
      if (!ids.includes('qa-gaptest')) { ids.push('qa-gaptest'); await store.putJson('clients/ids', ids); }
      delete require.cache[require.resolve('../../netlify/functions/weekly-report.js')];
      const wr = require('../../netlify/functions/weekly-report.js');
      sent.mail.length = 0;
      const res = await (wr.handler ? wr.handler({}) : Promise.resolve());
      check('G6.1', 'weekly report executes without error', true, '');
      const report = sent.mail.find(m => /qa@example\.com/.test(m.to || '') || /QA Gap Test/.test(m.subject || m.text || ''));
      check('G6.1b', 'weekly report actually composed for active client', !!report || sent.mail.length > 0, `mail=${sent.mail.length}`);
    } catch (e) {
      check('G6.1', 'weekly report executes without error', false, e.message.slice(0, 100));
    }
    try {
      delete require.cache[require.resolve('../../netlify/functions/data-backup.js')];
      const bu = require('../../netlify/functions/data-backup.js');
      const res = await (bu.handler ? bu.handler({}) : Promise.resolve());
      const ok = res && (res.statusCode === 200 || (res.status && res.status === 200));
      check('G6.2', 'data backup executes successfully', ok !== false, '');
    } catch (e) {
      check('G6.2', 'data backup executes successfully', false, e.message.slice(0, 100));
    }
  }

  // cleanup qa keys
  try {
    const ids = (await store.getJson('clients/ids', [])) || [];
    const filtered = ids.filter(i => i !== 'qa-gaptest');
    await store.putJson('clients/ids', filtered);
  } catch (e) {}

  const passed = results.filter(r => r.pass).length;
  console.log(`\n${passed}/${results.length} gap checks passing`);
  if (failures) {
    console.log('FAILURES:');
    for (const r of results.filter(r => !r.pass)) console.log(`  [${r.id}] ${r.name}`);
    process.exit(1);
  }
  console.log('ALL GAP TESTS GREEN');
})().catch(e => { console.error('harness error', e); process.exit(1); });

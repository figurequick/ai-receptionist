// Owner-alert delivery tracking. Every owner-directed alert SMS is recorded by its
// Twilio sid the moment it's accepted; sms-status.js clears the record when the carrier
// confirms delivery, and alert-escalation.js (5-min cron) escalates anything still
// pending after 5 minutes — because a silently filtered alert on a hot lead is a
// customer who concludes the product failed.
const { sendSms, toGsm } = require('./twilio');
const { putJson, putJsonIfNew } = require('./store');
const { send, enabled: mailEnabled } = require('./mail');
const { boardShortUrl } = require('./links');
const { formatPhone, formatPhonesInText } = require('./phone');

async function sendFounderText(body) {
  const to = process.env.OWNER_SMS_NUMBER;
  const from = process.env.OWNER_ALERT_FROM_NUMBER || process.env.TT_DEMO_NUMBER;
  if (!from || !to) return { skipped: true };
  return sendSms(from, to, toGsm(body), { ownerAlert: true });
}

async function sendOwnerAlert(client, body, meta) {
  const from = process.env.OWNER_ALERT_FROM_NUMBER || client.twilio_number;
  const res = await sendSms(from, client.owner_phone, toGsm(body), { ownerAlert: true });
  if (res && res.sid) {
    try {
      await putJson('alert-pending/' + res.sid, {
        client_id: client.id,
        owner_phone: client.owner_phone,
        twilio_number: from,
        business_name: client.business_name || '',
        kind: (meta && meta.kind) || 'owner-alert',
        customer_phone: (meta && meta.customer_phone) || null,
        urgency: (meta && meta.urgency) || null,
        tier: (meta && meta.tier) || null,
        at: new Date().toISOString()
      });
    } catch (e) { console.error('alert-pending record failed', e); }
  } else {
    try {
    const crypto = require('crypto');
    const key = 'alert-pending/unsent-' + crypto.randomBytes(8).toString('hex');
    await putJson(key, {
      client_id: client.id,
      owner_phone: client.owner_phone,
      twilio_number: from,
      business_name: client.business_name || '',
      kind: (meta && meta.kind) || 'owner-alert',
      customer_phone: (meta && meta.customer_phone) || null,
      urgency: (meta && meta.urgency) || null,
      tier: (meta && meta.tier) || null,
      at: new Date().toISOString(),
      send_failed: true
    });
    } catch (e) { console.error('failed alert record failed', e); }
  }
  return res;
}

function truncateField(value, maxLength) {
  const text = String(value || '');
  return text.length > maxLength ? text.slice(0, maxLength - 3) + '...' : text;
}

// Pretty, readable, one GSM segment (160 chars): urgency + name, job, callback,
// board link, one per line. No emoji (unicode would break the segment).
// Optional fields (address, preferred times) added only if they fit.
// Detail lives on the board + email alert, so the text stays 1 segment = half cost.
function aiCallAlertSms({ urgency, name, job, address, callback, callbackTime, preferredServiceTime, board }) {
  const heading = urgency === 'emergency' ? 'EMERGENCY handled' : urgency === 'urgent' ? 'Handled URGENT' : 'Handled';
  const boardText = board ? `Board: ${truncateField(board, 40)}` : '';
  const callText = callback ? `Call ${formatPhone(callback)}` : '';
  let nameText = truncateField(name && name === callback ? formatPhone(name) : (name || 'Caller'), 24);
  let jobText = job ? truncateField(job, 48) : '';
  const build = (extras) => toGsm([
    `${heading}: ${nameText}`,
    jobText,
    callText,
    ...extras,
    boardText
  ].filter(Boolean).join('\n'));
  let text = build([]);
  // Shrink job, then name, until the core fits one segment.
  while (text.length > 160 && jobText.length > 12) { jobText = truncateField(jobText, jobText.length - 8); text = build([]); }
  while (text.length > 160 && nameText.length > 8) { nameText = truncateField(nameText, nameText.length - 6); text = build([]); }
  const extras = [];
  const optional = [
    address && truncateField(address, 32),
    preferredServiceTime && `Svc ${truncateField(preferredServiceTime, 20)}`,
    callbackTime && `Cb ${truncateField(callbackTime, 20)}`
  ].filter(Boolean);
  for (const field of optional) {
    if (build([...extras, field]).length <= 160) extras.push(field);
  }
  return build(extras);
}

// Compact owner alert for SMS-qualified/handoff leads: 1 segment where possible.
function smsLeadAlertSms({ urgency, name, job, address, callback, board }) {
  return aiCallAlertSms({ urgency, name, job, address, callback, board });
}


// ---- Unified pretty SMS builders -------------------------------------------
// One format everywhere: heading / who / detail / action / link, one per line,
// GSM-clean, fitted to one 160-char segment by trimming detail before action.
function fitSms(lines, max = 160) {
  let parts = lines.filter(Boolean).map(l => toGsm(l));
  let text = parts.join('\n');
  // Trim the longest non-link line until it fits; links and STOP/HELP disclosures stay intact.
  while (text.length > max) {
    let idx = -1, longest = 12;
    parts.forEach((l, i) => { if (!/https?:|tradetoolsmith\.com|g\.page|STOP|HELP for help|rates may apply/.test(l) && l.length > longest) { longest = l.length; idx = i; } });
    if (idx < 0) break;
    parts[idx] = truncateField(parts[idx], Math.max(12, parts[idx].length - 8));
    text = parts.join('\n');
  }
  return text;
}

function missedCallAlertSms({ caller, shop, textBack = true, message = '', board = '' }) {
  return fitSms([
    `Handled - missed call: ${formatPhone(caller)}`,
    shop ? `For ${truncateField(shop, 32)}` : '',
    message ? `"${truncateField(message, 64)}"` : '',
    textBack ? 'We texted them back. Next: please call them.' : 'Automatic text-back is OFF. Next: call them.',
    board ? `Board: ${board.replace(/^https:\/\//, '')}` : ''
  ]);
}

function needsYouSms({ heading = 'Handled - needs you', who = '', detail = '', phone = '', board = '' }) {
  return fitSms([
    `${heading}: ${truncateField(who && who !== phone ? who : formatPhone(phone || who), 28)}`,
    detail ? truncateField(detail, 72) : '',
    phone && who ? `Call ${formatPhone(phone)}` : '',
    board ? `Board: ${board.replace(/^https:\/\//, '')}` : ''
  ]);
}

// No ack link, no reply needed: board-open / callback / delivery stands
// the ladder down passively. Board link only, one segment.
function nudgeAlertSms({ who, job, mins, phone, board }) {
  return fitSms([
    `Handled, still waiting ${mins} min: ${truncateField(who && who === phone ? formatPhone(who) : who, 28)}`,
    truncateField(job || 'new job', 48),
    `Next: call ${formatPhone(phone)}`,
    board ? `Board: ${String(board).replace(/^https:\/\//, '')}` : ''
  ]);
}

// Caller-facing texts: short, warm, shop identified, GSM-clean, 1 segment
// where compliance copy allows (confirmation carries required disclosures).
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
function missedCallTextBack(shop) {
  return fitSms([`${truncateField(shop, 32)}: Sorry we missed you!`,
    'Next: reply with what you need.',
    'Msg/data rates may apply. Reply HELP for help, STOP to opt out.']);
}
function confirmationText(shop, job) {
  const prefix = `${shop}: Thanks for calling! We got your request`;
  const suffix = '. Next: we will call you back soon. Reply here if it is urgent. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms';
  let svc = String(job || '').trim();
  // Lowercase sentence-style jobs, preserve initialisms (AC, HVAC).
  if (svc && !(svc[1] && svc[1] === svc[1].toUpperCase() && svc[1] !== svc[1].toLowerCase())) {
    svc = svc.charAt(0).toLowerCase() + svc.slice(1);
  }
  const room = Math.max(0, 425 - prefix.length - suffix.length - (svc ? 5 : 0));
  svc = svc.slice(0, room);
  return toGsm(`${prefix}${svc ? ` for ${svc}` : ''}${suffix}`);
}
function warmText(name, shop) {
  const first = firstName(name);
  // Kept short: withOptOut appends the STOP line before sending.
  return fitSms([`Hi${first ? ' ' + first : ''}, ${truncateField(shop, 24)} here.`,
    'Next: the owner will call you within the hour. Sorry for the wait.']);
}
function followupSms(name, shop, service, n) {
  const first = firstName(name);
  const hi = first ? `Hi ${first}, ` : 'Hi, ';
  const svc = service ? truncateField(String(service).toLowerCase(), 44) : '';
  if (n === 1) return fitSms([`${hi}${truncateField(shop, 24)} again.`,
    svc ? `Still happy to help with the ${svc}.` : 'Still happy to help.',
    'Reply YES and the owner will call you.',
    'Reply STOP to opt out.']);
  if (n === 2) return fitSms([`${hi}${truncateField(shop, 24)} checking back${svc ? ' on the ' + svc : ''}.`,
    'Still need it handled? Reply YES and we will call to schedule.',
    'Reply STOP to opt out.']);
  return fitSms([`${hi}last note from ${truncateField(shop, 24)}.`,
    'No worries if timing was not right. Reply YES if you still need help.',
    'Reply STOP to opt out.']);
}
function reviewText(name, shop, link) {
  const first = firstName(name);
  return fitSms([
    `Hi${first ? ' ' + first : ''}, thanks for choosing ${truncateField(shop, 24)}!`,
    'Next, if we earned it: tap to leave a quick Google review.',
    link,
    'Reply STOP to opt out.'
  ]);
}
function formTextBack(name, problem) {
  const first = firstName(name) || 'there';
  const prob = problem && String(problem).length <= 22 ? ` about "${problem}"` : '';
  return fitSms([`Hi ${first}, Jacob from Trade Toolsmith.`,
    `Got your note${prob} - follow up same day.`,
    'What % of calls do you miss on a busy day?',
    'Reply here anytime. Reply STOP to opt out.']);
}

// ---- Rich lead email --------------------------------------------------------
// Email is the rich version of the SMS alert. One job: get the owner to call.
// Order: next-step banner, ONE big Call button, Board secondary, summary
// before transcript, quiet recording/map links, what-we-did check row, footer.
// No "I'm on it" ack link anywhere: passive ack (board open / callback /
// delivery) stands the ladder down, the owner never has to tap anything.
function leadAlertEmail(o) {
  const { esc } = require('./mail');
  const urgency = String(o.urgency || 'routine').toLowerCase();
  const pill = urgency === 'emergency' ? '#b42318' : urgency === 'urgent' ? '#b54708' : '#175cd3';
  const callerName = o.name && o.name === o.phone ? formatPhone(o.name) : (o.name || '');
  const first = String(callerName || '').trim().split(/\s+/)[0] || 'them';
  const nextStep = o.nextStep || (o.phone
    ? `Call ${first} now at ${formatPhone(o.phone)} - calling within 10 minutes is what turns these into jobs.`
    : 'Open the Lead Board to see this lead and call them back.');
  const rows = [
    ['Caller', callerName], ['Service', o.job], ['Urgency', urgency.charAt(0).toUpperCase() + urgency.slice(1)],
    ['Call', o.phone ? formatPhone(o.phone) : o.phone], ['Address', o.address],
    ['Preferred service time', o.preferredServiceTime], ['Preferred callback time', o.callbackTime]
  ].filter(([, v]) => v);
  const mapUrl = o.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}` : '';
  const did = ['Answered and saved to your Lead Board', 'Alerted you right away'];
  if (o.customerTexted) did.push('Texted the customer that you will call back');
  if (o.recordingUrl) did.push('Saved the call recording');
  const quietLinks = [
    o.recordingUrl && ['Hear recording', o.recordingUrl],
    mapUrl && ['Map', mapUrl]
  ].filter(Boolean);
  const textLines = [
    formatPhonesInText(o.heading || 'New lead'),
    `Next step: ${nextStep}`,
    o.phone ? `Call ${first}: ${formatPhone(o.phone)}` : '',
    o.board ? `Lead Board: ${o.board}` : '',
    o.summary ? `\nWhat happened: ${formatPhonesInText(o.summary)}` : '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    `\nWhat we did: ${did.join('; ')}.`,
    quietLinks.length ? quietLinks.map(([label, href]) => `${label}: ${href}`).join('\n') : '',
    o.transcript ? `\nTranscript:\n${String(o.transcript).slice(0, 4000)}` : '',
    '\n--\nTrade Toolsmith - your AI receptionist. Questions? Reply to this email or call (844) 335-1865.'
  ].filter(Boolean);
  const html = `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#17202a">
<div style="max-width:600px;margin:0 auto;padding:24px 16px">
<div style="background:#0e2a47;color:#fff;border-radius:14px 14px 0 0;padding:18px 24px">
<div style="font-size:13px;letter-spacing:.14em;text-transform:uppercase;opacity:.75">Trade Toolsmith${o.shop ? ' - ' + esc(o.shop) : ''}</div>
<div style="font-size:21px;font-weight:700;margin-top:4px">${esc(formatPhonesInText(o.heading || 'New lead'))}</div>
<span style="display:inline-block;margin-top:10px;background:${pill};color:#fff;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.06em">${esc(urgency)}</span></div>
<div style="background:#fff;border:1px solid #e3e7ec;border-top:0;border-radius:0 0 14px 14px;padding:24px;font-size:15px">
<div style="background:#e8effe;border-radius:10px;padding:12px 14px;line-height:1.5"><b style="color:#175cd3">Next step:</b> ${esc(nextStep)}</div>
${o.phone ? `<a href="tel:${esc(o.phone)}" style="display:block;text-align:center;background:#175cd3;color:#fff;text-decoration:none;font-weight:800;font-size:18px;border-radius:12px;padding:16px 18px;margin:16px 0 10px">Call ${esc(first)} - ${esc(formatPhone(o.phone))}</a>` : ''}
${o.board ? `<a href="${esc(o.board)}" style="display:block;text-align:center;background:#fff;color:#0e2a47;border:2px solid #0e2a47;text-decoration:none;font-weight:700;border-radius:12px;padding:12px 18px;margin:0 0 6px">Open Lead Board</a>` : ''}
${o.summary ? `<div style="margin-top:18px"><div style="font-weight:700;margin-bottom:6px">What happened</div><p style="line-height:1.55;margin:0">${esc(formatPhonesInText(o.summary))}</p></div>` : ''}
<table style="width:100%;border-collapse:collapse;margin-top:14px">${rows.map(([k, v]) =>
    `<tr><td style="padding:7px 12px 7px 0;color:#68707a;white-space:nowrap;vertical-align:top">${esc(k)}</td><td style="padding:7px 0;font-weight:600">${esc(v)}</td></tr>`).join('')}</table>
<div style="background:#e6f4ea;border-radius:10px;padding:12px 14px;margin-top:16px;line-height:1.6"><b style="color:#067647">What we did</b><br>${did.map(d => `&#10003; ${esc(d)}`).join('<br>')}</div>
${quietLinks.length ? `<p style="margin:16px 0 0;font-size:14px">${quietLinks.map(([label, href]) => `<a href="${esc(href)}" style="color:#175cd3;font-weight:600">${esc(label)}</a>`).join(' &nbsp;\u00b7&nbsp; ')}</p>` : ''}
${o.transcript ? `<div style="margin-top:18px"><div style="font-weight:700;margin-bottom:6px">Transcript</div><div style="background:#f4f5f7;border-radius:10px;padding:14px;white-space:pre-wrap;line-height:1.5;font-size:14px">${esc(String(o.transcript).slice(0, 4000))}</div></div>` : ''}
<p style="margin:22px 0 0;padding-top:14px;border-top:1px solid #e3e7ec;color:#68707a;font-size:12px;line-height:1.6">Trade Toolsmith - your AI receptionist${o.shop ? ' for ' + esc(o.shop) : ''}.<br>Questions? Reply to this email or call <a href="tel:+18443351865" style="color:#175cd3">(844) 335-1865</a>. No reply needed to this alert - opening the board or calling back is enough.</p>
</div></div></body></html>`;
  return { text: textLines.join('\n'), html };
}

async function alertInterrupted(client, toNumber, from, body, sid) {
  if (!client) return;
  if (sid) {
    try {
      const isNew = await putJsonIfNew('sms-interrupted/' + sid, { at: new Date().toISOString() });
      if (!isNew) return;
    } catch (e) {}
  }
  const message = needsYouSms({ heading: 'Handled - needs you', who: from, detail: `"${String(body || '').slice(0, 64)}" - reply personally`, board: boardShortUrl(client) });
  if (client.owner_phone) {
    try {
      await sendOwnerAlert(
        Object.assign({}, client, { twilio_number: toNumber }),
        message,
        { kind: 'interrupted', customer_phone: from }
      );
    } catch (e) { console.error('interrupted owner alert failed', e); }
  }
  if (mailEnabled() && client.owner_email) {
    try {
      const rich = leadAlertEmail({ shop: client.business_name, heading: 'Interrupted text - needs you', name: from, phone: from, urgency: 'urgent', summary: `The assistant could not finish handling this text: "${String(body || '').slice(0, 300)}" Please reply personally.`, board: boardShortUrl(client) });
      await send({
        to: client.owner_email,
        subject: `NEEDS YOU - interrupted text from ${formatPhone(from)}`,
        text: rich.text + `\n${boardShortUrl(client)}`,
        html: rich.html
      });
    } catch (e) { console.error('interrupted email failed', e); }
  }
}

// Lead alert copies for the second phone/email and team members ticked
// "Text them leads". Sent directly, NOT via sendOwnerAlert, so a filtered
// team text never triggers the owner's voice-escalation ladder. Same tier
// rules as the owner: caller decides sms/email from the alert plan.
async function sendTeamLeadAlerts(client, { smsBody, sms = false, emailSubject, emailText, emailHtml, email = false } = {}) {
  const { extraRecipients } = require('./alert-ladder');
  const { phones, emails } = extraRecipients(client);
  let smsSent = 0, emailSent = 0;
  if (sms && smsBody) {
    const from = process.env.OWNER_ALERT_FROM_NUMBER || client.twilio_number;
    for (const to of phones) {
      try { const r = await sendSms(from, to, toGsm(smsBody), { ownerAlert: true }); if (r && r.ok !== false) smsSent++; }
      catch (e) { console.error('team lead text failed', e && e.message); }
    }
  }
  if (email && emailSubject && mailEnabled()) {
    for (const to of emails) {
      try { const r = await send({ to, subject: emailSubject, text: emailText, html: emailHtml }); if (!r || r.ok !== false) emailSent++; }
      catch (e) { console.error('team lead email failed', e && e.message); }
    }
  }
  return { phones: phones.length, emails: emails.length, smsSent, emailSent };
}

module.exports = { sendTeamLeadAlerts, sendFounderText, sendOwnerAlert, aiCallAlertSms, smsLeadAlertSms, alertInterrupted, fitSms, missedCallAlertSms, needsYouSms, nudgeAlertSms, missedCallTextBack, confirmationText, warmText, followupSms, reviewText, formTextBack, leadAlertEmail };

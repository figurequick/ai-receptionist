const { twiml, xmlEscape, missedCallSmsEnabled } = require('./twilio');

function pressTwoTwiml(client) {
  const greeting = `Hi, thanks for calling ${client.business_name}! We're on a job right now and can't pick up.`;
  const action = '/.netlify/functions/twilio-voice-action';
  const prompt = missedCallSmsEnabled(client)
    ? `To get a text from ${client.business_name} about this call, press 2. We'll only text about your request. Message frequency varies, and message and data rates may apply. Reply HELP for help or STOP to opt out. Terms and privacy are at tradetoolsmith dot com slash S M S. Or, in one sentence, tell me what's going on and I'll pass it to the team. If this is an emergency, press 1.`
    : `In one sentence, tell me what's going on and I'll make sure the right person sees it right now. If this is an emergency, press 1 and I'll try to connect you immediately.`;
  return twiml(
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(greeting)}</Say>` +
    `<Gather input="speech dtmf" numDigits="1" action="${action}" method="POST" speechTimeout="3" timeout="6" speechModel="phone_call">` +
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(prompt)}</Say>` +
    `</Gather>` +
    `<Say voice="Google.en-US-Neural2-F">No problem — we'll make sure the team knows you called.</Say><Hangup/>`
  );
}

module.exports = { pressTwoTwiml };

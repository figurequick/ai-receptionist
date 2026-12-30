// TwiML endpoint for the click-to-call bridge. Twilio fetches this when Jacob answers;
// it dials the prospect with the business number as caller ID.
const { twiml, xmlEscape, verifyTwilioRequest } = require('../lib/twilio');

const CALLER_ID = process.env.PIPELINE_CALLER_ID || '+13185158267';

exports.handler = async (event) => {
  // Only Twilio may fetch this bridge; an unsigned hit could otherwise
  // make the business number dial arbitrary numbers.
  if (!await verifyTwilioRequest(event)) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Hangup/>') };
  }
  const to = String((event.queryStringParameters || {}).to || '');
  if (!/^\+1\d{10}$/.test(to)) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Say voice="Google.en-US-Neural2-F">Sorry, this call cannot be completed.</Say><Hangup/>') };
  }
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/xml' },
    body: twiml(
      `<Say voice="Google.en-US-Neural2-F">Connecting.</Say>` +
      `<Dial callerId="${xmlEscape(CALLER_ID)}" timeout="30">${xmlEscape(to)}</Dial>` +
      `<Say voice="Google.en-US-Neural2-F">The call has ended.</Say><Hangup/>`
    )
  };
};

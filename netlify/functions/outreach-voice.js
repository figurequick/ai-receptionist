// Inbound calls to the outreach line forward straight to Jacob's cell.
// Cold-called owners often hit redial — they must reach a human, not a dead end.
const { twiml } = require('../lib/twilio');

const OWNER_PHONE = process.env.OWNER_PHONE || '+13373290173';

exports.handler = async () => ({
  statusCode: 200,
  headers: { 'Content-Type': 'text/xml' },
  // No callerId override: Twilio passes the original caller's number through,
  // so Jacob sees who's actually calling, not the outreach line itself.
  body: twiml(`<Dial><Number>${OWNER_PHONE}</Number></Dial>`)
});

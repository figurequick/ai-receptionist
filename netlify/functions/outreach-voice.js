// Inbound calls to the outreach line forward straight to Jacob's cell.
// Cold-called owners often hit redial — they must reach a human, not a dead end.
const { twiml } = require('../lib/twilio');

const OWNER_PHONE = process.env.OWNER_PHONE || '+13373290173';

exports.handler = async () => ({
  statusCode: 200,
  headers: { 'Content-Type': 'text/xml' },
  body: twiml(`<Dial callerId="${process.env.OUTREACH_NUMBER || ''}"><Number>${OWNER_PHONE}</Number></Dial>`)
});

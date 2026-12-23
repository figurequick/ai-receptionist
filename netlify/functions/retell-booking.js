// Retell custom tool endpoint: check_availability and book_appointment for the calling tenant.
const http = require('../lib/http');
const { verifyWebhookSignature } = require('../lib/retell');
const { getClientByNumber } = require('../lib/store');
const booking = require('../lib/booking');
const { usPhone } = require('../lib/setup');

const reply = (body, statusCode = 200) => http.json(statusCode, body);
const short = (value, max) => String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

exports.handler = async event => {
  const raw = http.rawBody(event);
  const signature = http.header(event, 'x-retell-signature');
  if (!verifyWebhookSignature(raw, signature, process.env.RETELL_WEBHOOK_KEY || process.env.RETELL_API_KEY)) {
    return reply({ status: 'error' }, 401);
  }
  let payload;
  try { payload = JSON.parse(raw); } catch (error) { return reply({ status: 'error' }, 400); }

  // Tenant identity comes from the signed call record, never from the model's arguments.
  const call = payload.call || {};
  const client = await getClientByNumber(call.to_number);
  if (!client || !call.metadata || client.id !== call.metadata.client_id || !client.self_serve || client.service_suspended) {
    return reply({ status: 'unavailable', message: 'Online booking is not available. Take the details and say the team will call to schedule.' });
  }
  const args = payload.args || {};

  if (payload.name === 'check_availability') {
    const result = await booking.checkAvailability(client.id, short(args.date, 10));
    delete result.all_open_times;
    return reply(result);
  }
  if (payload.name === 'book_appointment') {
    const email = short(args.email, 100);
    return reply(await booking.book(client, {
      callId: call.call_id,
      date: short(args.date, 10),
      time: short(args.time, 5),
      name: short(args.caller_name, 80),
      phone: usPhone(args.phone) || usPhone(call.from_number),
      email: /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(email) ? email : '',
      address: short(args.address, 200),
      address_parts: args.address && args.city && args.state && args.zip ? {
        street: short(args.address, 150),
        city: short(args.city, 80),
        state: short(args.state, 2).toUpperCase(),
        zip: short(args.zip, 10),
        country: 'US'
      } : null,
      job: short(args.job_description, 300)
    }));
  }
  return reply({ status: 'error' }, 400);
};

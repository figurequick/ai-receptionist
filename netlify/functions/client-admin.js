// Admin endpoint for onboarding clients. Protected by ADMIN_SECRET.
// POST {secret, client:{id, business_name, trade, city, twilio_number, owner_email, owner_phone, owner_first_name, notes, booking_url, voice_greeting}}
const { saveClient, listClients } = require('../lib/store');
const crypto = require('crypto');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!process.env.ADMIN_SECRET || d.secret !== process.env.ADMIN_SECRET) return { statusCode: 403, body: 'forbidden' };

  if (d.list) {
    const clients = await listClients();
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clients.map(c => ({ id: c.id, business_name: c.business_name, twilio_number: c.twilio_number, active: c.active }))) };
  }

  const c = d.client || {};
  if (!c.id || !c.business_name || !c.twilio_number) return { statusCode: 400, body: 'need id, business_name, twilio_number' };
  if (!c.board_token) c.board_token = crypto.randomBytes(16).toString('hex');
  c.active = c.active !== false;
  c.created_at = c.created_at || new Date().toISOString();
  await saveClient(c);
  const base = process.env.URL || 'https://tradetoolsmith.com';
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ok: true, board_url: `${base}/board.html?client=${encodeURIComponent(c.id)}&token=${c.board_token}` })
  };
};

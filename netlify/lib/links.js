// Links owners tap in alerts and reports: acknowledge a lead, or mark it booked/lost.
// They are plain URLs so they work in texts and emails without any login.
const base = () => (process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '');

function ackUrl(client, phone) {
  return `${base()}/.netlify/functions/owner-ack?client=${encodeURIComponent(client.id)}&token=${encodeURIComponent(client.board_token)}&phone=${encodeURIComponent(phone)}`;
}

function outcomeUrl(client, phone, outcome) {
  return `${base()}/.netlify/functions/lead-outcome?client=${encodeURIComponent(client.id)}&token=${encodeURIComponent(client.board_token)}&phone=${encodeURIComponent(phone)}&outcome=${encodeURIComponent(outcome)}`;
}

function boardUrl(client) {
  return `${base()}/board.html?client=${encodeURIComponent(client.id)}&token=${encodeURIComponent(client.board_token)}`;
}

module.exports = { ackUrl, outcomeUrl, boardUrl };

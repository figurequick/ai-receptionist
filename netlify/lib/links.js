// Links owners tap in alerts and reports: acknowledge a lead, or mark it booked/lost.
// They are plain URLs so they work in texts and emails without any login.
const crypto = require('crypto');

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

function boardSlug(client) {
  const firstWord = String(client.business_name || '').trim().split(/\s+/)[0] || '';
  const business = firstWord.toLowerCase().replace(/[^a-z0-9]/g, '') ||
    String(client.id || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'client';
  const digest = crypto.createHash('sha256').update(`${client.id}:${client.board_token}`).digest('hex');
  const code = BigInt(`0x${digest}`).toString(36).slice(0, 6);
  return `${business}-${code}`;
}

function boardShortUrl(client) {
  if (typeof client.board_link === 'string' && client.board_link.trim()) return client.board_link;
  return `${base()}/b/${boardSlug(client)}`;
}

module.exports = { ackUrl, outcomeUrl, boardUrl, boardSlug, boardShortUrl };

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

function slugParts(client) {
  const firstWord = String(client.business_name || '').trim().split(/\s+/)[0] || '';
  const business = firstWord.toLowerCase().replace(/[^a-z0-9]/g, '') ||
    String(client.id || '').toLowerCase().replace(/[^a-z0-9]/g, '') || 'client';
  const digest = crypto.createHash('sha256').update(`${client.id}:${client.board_token}`).digest('hex');
  return { business, code: BigInt(`0x${digest}`).toString(36) };
}

// Legacy short slug. Links already sent to owners use this and must keep
// working forever, so board-link accepts it alongside the stronger slug.
function boardSlug(client) {
  const { business, code } = slugParts(client);
  return `${business}-${code.slice(0, 6)}`;
}

// Stronger slug for every newly generated link: 12 base36 characters
// (~62 bits) instead of 6 (~31 bits), so guessing a board link is not
// practical even knowing the shop name.
function boardSlugStrong(client) {
  const { business, code } = slugParts(client);
  return `${business}-${code.slice(0, 12)}`;
}

function boardSlugMatches(client, slug) {
  return slug === boardSlugStrong(client) || slug === boardSlug(client);
}

function boardShortUrl(client) {
  if (typeof client.board_link === 'string' && client.board_link.trim()) return client.board_link;
  return `${base()}/b/${boardSlugStrong(client)}`;
}

module.exports = { ackUrl, outcomeUrl, boardUrl, boardSlug, boardSlugStrong, boardSlugMatches, boardShortUrl };

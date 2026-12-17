const TERMS_VERSION = '2026-12-09';

const base = () => (process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '');

function termsAcceptUrl(client) {
  return `${base()}/accept?c=${encodeURIComponent(client.id)}&t=${client.terms_token}`;
}

module.exports = { TERMS_VERSION, termsAcceptUrl };

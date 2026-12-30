const { listClients } = require('../lib/store');
const { boardSlugMatches, boardUrl } = require('../lib/links');
const http = require('../lib/http');
const session = require('../lib/session');

function slugFromPath(value) {
  if (!value) return '';
  let pathname;
  try { pathname = new URL(String(value), 'https://tradetoolsmith.com').pathname; }
  catch (error) { return ''; }
  const marker = pathname.lastIndexOf('/b/');
  return marker < 0 ? '' : pathname.slice(marker + 3).split('/')[0];
}

function requestSlug(event) {
  const query = event.queryStringParameters || {};
  let slug = Object.prototype.hasOwnProperty.call(query, 'slug')
    ? query.slug
    : (slugFromPath(event.path) || slugFromPath(event.rawUrl));
  try { slug = decodeURIComponent(String(slug || '')); }
  catch (error) { return ''; }
  return slug.trim().replace(/^\/+|\/+$/g, '');
}

exports.handler = async (event) => {
  const slug = requestSlug(event);
  const ip = http.clientIp(event);
  // Slow down slug guessing before the client scan. Fail open: a rate-limit
  // store hiccup must never break an owner's saved board link.
  try {
    if (!await session.rateLimit('board-link-ip', ip, 240, 60e3)) {
      return { statusCode: 429, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Slow down' };
    }
  } catch (error) { /* fail open */ }
  const clients = await listClients();
  // Both the stronger slug and every legacy slug already sent keep working.
  const client = clients.find(candidate => boardSlugMatches(candidate, slug));
  if (!client) {
    let missAllowed = true;
    try { missAllowed = await session.rateLimit('board-link-miss', ip, 30, 10 * 60e3); } catch (error) { /* fail open */ }
    if (!missAllowed) {
      return { statusCode: 429, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Slow down' };
    }
    return {
      statusCode: 404,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=utf-8'
      },
      body: 'Link not found'
    };
  }
  return {
    statusCode: 302,
    headers: {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Robots-Tag': 'noindex, nofollow',
      Location: boardUrl(client)
    },
    body: ''
  };
};

const { listClients } = require('../lib/store');
const { boardSlug, boardUrl } = require('../lib/links');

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
  const clients = await listClients();
  const client = clients.find(candidate => boardSlug(candidate) === slug);
  if (!client) {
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

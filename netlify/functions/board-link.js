const { listClients } = require('../lib/store');
const { boardSlug, boardUrl } = require('../lib/links');

exports.handler = async (event) => {
  const slug = String((event.queryStringParameters || {}).slug || '').trim();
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
      Location: boardUrl(client)
    },
    body: ''
  };
};

const { getJson } = require('../lib/store');
exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const plan = await getJson('plans/' + (q.id || ''), null);
  if (!plan || plan.token !== q.token) return { statusCode: 403, body: 'forbidden' };
  const doc = await getJson('plans-html/' + q.id, null);
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: doc ? doc.html : 'not found' };
};

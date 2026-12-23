// Microsoft rejects redirect URIs with a query string for apps that allow personal accounts.
const { handler } = require('./provider-oauth');
exports.handler = event => handler({
  ...event,
  queryStringParameters: { ...(event.queryStringParameters || {}), provider: 'outlook' }
});

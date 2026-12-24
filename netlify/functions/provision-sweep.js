// Every 5 minutes: queue, retry and recover provisioning jobs.
const http = require('../lib/http');
const provisioning = require('../lib/provisioning');

exports.handler = async event => {
  if (event && event.httpMethod) return { statusCode: 405, body: 'scheduled only' };
  if (!http.enabled()) return { statusCode: 200, body: 'disabled' };
  const dispatched = await provisioning.sweep();
  return { statusCode: 200, body: `dispatched ${dispatched.length}` };
};

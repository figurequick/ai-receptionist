// Every 5 minutes: queue, retry and recover provisioning jobs.
const http = require('../lib/http');
const provisioning = require('../lib/provisioning');

exports.handler = async () => {
  if (!http.enabled()) return { statusCode: 200, body: 'disabled' };
  const dispatched = await provisioning.sweep();
  return { statusCode: 200, body: `dispatched ${dispatched.length}` };
};

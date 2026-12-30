// Background worker (15 minute limit) that provisions one tenant.
const http = require('../lib/http');
const provisioning = require('../lib/provisioning');
const { safeEqual } = require('../lib/security');

exports.handler = async event => {
  if (!http.enabled()) return { statusCode: 404, body: '' };
  let body = {};
  try { body = JSON.parse(http.rawBody(event) || '{}'); } catch (error) {}
  if (!safeEqual(body.secret, process.env.INTERNAL_WEBHOOK_SECRET) ||
      !/^shop-[a-f0-9]{18}$/.test(body.tenant_id || '')) {
    return { statusCode: 403, body: 'forbidden' };
  }
  const result = await provisioning.run(body.tenant_id);
  return { statusCode: 200, body: result };
};

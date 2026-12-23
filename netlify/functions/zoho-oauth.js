// Starts (GET) and completes (GET ?code=) a customer's Zoho Bookings authorization.
const crypto = require('crypto');
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const zoho = require('../lib/zoho');
const { updateJson } = require('../lib/store');

const back = result => ({
  statusCode: 302,
  headers: { Location: `${http.siteUrl()}/account.html?booking=${result}`, 'Cache-Control': 'no-store' },
  body: ''
});

exports.handler = async event => {
  if (!http.enabled() || !zoho.configured()) return http.json(404, { error: 'not_found' });
  const current = await session.getSession(event);
  if (!current) return back('sign_in');
  const query = event.queryStringParameters || {};

  if (!query.code && !query.error) {
    const state = crypto.randomBytes(24).toString('base64url');
    await updateJson(`oauth-state/${session.sha(state)}`,
      () => ({ tenant_id: current.tenant_id, expires_at: Date.now() + 10 * 60e3 }));
    return { statusCode: 302, headers: { Location: zoho.authorizeUrl(state), 'Cache-Control': 'no-store' }, body: '' };
  }

  let valid = false;
  await updateJson(`oauth-state/${session.sha(query.state || '')}`, saved => {
    valid = !!saved && !saved.used && saved.tenant_id === current.tenant_id && saved.expires_at > Date.now();
    return valid ? { ...saved, used: true } : undefined;
  });
  if (!valid || query.error) return back('failed');
  try {
    await zoho.connect(current.tenant_id, query.code, query['accounts-server']);
    // A new authorization invalidates the earlier service choice.
    await tenants.update(current.tenant_id, t => {
      t.booking = { provider: 'zoho', connected_at: new Date().toISOString() };
      return t;
    });
    return back('connected');
  } catch (error) {
    console.error('Zoho connection failed', current.tenant_id, error.message);
    return back('failed');
  }
};

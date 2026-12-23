// Starts and completes Google or Microsoft tenant OAuth without exposing tokens to the browser.
const crypto = require('crypto');
const { updateJson } = require('../lib/store');
const session = require('../lib/session');
const http = require('../lib/http');
const tenants = require('../lib/tenants');
const providers = require('../lib/calendar-integrations');

const redirect = status => ({
  statusCode: 302,
  headers: {
    Location: `${http.siteUrl()}/account.html?provider=${status}`,
    'Cache-Control': 'no-store'
  },
  body: ''
});

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  const who = await session.getSession(event);
  const query = event.queryStringParameters || {};
  const provider = providers.canonical(query.provider);
  if (!who || !providers.PROVIDERS[provider] || !providers.configured(provider)) {
    return redirect('sign_in');
  }

  if (!query.code) {
    const state = crypto.randomBytes(24).toString('base64url');
    await updateJson(`oauth-state/${session.sha(state)}`, () => ({
      provider, tenant_id: who.tenant_id, expires_at: Date.now() + 10 * 60e3
    }));
    return {
      statusCode: 302,
      headers: {
        Location: providers.authorizeUrl(provider, state),
        'Cache-Control': 'no-store'
      },
      body: ''
    };
  }
  let valid = false;
  await updateJson(`oauth-state/${session.sha(query.state || '')}`, stored => {
    valid = !!stored && !stored.used && stored.expires_at > Date.now() &&
      stored.tenant_id === who.tenant_id && stored.provider === provider;
    return valid ? { ...stored, used: true } : undefined;
  });
  if (!valid || query.error) return redirect('failed');
  try {
    const profile = await providers.connect(who.tenant_id, provider, query.code);
    await tenants.update(who.tenant_id, t => {
      t.booking = { provider, ...profile, connected_at: new Date().toISOString() };
      return t;
    });
    return redirect('connected');
  } catch (error) {
    console.error('calendar connection failed', who.tenant_id, error.message);
    return redirect('failed');
  }
};

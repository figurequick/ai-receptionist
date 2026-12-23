const crypto = require('crypto');
const { getJson, putJson, deleteKey } = require('../lib/store');
const { JOBBER_REDIRECT_URI, authorizeUrl, exchangeCode, getAccountWithToken } = require('../lib/jobber');
const { send } = require('../lib/mail');

const headers = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Content-Type': 'text/html; charset=utf-8'
};
const STATE_COOKIE_NAME = 'tt_jobber_state';
const STATE_COOKIE_PATH = '/.netlify/functions/jobber-oauth';

function response(statusCode, body, extraHeaders = {}) {
  return { statusCode, headers: Object.assign({}, headers, extraHeaders), body };
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function renderPage(title, message) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/assets/site.css">
</head>
<body>
  <main class="container">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
  </main>
</body>
</html>`;
}

function requestParams(event) {
  if (event.rawUrl || event.path) {
    try {
      const url = event.rawUrl || event.path;
      const params = new URL(url, 'https://tradetoolsmith.com').searchParams;
      if (params.toString() || String(url).includes('?')) return params;
    } catch (error) {}
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(event.queryStringParameters || {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, item == null ? '' : String(item));
    }
  }
  return params;
}

function tokenMatches(stored, supplied) {
  if (typeof stored !== 'string' || typeof supplied !== 'string') return false;
  const expected = Buffer.from(stored, 'utf8');
  const actual = Buffer.from(supplied, 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function cookieValue(event, name) {
  const eventHeaders = event && event.headers || {};
  const cookieHeader = eventHeaders.cookie || eventHeaders.Cookie || '';
  for (const part of String(cookieHeader).split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return '';
}

function base64url(buffer) {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function badState() {
  return response(400, renderPage('Jobber connection', 'This Jobber connection link is invalid or expired.'));
}

function callbackResponse(statusCode, body, extraHeaders = {}) {
  return response(statusCode, body, Object.assign({}, extraHeaders, {
    'Set-Cookie': `${STATE_COOKIE_NAME}=; Path=${STATE_COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=0`
  }));
}

async function start(params) {
  const clientId = params.get('c') || '';
  const suppliedToken = params.get('t') || '';
  const client = clientId ? await getJson('clients/' + clientId, null) : null;
  if (!client || !tokenMatches(client.jobber_token, suppliedToken)) {
    return response(404, 'Link not found', { 'Content-Type': 'text/plain; charset=utf-8' });
  }

  const state = crypto.randomBytes(32).toString('hex');
  const verifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash('sha256').update(verifier).digest());
  let location;
  try {
    location = authorizeUrl({ state, codeChallenge });
  } catch (error) {
    return response(503, renderPage('Jobber connection', 'Jobber is not configured yet.'));
  }
  await putJson(`jobber-oauth-state/${state}`, {
    client_id: client.id,
    verifier,
    created_at: new Date().toISOString()
  });
  return response(302, '', {
    Location: location,
    'Set-Cookie': `${STATE_COOKIE_NAME}=${state}; Path=${STATE_COOKIE_PATH}; HttpOnly; Secure; SameSite=Lax; Max-Age=900`
  });
}

async function callback(params, event) {
  const states = params.getAll('state');
  if (states.length !== 1 || !states[0]) return badState();
  const state = states[0];
  if (!tokenMatches(state, cookieValue(event, STATE_COOKIE_NAME))) {
    return response(400, renderPage(
      'Jobber connection',
      'This connection was started in a different browser. Open your setup link again in this browser.'
    ));
  }
  const key = `jobber-oauth-state/${state}`;
  const saved = await getJson(key, null);
  if (!saved) return callbackResponse(400, renderPage(
    'Jobber connection',
    'This Jobber connection link is invalid or expired.'
  ));
  await deleteKey(key);

  const createdAt = Date.parse(saved.created_at || '');
  if (!saved.client_id || !saved.verifier || !Number.isFinite(createdAt) ||
      Date.now() - createdAt >= 15 * 60 * 1000) {
    return callbackResponse(400, renderPage(
      'Jobber connection',
      'This Jobber connection link is invalid or expired.'
    ));
  }

  const codes = params.getAll('code');
  const errors = params.getAll('error');
  const hasCode = codes.length === 1 && !!codes[0];
  const hasError = errors.length === 1 && !!errors[0];
  if (hasCode === hasError || codes.length > 1 || errors.length > 1) {
    return callbackResponse(400, renderPage('Jobber connection', 'The Jobber callback is invalid.'));
  }
  if (hasError) {
    return callbackResponse(200, renderPage('Not connected', 'Jobber was not connected. You can close this page.'));
  }

  let tokens;
  let account;
  try {
    tokens = await exchangeCode(codes[0], saved.verifier);
    account = await getAccountWithToken(tokens.access_token);
  } catch (error) {
    console.error('Jobber OAuth callback failed', saved.client_id, error);
    return callbackResponse(502, renderPage('Jobber connection', 'Jobber could not be connected. Please try again.'));
  }

  const client = await getJson('clients/' + saved.client_id, null);
  if (!client) return callbackResponse(404, renderPage('Jobber connection', 'The client record was not found.'));
  const connectedAt = new Date().toISOString();
  await putJson(`jobber/${client.id}`, {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expires_at: tokens.expires_at,
    account_id: account.id,
    account_name: account.name,
    connected_at: connectedAt
  });
  client.jobber_connected_at = connectedAt;
  client.jobber_account_name = account.name;
  await putJson('clients/' + client.id, client);
  try {
    const tenants = require('../lib/tenants');
    if (await getJson('tenants/' + client.id, null)) {
      await tenants.update(client.id, tenant => {
        tenant.booking = {
          provider: 'jobber',
          jobber_connected_at: connectedAt,
          account_name: account.name,
          // Existing Jobber integration creates a Request, not a confirmed appointment.
          fallback: true,
          validated_at: connectedAt
        };
        return tenant;
      });
      await require('../lib/provisioning').syncClient(client.id);
    }
  } catch (error) { console.error('Jobber tenant connection record failed', client.id, error.message); }

  if (process.env.OWNER_EMAIL) {
    try {
      const result = await send({
        to: process.env.OWNER_EMAIL,
        subject: `Jobber connected: ${client.business_name} (${account.name})`,
        text: `Jobber is connected for ${client.business_name} using the ${account.name} account.`
      });
      if (!(result && result.ok)) console.error('Jobber connection email failed', client.id);
    } catch (error) {
      console.error('Jobber connection email failed', client.id, error);
    }
  }

  return callbackResponse(200, renderPage(
    'Jobber connected',
    'Jobber is connected. New calls will appear in Jobber as requests; appointment times will remain unconfirmed on the Trade Toolsmith Lead Board.'
  ));
}

exports.handler = async event => {
  if (String(event.httpMethod || '').toUpperCase() !== 'GET') {
    return response(405, 'Method Not Allowed', { 'Content-Type': 'text/plain; charset=utf-8' });
  }
  const params = requestParams(event);
  if (params.has('c') || params.has('t')) return start(params);
  return callback(params, event);
};

exports.JOBBER_REDIRECT_URI = JOBBER_REDIRECT_URI;

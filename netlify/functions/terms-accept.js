const crypto = require('crypto');
const { getJson, putJson } = require('../lib/store');
const { send } = require('../lib/mail');
const { sendFounderText } = require('../lib/alerts');
const { TERMS_VERSION } = require('../lib/terms');
const { FOUNDING_CAP, OFFERS } = require('../lib/offer');

const headers = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Content-Type': 'text/html; charset=utf-8'
};

function formatMoney(cents) {
  return `$${(Number(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function pricingSummary() {
  const founding = OFFERS.founding;
  const setup = founding.setup_cents === 0 ? 'No setup fee.' : `${formatMoney(founding.setup_cents)} one-time setup fee.`;
  return `The first ${FOUNDING_CAP} shops pay ${formatMoney(founding.monthly_cents)}/month, locked in as long as you stay. ${setup} No minute limit and no per-minute charges. Nothing is charged until your first real job is booked. If no job is booked within ${founding.trial_days} days of going live, you owe nothing. No contract, cancel anytime.`;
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

function requestHeaders(event) {
  const input = event.headers || {};
  const output = {};
  for (const [key, value] of Object.entries(input)) output[key.toLowerCase()] = value;
  return output;
}

function requestParams(event, method) {
  if (method === 'GET') {
    const query = event.queryStringParameters || {};
    if (Object.keys(query).length) return new URLSearchParams(
      Object.entries(query).flatMap(([key, value]) =>
        (Array.isArray(value) ? value : [value]).map(item => [key, item == null ? '' : String(item)])
      )
    );
    try {
      return new URL(event.rawUrl || event.path || '/', 'https://tradetoolsmith.com').searchParams;
    } catch (error) {
      return new URLSearchParams();
    }
  }
  const body = typeof event.body === 'string' ? event.body : '';
  return new URLSearchParams(event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
}

function tokenMatches(stored, supplied) {
  if (typeof stored !== 'string' || typeof supplied !== 'string') return false;
  const expected = Buffer.from(stored, 'utf8');
  const actual = Buffer.from(supplied, 'utf8');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

async function findClient(id, token) {
  if (!id || !token) return null;
  const client = await getJson('clients/' + id, null);
  if (!client || !tokenMatches(client.terms_token, token)) return null;
  return client;
}

function renderPage(client, token, { name = '', error = '' } = {}) {
  const businessName = escapeHtml(client.business_name || '');
  const safeName = escapeHtml(name);
  const safeClientId = escapeHtml(client.id);
  const safeToken = escapeHtml(token);
  const title = `Terms for ${businessName}`;
  const message = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : '';
  const accepted = client.terms_acceptance;
  const content = accepted && accepted.version === TERMS_VERSION
    ? `${message}<p>Accepted by ${escapeHtml(accepted.name)} on ${escapeHtml(String(accepted.accepted_at || '').slice(0, 10))}.</p>`
    : `${message}
      <p>${pricingSummary()}</p>
      <p><a href="/terms.html" target="_blank" rel="noopener noreferrer">Read the full Terms of Use</a></p>
      <form action="/accept" method="post">
        <input type="hidden" name="c" value="${safeClientId}">
        <input type="hidden" name="t" value="${safeToken}">
        <input type="hidden" name="version" value="${TERMS_VERSION}">
        <label for="full_name">Your full name</label>
        <input id="full_name" name="full_name" type="text" value="${safeName}" minlength="2" maxlength="100" required>
        <label>
          <input name="agree" type="checkbox" value="yes" required>
          I have read and agree to the Trade Toolsmith Terms of Use (version ${TERMS_VERSION}) on behalf of ${businessName}.
        </label>
        <button type="submit">I agree</button>
      </form>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <link rel="stylesheet" href="/assets/site.css">
</head>
<body>
  <main class="container">
    <h1>${title}</h1>
    ${content}
  </main>
</body>
</html>`;
}

function response(statusCode, body) {
  return { statusCode, headers, body };
}

function notFound() {
  return response(404, 'Link not found');
}

function firstHeader(input, name) {
  const value = input[name];
  return Array.isArray(value) ? String(value[0] || '') : String(value || '');
}

exports.handler = async event => {
  const method = String(event.httpMethod || '').toUpperCase();
  if (method !== 'GET' && method !== 'POST') return response(405, 'Method Not Allowed');

  const params = requestParams(event, method);
  const client = await findClient(params.get('c'), params.get('t'));
  if (!client) return notFound();

  if (method === 'GET') return response(200, renderPage(client, params.get('t')));
  if (params.get('version') !== TERMS_VERSION) {
    return response(409, renderPage(client, params.get('t'), {
      name: String(params.get('full_name') || '').trim(),
      error: 'The terms were updated since you opened this page. Please review and agree again.'
    }));
  }
  if (client.terms_acceptance && client.terms_acceptance.version === TERMS_VERSION) {
    return response(200, renderPage(client, params.get('t')));
  }

  const fullName = String(params.get('full_name') || '').trim();
  if (fullName.length < 2 || fullName.length > 100 || params.get('agree') !== 'yes') {
    return response(400, renderPage(client, params.get('t'), {
      name: fullName,
      error: 'Enter your full name and agree to the Terms of Use.'
    }));
  }

  if (client.terms_acceptance) {
    client.terms_history = Array.isArray(client.terms_history) ? client.terms_history : [];
    client.terms_history.push(client.terms_acceptance);
  }
  const request = requestHeaders(event);
  const forwardedFor = firstHeader(request, 'x-forwarded-for').split(',')[0].trim();
  client.terms_acceptance = {
    version: TERMS_VERSION,
    accepted_at: new Date().toISOString(),
    name: fullName,
    ip: firstHeader(request, 'x-nf-client-connection-ip').trim() || forwardedFor || null,
    user_agent: firstHeader(request, 'user-agent').slice(0, 300)
  };
  await putJson('clients/' + client.id, client);

  if (process.env.OWNER_SMS_EMAIL) {
    try {
      await send({
        to: process.env.OWNER_SMS_EMAIL,
        subject: `Terms accepted: ${client.business_name} by ${fullName}`,
        text: `${client.business_name} accepted the Trade Toolsmith Terms of Use (version ${TERMS_VERSION}).\nAccepted by: ${fullName}\nAccepted at: ${client.terms_acceptance.accepted_at}`
      });
    } catch (error) {
      console.error('terms acceptance email failed', error);
    }
  }
  try {
    await sendFounderText(`Signed up: ${client.business_name} accepted the terms (${fullName}).`);
  } catch (error) {
    console.error('terms acceptance text failed', error);
  }
  return response(200, renderPage(client, params.get('t')));
};

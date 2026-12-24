const { getJson, putJson } = require('./store');
const { fetchWithTimeout } = require('./http');

const JOBBER_REDIRECT_URI = 'https://tradetoolsmith.com/.netlify/functions/jobber-oauth';
const TOKEN_URL = 'https://api.getjobber.com/api/oauth/token';
const GRAPHQL_URL = 'https://api.getjobber.com/api/graphql';
const GRAPHQL_VERSION = '2026-11-26';

const QUERIES = {
  account: `query JobberAccount {
    account { id name }
  }`,
  clientCreate: `mutation JobberClientCreate($input: ClientCreateInput!) {
    clientCreate(input: $input) {
      client { id clientProperties(first: 1) { nodes { id } } }
      userErrors { message path }
    }
  }`,
  propertyCreate: `mutation PropertyCreate($clientId: EncodedId!, $input: PropertyCreateInput!) {
    propertyCreate(clientId: $clientId, input: $input) {
      properties { id }
      userErrors { message path }
    }
  }`,
  requestCreate: `mutation JobberRequestCreate($input: RequestCreateInput!) {
    requestCreate(input: $input) {
      request { id }
      userErrors { message path }
    }
  }`,
  requestCreateNote: `mutation JobberRequestCreateNote($requestId: EncodedId!, $input: RequestCreateNoteInput!) {
    requestCreateNote(requestId: $requestId, input: $input) {
      requestNote { id }
      userErrors { message path }
    }
  }`
};

function requiredClientId() {
  const clientId = process.env.JOBBER_CLIENT_ID;
  if (!clientId) throw new Error('Jobber OAuth is not configured');
  return clientId;
}

function requiredCredentials() {
  const clientId = requiredClientId();
  const clientSecret = process.env.JOBBER_CLIENT_SECRET;
  if (!clientSecret) throw new Error('Jobber OAuth is not configured');
  return { clientId, clientSecret };
}

function authorizeUrl({ state, codeChallenge }) {
  const clientId = requiredClientId();
  const url = new URL('https://api.getjobber.com/api/oauth/authorize');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', JOBBER_REDIRECT_URI);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

function expiresAt(expiresIn) {
  const seconds = Number(expiresIn);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('Jobber token response has an invalid expiry');
  return new Date(Date.now() + seconds * 1000).toISOString();
}

async function requestTokens(values) {
  const response = await fetchWithTimeout(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(values).toString()
  }, 8000);
  let payload;
  try { payload = await response.json(); }
  catch (error) { throw new Error(`Jobber token request returned invalid JSON (HTTP ${response.status})`); }
  if (!response.ok) throw new Error(`Jobber token request failed (HTTP ${response.status})`);
  if (!payload.access_token || !payload.refresh_token) throw new Error('Jobber token response is missing rotated tokens');
  return Object.assign({}, payload, { expires_at: expiresAt(payload.expires_in) });
}

async function exchangeCode(code, verifier) {
  if (!code || !verifier) throw new Error('Jobber authorization code or verifier is missing');
  const { clientId, clientSecret } = requiredCredentials();
  return requestTokens({
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: JOBBER_REDIRECT_URI,
    code_verifier: verifier
  });
}

function graphQLErrorMessage(errors) {
  return errors.map(error => String(error && error.message || 'Unknown Jobber GraphQL error')).join('; ');
}

function findUserErrors(value) {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(findUserErrors);
  const ownErrors = Array.isArray(value.userErrors) ? value.userErrors : [];
  return ownErrors.concat(Object.entries(value)
    .filter(([key]) => key !== 'userErrors')
    .flatMap(([, child]) => findUserErrors(child)));
}

async function graphqlWithToken(accessToken, query, variables) {
  const response = await fetchWithTimeout(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-JOBBER-GRAPHQL-VERSION': GRAPHQL_VERSION
    },
    body: JSON.stringify({ query, variables: variables || {} })
  }, 10000);
  let payload;
  try { payload = await response.json(); }
  catch (error) { throw new Error(`Jobber GraphQL returned invalid JSON (HTTP ${response.status})`); }
  if (!response.ok) throw new Error(`Jobber GraphQL request failed (HTTP ${response.status})`);
  if (Array.isArray(payload.errors) && payload.errors.length) {
    throw new Error(`Jobber GraphQL error: ${graphQLErrorMessage(payload.errors)}`);
  }
  const userErrors = findUserErrors(payload.data);
  if (userErrors.length) {
    throw new Error(`Jobber mutation error: ${graphQLErrorMessage(userErrors)}`);
  }
  return payload.data || {};
}

async function graphql(clientId, query, variables) {
  const accessToken = await getAccessToken(clientId);
  return graphqlWithToken(accessToken, query, variables);
}

async function getAccountWithToken(accessToken) {
  const data = await graphqlWithToken(accessToken, QUERIES.account, {});
  if (!data.account || !data.account.id) throw new Error('Jobber account query returned no account');
  return data.account;
}

async function getAccessToken(clientId) {
  const key = `jobber/${clientId}`;
  const loaded = await getJson(key, null);
  if (!loaded || !loaded.access_token || !loaded.refresh_token) {
    throw new Error('Jobber connection is missing access or refresh tokens');
  }
  const expiry = Date.parse(loaded.expires_at || '');
  if (Number.isFinite(expiry) && expiry - Date.now() >= 120000) return loaded.access_token;

  const latest = await getJson(key, null);
  if (!latest || !latest.access_token || !latest.refresh_token) {
    throw new Error('Jobber connection is missing access or refresh tokens');
  }
  if (latest.access_token !== loaded.access_token) return latest.access_token;

  const { clientId: oauthClientId, clientSecret } = requiredCredentials();
  const rotated = await requestTokens({
    client_id: oauthClientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
    refresh_token: latest.refresh_token
  });
  const updated = Object.assign({}, latest, {
    access_token: rotated.access_token,
    refresh_token: rotated.refresh_token,
    expires_at: rotated.expires_at
  });
  await putJson(key, updated);
  return updated.access_token;
}

function callbackValue(lead, convo, key, fallback = '') {
  const value = lead && lead[key] || convo && convo[key] || fallback;
  return String(value == null ? '' : value).trim();
}

function normalizeAddress(value) {
  return String(value || '').toLowerCase().replace(/(?<!\d)\.|\.(?!\d)/g, '').replace(/\p{P}/gu, ' ').replace(/\s+/g, ' ').trim();
}

async function bookLead(client, lead, convo) {
  const tokenRecord = await getJson(`jobber/${client.id}`, null);
  const accountId = tokenRecord && tokenRecord.account_id || null;
  const reuseClient = !!(convo && convo.jobber_client_id && accountId &&
    convo.jobber_account_id === accountId);
  let clientId = reuseClient ? convo.jobber_client_id : null;
  let propertyId = reuseClient ? convo.jobber_property_id || null : null;
  let propertyAddress = reuseClient && propertyId ? convo.jobber_property_address || null : null;
  const address = callbackValue(lead, convo, 'address');

  let requestId = null;
  try {
    if (!clientId) {
      const callerPhone = callbackValue(lead, convo, 'customer_phone', callbackValue(lead, convo, 'phone'));
      const words = String(lead && lead.name || '').trim().split(/\s+/).filter(Boolean);
      const input = words.length
        ? { firstName: words[0], lastName: words.slice(1).join(' ') }
        : { firstName: 'AI call', lastName: callerPhone };
      if (callerPhone && !/^hidden-/i.test(callerPhone)) {
        input.phones = [{ number: callerPhone, primary: true, description: 'MOBILE' }];
      }
      if (address) input.properties = [{ address: { street1: address } }];

      const created = await graphql(client.id, QUERIES.clientCreate, { input });
      const jobberClient = created.clientCreate && created.clientCreate.client;
      clientId = jobberClient && jobberClient.id;
      if (!clientId) throw new Error('Jobber clientCreate returned no client id');
      if (address) {
        const properties = jobberClient.clientProperties && jobberClient.clientProperties.nodes;
        propertyId = properties && properties[0] && properties[0].id;
        if (!propertyId) throw new Error('Jobber clientCreate returned no property id');
        propertyAddress = address;
      }
    } else if (address) {
      if (propertyId && normalizeAddress(address) === normalizeAddress(propertyAddress)) {
        propertyAddress = address;
      } else {
        const propertyData = await graphql(client.id, QUERIES.propertyCreate, {
          clientId,
          input: { properties: [{ address: { street1: address } }] }
        });
        const properties = propertyData.propertyCreate && propertyData.propertyCreate.properties;
        const newPropertyId = properties && properties[0] && properties[0].id;
        if (!newPropertyId) throw new Error('Jobber propertyCreate returned no property id');
        propertyId = newPropertyId;
        propertyAddress = address;
      }
    } else if (!propertyId) {
      propertyAddress = null;
    }

    const urgency = callbackValue(lead, convo, 'urgency');
    const service = callbackValue(lead, convo, 'service') || 'Service request';
    const urgencyPrefix = urgency === 'emergency' ? 'EMERGENCY: ' : urgency === 'urgent' ? 'URGENT: ' : '';
    const requestInput = {
      clientId,
      title: `${urgencyPrefix}${service}`.slice(0, 120)
    };
    if (propertyId) requestInput.propertyId = propertyId;

    const requestData = await graphql(client.id, QUERIES.requestCreate, { input: requestInput });
    requestId = requestData.requestCreate && requestData.requestCreate.request &&
      requestData.requestCreate.request.id;
    if (!requestId) throw new Error('Jobber requestCreate returned no request id');

    const note = [
      `Urgency: ${urgency || 'Not provided'}`,
      `Callback time: ${callbackValue(lead, convo, 'callback_time') || 'Not provided'}`,
      `Phone: ${callbackValue(lead, convo, 'customer_phone', callbackValue(lead, convo, 'phone')) || 'Not provided'}`,
      `Address: ${callbackValue(lead, convo, 'address') || 'Not provided'}`,
      `Summary: ${callbackValue(lead, convo, 'summary') || 'Not provided'}`,
      'Created by the Trade Toolsmith AI receptionist'
    ].join(' | ');
    await graphql(client.id, QUERIES.requestCreateNote, {
      requestId,
      input: { message: note }
    });

    return {
      jobber_client_id: clientId,
      jobber_account_id: accountId,
      jobber_property_id: propertyId || null,
      jobber_property_address: propertyAddress || null,
      jobber_request_id: requestId
    };
  } catch (error) {
    if (!clientId) throw error;
    const failure = error instanceof Error ? error : new Error(String(error));
    failure.jobberPartial = {
      jobber_client_id: clientId,
      jobber_account_id: accountId,
      jobber_property_id: propertyId || null,
      jobber_property_address: propertyAddress || null,
      jobber_request_id: requestId || null
    };
    throw failure;
  }
}

module.exports = {
  JOBBER_REDIRECT_URI,
  authorizeUrl,
  exchangeCode,
  getAccessToken,
  graphql,
  graphqlWithToken,
  getAccountWithToken,
  bookLead
};

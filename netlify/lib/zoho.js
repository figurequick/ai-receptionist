// Zoho Bookings per-customer connection (OAuth 2.0, multi data center) and the v1 API calls we use.
const crypto = require('crypto');
const { readStrict, updateJson, deleteKey } = require('./store');
const { siteUrl } = require('./http');

// The OAuth callback names its data center. Only these hosts may ever receive our client secret.
const ACCOUNTS = ['com', 'eu', 'in', 'com.au', 'com.cn', 'jp', 'sa']
  .map(tld => `https://accounts.zoho.${tld}`).concat('https://accounts.zohocloud.ca');
const API_DOMAINS = ['com', 'eu', 'in', 'com.au', 'com.cn', 'jp', 'sa', 'ca'].map(tld => `https://www.zohoapis.${tld}`);
const SCOPE = 'zohobookings.data.CREATE';
const TIMEOUT_MS = 4000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const configured = () => !!(process.env.ZOHO_OAUTH_CLIENT_ID && process.env.ZOHO_OAUTH_CLIENT_SECRET &&
  process.env.TOKEN_ENCRYPTION_KEY);
const redirectUri = () => `${siteUrl()}/.netlify/functions/zoho-oauth`;

const cipherKey = () => {
  if (!process.env.TOKEN_ENCRYPTION_KEY) throw new Error('TOKEN_ENCRYPTION_KEY is not configured');
  return crypto.createHash('sha256').update(process.env.TOKEN_ENCRYPTION_KEY).digest();
};
function seal(tenantId, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv).setAAD(Buffer.from(tenantId));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
function open(tenantId, sealed) {
  const raw = Buffer.from(sealed, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12))
    .setAAD(Buffer.from(tenantId)).setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
}

// "2026-12-28" + "14:30" -> "28-Dec-2026 14:30:00"
function zohoDate(isoDate) {
  const [y, m, d] = isoDate.split('-');
  return `${d}-${MONTHS[Number(m) - 1]}-${y}`;
}
function to24h(value) {
  const match = /^(\d{1,2}):(\d{2})\s*([AP]M)?$/i.exec(String(value).trim());
  if (!match) return null;
  let hour = Number(match[1]);
  if (match[3]) hour = hour % 12 + (match[3].toUpperCase() === 'PM' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${match[2]}`;
}

const authorizeUrl = state => `${ACCOUNTS[0]}/oauth/v2/auth?` + new URLSearchParams({
  scope: SCOPE, client_id: process.env.ZOHO_OAUTH_CLIENT_ID, response_type: 'code',
  access_type: 'offline', prompt: 'consent', redirect_uri: redirectUri(), state
});

async function http(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

async function token(accountsServer, params) {
  const response = await http(`${accountsServer}/oauth/v2/token`, {
    method: 'POST',
    body: new URLSearchParams({
      client_id: process.env.ZOHO_OAUTH_CLIENT_ID, client_secret: process.env.ZOHO_OAUTH_CLIENT_SECRET, ...params
    })
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error('Zoho token request failed: ' + (data.error || response.status));
  return data;
}

async function connect(tenantId, code, accountsServer) {
  const server = accountsServer || ACCOUNTS[0];
  if (!ACCOUNTS.includes(server)) throw new Error('unrecognised Zoho accounts server');
  const data = await token(server, { grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
  if (!data.refresh_token) throw new Error('Zoho did not grant offline access');
  const apiDomain = data.api_domain || API_DOMAINS[0];
  if (!API_DOMAINS.includes(apiDomain)) throw new Error('unrecognised Zoho API domain');
  await updateJson(`zoho/${tenantId}`, () => ({
    sealed: seal(tenantId, {
      refresh: data.refresh_token, access: data.access_token, accounts: server, api: apiDomain,
      expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000
    })
  }));
}

async function session(tenantId) {
  const found = await readStrict(`zoho/${tenantId}`);
  if (!found) throw new Error('Zoho Bookings is not connected');
  const tokens = open(tenantId, found.data.sealed);
  if (tokens.expires_at > Date.now() + 60e3) return tokens;
  const data = await token(tokens.accounts, { grant_type: 'refresh_token', refresh_token: tokens.refresh });
  const next = { ...tokens, access: data.access_token, expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
  await updateJson(`zoho/${tenantId}`, () => ({ sealed: seal(tenantId, next) }));
  return next;
}

async function call(tenantId, path, { query, form } = {}) {
  const tokens = await session(tenantId);
  const url = `${tokens.api}/bookings/v1/json/${path}${query ? '?' + new URLSearchParams(query) : ''}`;
  const options = { headers: { Authorization: `Zoho-oauthtoken ${tokens.access}` } };
  if (form) {
    options.method = 'POST';
    options.body = new FormData();
    for (const [key, value] of Object.entries(form)) options.body.append(key, value);
  }
  const response = await http(url, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || !data.response || data.response.status !== 'success') {
    throw new Error(`Zoho ${path} failed (${response.status})`);
  }
  return data.response.returnvalue;
}

const list = value => Array.isArray(value && value.data) ? value.data : [];

const workspaces = async tenantId => list(await call(tenantId, 'workspaces'));
const services = async (tenantId, workspaceId) => list(await call(tenantId, 'services', { query: { workspace_id: workspaceId } }));
const staffs = async (tenantId, serviceId) => list(await call(tenantId, 'staffs', { query: { service_id: serviceId } }));

async function availableSlots(tenantId, { service_id, staff_id }, isoDate, timezone) {
  const value = await call(tenantId, 'availableslots', { query: {
    service_id, staff_id, selected_date: zohoDate(isoDate), additional_fields: JSON.stringify({ timezone })
  } });
  // Zoho returns a sentence such as "Slots Not Available" when the day is full.
  return Array.isArray(value.data) ? value.data.map(to24h).filter(Boolean) : [];
}

// Returns the booking id, or null when Zoho declined (it reports success with a message instead).
async function book(tenantId, { service_id, staff_id }, { date, time, timezone, customer, notes }) {
  const value = await call(tenantId, 'appointment', { form: {
    service_id, staff_id, from_time: `${zohoDate(date)} ${time}:00`, timezone,
    customer_details: JSON.stringify(customer), notes
  } });
  return value.booking_id || null;
}

const getAppointment = (tenantId, bookingId) => call(tenantId, 'getappointment', { query: { booking_id: bookingId } });

async function cancelAppointment(tenantId, bookingId) {
  await call(tenantId, 'updateappointment', { form: { booking_id: bookingId, action: 'cancel' } });
}

const disconnect = tenantId => deleteKey(`zoho/${tenantId}`);

module.exports = {
  configured, authorizeUrl, connect, disconnect, workspaces, services, staffs, availableSlots, book,
  getAppointment, cancelAppointment, to24h, zohoDate, ACCOUNTS
};

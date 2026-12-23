// Google Calendar and Microsoft Outlook adapters. Tokens never leave encrypted Blob records.
const crypto = require('crypto');
const { readStrict, updateJson } = require('./store');
const { siteUrl } = require('./http');

const PROVIDERS = {
  google: {
    authorization: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy',
    api: 'https://www.googleapis.com/calendar/v3'
  },
  outlook: {
    authorization: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'openid email offline_access User.Read Calendars.ReadWrite',
    api: 'https://graph.microsoft.com/v1.0/me'
  }
};

const aliases = { google_calendar: 'google', microsoft_outlook: 'outlook' };
const canonical = value => aliases[value] || String(value || '');
const TIMEOUT = 4000;
const CALLBACK = { google: 'provider-oauth?provider=google', outlook: 'provider-oauth-outlook' };

function config(provider) {
  provider = canonical(provider);
  const prefix = provider === 'google' ? 'GOOGLE' : 'MICROSOFT';
  return {
    client_id: process.env[`${prefix}_OAUTH_CLIENT_ID`],
    client_secret: process.env[`${prefix}_OAUTH_CLIENT_SECRET`],
    ...PROVIDERS[provider]
  };
}
function configured(provider) {
  const c = config(provider);
  return !!(c && c.client_id && c.client_secret && process.env.TOKEN_ENCRYPTION_KEY);
}
const redirectUri = provider => `${siteUrl()}/.netlify/functions/${CALLBACK[canonical(provider)]}`;
const cipherKey = () => crypto.createHash('sha256').update(process.env.TOKEN_ENCRYPTION_KEY).digest();
const storeKey = (tenantId, provider) => `integrations/${tenantId}/${canonical(provider)}`;
const aad = (tenantId, provider) => Buffer.from(`${tenantId}:${canonical(provider)}`);

function encrypt(tenantId, provider, value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  cipher.setAAD(aad(tenantId, provider));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function decrypt(tenantId, provider, packed) {
  const raw = Buffer.from(packed, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12));
  decipher.setAAD(aad(tenantId, provider)).setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString());
}

function authorizeUrl(provider, state) {
  provider = canonical(provider);
  const c = config(provider);
  const params = {
    client_id: c.client_id,
    redirect_uri: redirectUri(provider),
    response_type: 'code',
    scope: c.scope,
    state
  };
  if (provider === 'google') {
    params.access_type = 'offline';
    params.prompt = 'consent';
  }
  return c.authorization + '?' + new URLSearchParams(params);
}

async function tokenRequest(provider, values) {
  const c = config(provider);
  const response = await fetch(c.token, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: c.client_id, client_secret: c.client_secret, ...values })
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(`Provider token failed (${response.status})`);
  return data;
}

async function connect(tenantId, provider, code) {
  provider = canonical(provider);
  const data = await tokenRequest(provider, {
    grant_type: 'authorization_code', code, redirect_uri: redirectUri(provider)
  });
  if (!data.refresh_token) throw new Error('Provider did not grant offline access');
  await updateJson(storeKey(tenantId, provider), () => ({
    sealed: encrypt(tenantId, provider, {
      ...data,
      expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000
    })
  }));
  if (provider === 'google') {
    const calendar = await api(tenantId, provider, '/calendars/primary');
    return { calendar_id: calendar.id || 'primary', label: calendar.summary || 'Google Calendar' };
  }
  const account = await api(tenantId, provider, '');
  return {
    calendar_id: account.mail || account.userPrincipalName,
    label: account.mail || account.userPrincipalName || 'Outlook Calendar'
  };
}

async function token(tenantId, provider) {
  provider = canonical(provider);
  const found = await readStrict(storeKey(tenantId, provider));
  if (!found) throw new Error('Calendar provider is not connected');
  const data = decrypt(tenantId, provider, found.data.sealed);
  if (data.expires_at > Date.now() + 60e3) return data.access_token;
  const refreshed = await tokenRequest(provider, {
    grant_type: 'refresh_token', refresh_token: data.refresh_token
  });
  const next = {
    ...data,
    ...refreshed,
    refresh_token: refreshed.refresh_token || data.refresh_token,
    expires_at: Date.now() + (Number(refreshed.expires_in) || 3600) * 1000
  };
  await updateJson(storeKey(tenantId, provider), () => ({
    sealed: encrypt(tenantId, provider, next)
  }));
  return next.access_token;
}

async function api(tenantId, provider, path, { method = 'GET', body } = {}) {
  provider = canonical(provider);
  const access = await token(tenantId, provider);
  const response = await fetch(config(provider).api + path, {
    method,
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) })
  });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Calendar provider failed (${response.status})`);
  return data;
}

function parts(date, timeZone) {
  const out = {};
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(date)) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return out;
}
function zonedInstant(day, hm, timeZone) {
  const [year, month, date] = day.split('-').map(Number);
  const [hour, minute] = hm.split(':').map(Number);
  const wanted = Date.UTC(year, month - 1, date, hour, minute);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(guess), timeZone);
    guess += wanted - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  }
  return new Date(guess);
}
function localIso(day, hm) {
  return `${day}T${hm}:00`;
}
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && aEnd > bStart;

function gridSlots(date, timezone, hours, minutes = 60) {
  const start = zonedInstant(date, hours.start, timezone);
  const end = zonedInstant(date, hours.end, timezone);
  const slots = [];
  for (let at = start; at.getTime() + minutes * 60e3 <= end; at = new Date(at.getTime() + minutes * 60e3)) {
    slots.push({
      start: at,
      end: new Date(at.getTime() + minutes * 60e3),
      label: new Intl.DateTimeFormat('en-US', {
        timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
      }).format(at)
    });
  }
  return slots;
}

async function availableSlots(tenantId, provider, settings, date) {
  provider = canonical(provider);
  const slots = gridSlots(date, settings.timezone, settings.hours, settings.minutes || 60);
  if (!slots.length) return [];
  const start = slots[0].start.toISOString();
  const end = slots.at(-1).end.toISOString();
  let busy = [];
  if (provider === 'google') {
    const id = settings.calendar_id || 'primary';
    const free = await api(tenantId, provider, '/freeBusy', {
      method: 'POST',
      body: { timeMin: start, timeMax: end, timeZone: settings.timezone, items: [{ id }] }
    });
    busy = ((free.calendars[id] && free.calendars[id].busy) || [])
      .map(x => [new Date(x.start), new Date(x.end)]);
  } else {
    const result = await api(tenantId, provider, '/calendar/getSchedule', {
      method: 'POST',
      body: {
        schedules: [settings.calendar_id],
        startTime: { dateTime: localIso(date, settings.hours.start), timeZone: settings.timezone },
        endTime: { dateTime: localIso(date, settings.hours.end), timeZone: settings.timezone },
        availabilityViewInterval: settings.minutes || 60
      }
    });
    busy = ((result.value[0] && result.value[0].scheduleItems) || [])
      .filter(x => x.status !== 'free')
      .map(x => [new Date(x.start.dateTime + 'Z'), new Date(x.end.dateTime + 'Z')]);
  }
  return slots.filter(slot => busy.every(b => !overlaps(slot.start, slot.end, b[0], b[1])))
    .map(s => s.label);
}

async function book(tenantId, provider, settings, appointment) {
  provider = canonical(provider);
  const start = zonedInstant(appointment.date, appointment.time, settings.timezone);
  const end = new Date(start.getTime() + (settings.minutes || 60) * 60e3);
  const subject = `${appointment.job || 'Service appointment'} — ${appointment.name}`;
  const description = `Trade Toolsmith booking\nPhone: ${appointment.phone}\nAddress: ${appointment.address || ''}`;
  let created;
  if (provider === 'google') {
    created = await api(tenantId, provider,
      `/calendars/${encodeURIComponent(settings.calendar_id || 'primary')}/events?sendUpdates=all`,
      {
        method: 'POST',
        body: {
          summary: subject,
          description,
          start: { dateTime: start.toISOString(), timeZone: settings.timezone },
          end: { dateTime: end.toISOString(), timeZone: settings.timezone },
          ...(appointment.email && { attendees: [{ email: appointment.email }] })
        }
      });
  } else {
    const localStart = localIso(appointment.date, appointment.time);
    const localEnd = new Date(zonedInstant(appointment.date, appointment.time, settings.timezone)
      .getTime() + (settings.minutes || 60) * 60e3);
    const endParts = parts(localEnd, settings.timezone);
    const endIso = `${endParts.year}-${String(endParts.month).padStart(2, '0')}-${String(endParts.day).padStart(2, '0')}T${String(endParts.hour).padStart(2, '0')}:${String(endParts.minute).padStart(2, '0')}:00`;
    created = await api(tenantId, provider, '/events', {
      method: 'POST',
      body: {
        subject,
        body: { contentType: 'text', content: description },
        start: { dateTime: localStart, timeZone: settings.timezone },
        end: { dateTime: endIso, timeZone: settings.timezone },
        ...(appointment.email && {
          attendees: [{ emailAddress: { address: appointment.email }, type: 'required' }]
        }),
        location: { displayName: appointment.address || '' }
      }
    });
  }
  if (!created.id) throw new Error('Calendar did not confirm the booking');
  return created.id;
}

async function getAppointment(tenantId, provider, bookingId) {
  provider = canonical(provider);
  const data = await api(tenantId, provider, provider === 'google'
    ? `/calendars/primary/events/${encodeURIComponent(bookingId)}`
    : `/events/${encodeURIComponent(bookingId)}`);
  return {
    booking_id: data.id,
    status: provider === 'google' ? data.status : (data.isCancelled ? 'cancelled' : 'upcoming')
  };
}

async function cancel(tenantId, provider, bookingId) {
  provider = canonical(provider);
  await api(tenantId, provider, provider === 'google'
    ? `/calendars/primary/events/${encodeURIComponent(bookingId)}`
    : `/events/${encodeURIComponent(bookingId)}`, { method: 'DELETE' });
}

module.exports = {
  configured, authorizeUrl, connect, availableSlots, book, getAppointment,
  cancel, canonical, zonedInstant, PROVIDERS
};

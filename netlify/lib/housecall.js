// Housecall Pro public API adapter. A customer supplies a Full-access API key for their own
// Housecall MAX account; the key is encrypted at rest and never returned by the account API.
const crypto = require('crypto');
const { readStrict, updateJson } = require('./store');
const { zonedInstant } = require('./calendar-integrations');

const API = 'https://api.housecallpro.com';
const TIMEOUT = 5000;
const key = tenantId => `integrations/${tenantId}/housecall`;

function cipherKey() {
  if (!process.env.TOKEN_ENCRYPTION_KEY) throw new Error('TOKEN_ENCRYPTION_KEY is not configured');
  return crypto.createHash('sha256').update(process.env.TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(tenantId, apiKey) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  cipher.setAAD(Buffer.from(`housecall:${tenantId}`));
  const body = Buffer.concat([cipher.update(apiKey), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
function decrypt(tenantId, packed) {
  const raw = Buffer.from(packed, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`housecall:${tenantId}`)).setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString();
}
async function credential(tenantId) {
  const found = await readStrict(key(tenantId));
  if (!found) throw new Error('Housecall Pro is not connected');
  return decrypt(tenantId, found.data.sealed);
}

async function call(tenantId, path, { method = 'GET', query, body, apiKey } = {}) {
  const secret = apiKey || await credential(tenantId);
  const url = new URL(API + path);
  for (const [name, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) value.forEach(item => url.searchParams.append(`${name}[]`, item));
    else url.searchParams.set(name, String(value));
  }
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(TIMEOUT),
    headers: { Authorization: `Token ${secret}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body && { body: JSON.stringify(body) })
  });
  const payload = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Housecall Pro failed (${response.status})`);
  return payload;
}

function rows(value) {
  if (Array.isArray(value)) return value;
  for (const name of ['data', 'items', 'customers', 'addresses', 'employees', 'services', 'job_types']) {
    if (Array.isArray(value && value[name])) return value[name];
  }
  return [];
}

async function connect(tenantId, apiKey) {
  apiKey = String(apiKey || '').trim();
  if (!/^[A-Za-z0-9_.-]{20,300}$/.test(apiKey) || /\s/.test(apiKey)) {
    throw new Error('Paste the Housecall API key only, without the word Token.');
  }
  const company = await call(tenantId, '/company', { apiKey });
  if (!company || !(company.id || company.name)) throw new Error('Housecall Pro did not return a company');
  await updateJson(key(tenantId), () => ({ sealed: encrypt(tenantId, apiKey) }));
  return { company_id: company.id, label: company.name, connected_at: new Date().toISOString() };
}

async function options(tenantId, kind) {
  if (kind === 'employees') return rows(await call(tenantId, '/employees', { query: { page_size: 100 } }));
  if (kind === 'services') return rows(await call(tenantId, '/api/price_book/services', { query: { page_size: 100 } }));
  if (kind === 'job_types') return rows(await call(tenantId, '/job_fields/job_types'));
  const company = await call(tenantId, '/company');
  return company.locations || [];
}

async function select(tenantId, settings) {
  const services = await options(tenantId, 'services');
  const employees = await options(tenantId, 'employees');
  const jobTypes = await options(tenantId, 'job_types');
  const service = services.find(item => item.id === settings.service_id);
  const employee = employees.find(item => item.id === settings.employee_id);
  const jobType = jobTypes.find(item => item.id === settings.job_type_id);
  if (!service || !employee || !jobType) return null;
  return {
    provider: 'housecall',
    service_id: String(service.id),
    service_name: service.name,
    employee_id: String(employee.id),
    employee_name: [employee.first_name, employee.last_name].filter(Boolean).join(' ') || employee.name,
    job_type_id: String(jobType.id),
    job_type_name: jobType.name,
    duration: Number(service.duration) || Number(settings.minutes) || 60,
    connected_at: settings.connected_at,
    validated_at: new Date().toISOString()
  };
}

function windowStart(value) {
  return value.start_time || value.start_at || value.scheduled_start || value.start || value.from;
}
function localTime(value, timezone) {
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(instant);
}
async function availableSlots(tenantId, cfg, date) {
  const response = await call(tenantId, '/company/schedule_availability/booking_windows', {
    query: {
      start_date: `${date}T00:00:00`,
      show_for_days: 1,
      service_id: cfg.service_id,
      service_duration: cfg.duration || cfg.minutes,
      employee_ids: cfg.employee_id ? [cfg.employee_id] : []
    }
  });
  const candidates = rows(response);
  const nested = response.booking_windows || response.windows || response.bookable_windows;
  const windows = Array.isArray(nested) ? nested : candidates;
  return windows.map(windowStart).filter(Boolean)
    .map(value => localTime(value, cfg.timezone)).filter(Boolean);
}

function splitAddress(address) {
  const match = /^(.*?),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i.exec(String(address || '').trim());
  return match ? { street: match[1], city: match[2], state: match[3].toUpperCase(), zip: match[4], country: 'US' } : null;
}

async function customerForBooking(tenantId, booking) {
  const digits = String(booking.phone).replace(/\D/g, '').slice(-10);
  const found = rows(await call(tenantId, '/customers', { query: { q: digits, page_size: 100 } }));
  const customer = found.find(item => {
    const phones = [item.mobile_number, item.home_number, item.work_number]
      .map(number => String(number || '').replace(/\D/g, '').slice(-10));
    return phones.includes(digits);
  });
  if (customer) {
    const address = (customer.addresses || []).find(item =>
      !booking.address || String(item.street || '').toLowerCase() === String(booking.address_parts.street).toLowerCase());
    if (address) return { customer_id: customer.id, address_id: address.id };
  }
  const names = String(booking.name).trim().split(/\s+/);
  const created = await call(tenantId, '/customers', {
    method: 'POST',
    body: {
      first_name: names.shift() || 'AI',
      last_name: names.join(' '),
      ...(booking.email && { email: booking.email }),
      mobile_number: digits,
      notifications_enabled: false,
      notes: 'Created by Trade Toolsmith AI receptionist',
      addresses: [booking.address_parts]
    }
  });
  const address = created && (created.addresses || [])[0];
  if (!(created && created.id && address && address.id)) throw new Error('Housecall customer was not created');
  return { customer_id: created.id, address_id: address.id };
}

async function book(tenantId, cfg, appointment) {
  const address = appointment.address_parts || splitAddress(appointment.address);
  if (!address) throw new Error('Housecall requires a street, city, state and ZIP code');
  const party = await customerForBooking(tenantId, { ...appointment, address_parts: address });
  const start = zonedInstant(appointment.date, appointment.time, cfg.timezone);
  const end = new Date(start.getTime() + cfg.duration * 60e3);
  const localEnd = new Intl.DateTimeFormat('en-US', {
    timeZone: cfg.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(end);
  const p = Object.fromEntries(localEnd.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  const result = await call(tenantId, '/jobs', {
    method: 'POST',
    body: {
      ...party,
      schedule: {
        scheduled_start: `${appointment.date}T${appointment.time}:00`,
        scheduled_end: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00`,
        arrival_window: cfg.duration
      },
      assigned_employee_ids: [cfg.employee_id],
      job_fields: { job_type_id: cfg.job_type_id },
      notes: `${appointment.job || 'Service request'} — ${appointment.name} (${appointment.phone}). Booked by Trade Toolsmith.`,
      tags: ['Trade Toolsmith']
    }
  });
  if (!result.id) throw new Error('Housecall Pro did not return a job id');
  return result.id;
}

async function getAppointment(tenantId, bookingId) {
  const job = await call(tenantId, `/jobs/${encodeURIComponent(bookingId)}`);
  if (!job.schedule || !(job.schedule.scheduled_start || job.schedule.start_time)) {
    throw new Error('Housecall Pro did not confirm a schedule');
  }
  return {
    booking_id: job.id,
    status: /canceled|cancelled/.test(String(job.work_status || '')) ? 'cancelled' : 'upcoming'
  };
}
async function cancel() {
  throw new Error('Housecall Pro Public API does not expose a supported job cancellation mutation');
}

module.exports = { connect, options, select, availableSlots, book, getAppointment, cancel };

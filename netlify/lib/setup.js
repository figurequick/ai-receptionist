// Setup wizard fields. Partial saves are allowed; submission requires every required field.
const TIMEZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
const INDUSTRIES = ['plumbing', 'hvac', 'plumbing and hvac'];

const clean = value => String(value == null ? '' : value).replace(/[\u0000-\u0008\u000b-\u001f\u007f{}<>]/g, ' ').trim();

function usPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  // 900 and 976 style premium numbers are never valid destinations.
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) && !/^(900|976)/.test(digits) ? '+1' + digits : null;
}

const text = (min, max) => value => value.length >= min && value.length <= max ? value : null;
const oneOf = list => value => list.includes(value) ? value : null;
const email = value => /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(value) && value.length <= 254 ? value : null;
const httpsUrl = max => value => {
  if (value.length > max || /\s/.test(value)) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !!u.hostname ? u.href : null;
  } catch {
    return null;
  }
};

const FIELDS = {
  business_name: { check: text(2, 80), required: true },
  industry: { check: oneOf(INDUSTRIES), required: true },
  city: { check: text(2, 60), required: true },
  owner_first_name: { check: text(1, 40), required: true },
  owner_email: { check: email, required: true },
  owner_phone: { check: usPhone, required: true },
  business_phone: { check: usPhone, required: true },
  area_code: { check: v => /^[2-9]\d{2}$/.test(v) && !/^(900|976)$/.test(v) ? v : null, required: true },
  transfer_number: { check: usPhone, required: true },
  services: { check: text(3, 600), required: false },
  service_area: { check: text(2, 300), required: false },
  business_hours: { check: text(2, 300), required: false },
  timezone: { check: oneOf(TIMEZONES), required: true },
  emergency_instructions: { check: text(2, 600), required: true },
  faqs: { check: text(0, 1500), required: false },
  google_review_link: { check: httpsUrl(300), required: false },
  solo_alert_only: { check: v => (v === true || v === 'true' || v === '1' || v === 'on') ? true : (v === false || v === 'false' || v === '0' ? false : null), required: false },
  use_dedicated_number: { check: v => (v === true || v === 'true' || v === '1' || v === 'on') ? true : (v === false || v === 'false' || v === '0' ? false : null), required: false },
  detected_carrier: { check: text(1, 80), required: false },
  detected_line_type: { check: text(1, 40), required: false }
};

function validate(input) {
  const values = {};
  const errors = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    if (!(name in (input || {}))) continue;
    const rawIn = input[name];
    if ((name === 'solo_alert_only' || name === 'use_dedicated_number') && typeof rawIn === 'boolean') { values[name] = rawIn; continue; }
    const raw = clean(rawIn);
    if (!raw) { values[name] = (name === 'solo_alert_only' || name === 'use_dedicated_number') ? false : ''; continue; }
    const value = field.check(raw);
    if (value === null) errors[name] = 'Please check this field.';
    else values[name] = value;
  }
  return { values, errors };
}

const missing = data => Object.keys(FIELDS).filter(name => FIELDS[name].required && !(name === 'transfer_number' && data && data.solo_alert_only === true) && !(name === 'business_phone' && data && data.use_dedicated_number === true) && !(data && data[name]));

module.exports = { FIELDS, TIMEZONES, INDUSTRIES, validate, missing, usPhone };

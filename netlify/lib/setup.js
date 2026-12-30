// Setup wizard fields. Partial saves are allowed; submission requires every required field.
const TIMEZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix',
  'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
// Every trade with a marketed page on the site (site/<trade>.html), plus the
// original plumbing/HVAC values kept exactly so existing shops never break.
const INDUSTRIES = ['plumbing', 'hvac', 'plumbing and hvac',
  'appliance repair', 'cleaning', 'concrete', 'electrical', 'fencing',
  'flooring', 'garage door', 'gutters', 'handyman', 'junk removal',
  'lawn care', 'moving', 'painting', 'pest control', 'pool service',
  'pressure washing', 'remodeling', 'roofing', 'tree service', 'windows',
  'other home service'];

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
  use_dedicated_number: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  solo_alert_only: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  detected_carrier: { check: text(0, 80), required: false },
  detected_line_type: { check: text(0, 40), required: false },
  carrier_override: { check: oneOf(['verizon', 'att_wireless', 'att_phone', 'tmobile', 'ringcentral', 'grasshopper', 'openphone', 'vonage', 'voip', 'unknown']), required: false },
  ring_seconds: { check: v => ['10', '15', '20', '25', '30'].includes(String(v)) ? String(v) : null, required: false },
  website: { check: v => /^https?:\/\/[^\s"'<>]{3,200}$/i.test(v) ? v : null, required: false },
  google_review_link: { check: v => /^https:\/\/[^\s"'<>]{3,300}$/i.test(v) ? v : null, required: false },
  greeting_style: { check: oneOf(['standard', 'after_hours', 'direct']), required: false },
  custom_greeting: { check: text(0, 260), required: false },
  personality_tone: { check: oneOf(['warm', 'direct', 'calm']), required: false },
  voice_choice: { check: oneOf(['cleo', 'marcus', 'sarah']), required: false },
  quick_start_auto_live: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  service_area_zips: { check: v => { const z=v.split(/[\s,]+/).filter(Boolean); return z.length<=60 && z.every(x=>/^\d{5}$/.test(x)) ? [...new Set(z)].join(', ') : null; }, required: false },
  spam_level: { check: oneOf(['low','standard','strict']), required: false },
  recording_enabled: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  recording_notice: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  language_preference: { check: oneOf(['en','es','en_es']), required: false },
  booking_link: { check: v => /^https:\/\/[^\s"'<>]{3,300}$/i.test(v) ? v : null, required: false },
  // Customer texting is on for self-serve shops unless the owner turns it off
  // here. Turning it on never texts anyone by itself: every customer text
  // still needs that customer's own consent first (see retell-webhook).
  customer_sms_enabled: { check: v => v === true || v === 'true' || v === 'on' || v === '1', required: false, boolean: true },
  // Optional "send my leads to my other software" address (backend only for
  // now, no setup-screen field). HTTPS only; the secret, if set, signs each
  // lead so the receiving software can prove it came from us.
  lead_webhook_url: { check: v => /^https:\/\/[^\s"'<>]{3,300}$/i.test(v) ? v : null, required: false },
  lead_webhook_secret: { check: text(8, 200), required: false },
  notification_email: { check: email, required: false },
  lead_email: { check: email, required: false },
  integration_request: { check: text(0, 120), required: false },
  notification_phone: { check: usPhone, required: false }
};

function validate(input) {
  const values = {};
  const errors = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    if (!(name in (input || {}))) continue;
    if (field.boolean) {
      const rawBool = input[name];
      values[name] = rawBool === true || rawBool === 'true' || rawBool === 'on' || rawBool === '1' || rawBool === 1;
      continue;
    }
    const raw = clean(input[name]);
    if (!raw) { values[name] = ''; continue; }
    const value = field.check(raw);
    if (value === null) errors[name] = 'Please check this field.';
    else values[name] = value;
  }
  return { values, errors };
}

const missing = data => Object.keys(FIELDS).filter(name => {
  if (!FIELDS[name].required) return false;
  if (name === 'business_phone' && data && data.use_dedicated_number === true) return false;
  if (name === 'transfer_number' && data && data.solo_alert_only === true) return false;
  return !(data && data[name]);
});

module.exports = { FIELDS, TIMEZONES, INDUSTRIES, validate, missing, usPhone };

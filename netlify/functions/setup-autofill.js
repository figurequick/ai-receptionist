// Authenticated helper for setup wizard autofill:
// - lookup_phone: Twilio Lookup v2 (line_type_intelligence) to detect carrier & line type
// - search_places: Google Places API (New) when GOOGLE_PLACES_API_KEY is configured
// - scrape_website: SSRF-safe public website fetch to pre-draft services, service area, hours & FAQs
const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const setup = require('../lib/setup');
const enrich = require('../lib/enrich');
const carrier = require('../lib/carrier');

const MAX_SCRAPE_BYTES = 256 * 1024;
const SCRAPE_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

const INDUSTRY_TYPES = {
  plumber: 'plumbing',
  hvac_contractor: 'hvac',
  air_conditioning_contractor: 'hvac',
  heating_contractor: 'hvac',
  electrician: 'electrical',
  roofing_contractor: 'roofing',
  general_contractor: 'remodeling',
  painter: 'painting',
  moving_company: 'moving',
  house_cleaning_service: 'cleaning',
  pest_control_service: 'pest control',
  lawn_care_service: 'lawn care',
  landscaping_service: 'lawn care',
  tree_service: 'tree service',
  pool_cleaning_service: 'pool service',
  garage_door_supplier: 'garage door',
  appliance_repair_service: 'appliance repair',
  flooring_contractor: 'flooring',
  fencing_contractor: 'fencing',
  concrete_contractor: 'concrete',
  handyman_service: 'handyman',
  junk_removal_service: 'junk removal',
  pressure_washing_service: 'pressure washing',
  gutter_cleaning_service: 'gutters',
  window_installation_service: 'windows'
};

// Plain words in the shop name, checked only when Google gives no clear type.
const INDUSTRY_NAME_HINTS = [
  [/\b(roof|roofing)\b/i, 'roofing'],
  [/\b(electric|electrical)\b/i, 'electrical'],
  [/\b(pest|exterminat)/i, 'pest control'],
  [/\b(lawn|landscape|landscaping)\b/i, 'lawn care'],
  [/\b(tree)\b/i, 'tree service'],
  [/\b(pool)\b/i, 'pool service'],
  [/\b(garage door)\b/i, 'garage door'],
  [/\b(appliance)\b/i, 'appliance repair'],
  [/\b(floor|flooring)\b/i, 'flooring'],
  [/\b(fence|fencing)\b/i, 'fencing'],
  [/\b(concrete)\b/i, 'concrete'],
  [/\b(handyman)\b/i, 'handyman'],
  [/\b(junk)\b/i, 'junk removal'],
  [/\b(pressure wash|power wash)/i, 'pressure washing'],
  [/\b(gutter)/i, 'gutters'],
  [/\b(window)/i, 'windows'],
  [/\b(paint|painting)\b/i, 'painting'],
  [/\b(moving|movers)\b/i, 'moving'],
  [/\b(cleaning|maid)\b/i, 'cleaning'],
  [/\b(remodel)/i, 'remodeling']
];

function inferIndustry(place) {
  const primary = String(place.primaryType || '').toLowerCase();
  if (INDUSTRY_TYPES[primary]) return INDUSTRY_TYPES[primary];
  const types = Array.isArray(place.types) ? place.types.map(t => String(t).toLowerCase()) : [];
  for (const t of types) if (INDUSTRY_TYPES[t]) return INDUSTRY_TYPES[t];
  const name = (place.displayName && place.displayName.text) || '';
  const hasPlumb = types.includes('plumber') || /plumb/i.test(name);
  const hasHvac = types.some(t => /hvac|air_condition|heating/.test(t)) || /\b(hvac|air|heat|cooling|ac)\b/i.test(name);
  if (hasPlumb && hasHvac) return 'plumbing and hvac';
  if (hasPlumb) return 'plumbing';
  if (hasHvac) return 'hvac';
  for (const [pattern, industry] of INDUSTRY_NAME_HINTS) {
    if (pattern.test(name)) return industry;
  }
  return '';
}

function extractCity(place) {
  const comps = Array.isArray(place.addressComponents) ? place.addressComponents : [];
  const locality = comps.find(c => Array.isArray(c.types) && c.types.includes('locality'));
  const state = comps.find(c => Array.isArray(c.types) && c.types.includes('administrative_area_level_1'));
  if (locality && locality.longText) {
    return state && state.shortText ? `${locality.longText}, ${state.shortText}` : locality.longText;
  }
  const parts = String(place.formattedAddress || '').split(',').map(s => s.trim()).filter(Boolean);
  if (parts.length >= 3) return `${parts[1]}, ${parts[2].split(' ')[0]}`;
  return parts[0] || '';
}

function cleanPlace(place) {
  const name = place.displayName && place.displayName.text ? String(place.displayName.text).trim().slice(0, 80) : '';
  const phone = setup.usPhone(place.nationalPhoneNumber || place.internationalPhoneNumber || '');
  const d10 = carrier.digits10(phone);
  const placeId = String(place.id || '').trim();
  const reviewLink = placeId ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}` : '';
  const hours = place.regularOpeningHours && Array.isArray(place.regularOpeningHours.weekdayDescriptions)
    ? place.regularOpeningHours.weekdayDescriptions.join('; ').slice(0, 300)
    : '';
  return {
    place_id: placeId,
    business_name: name,
    city: extractCity(place).slice(0, 60),
    business_phone: phone || '',
    area_code: d10 ? d10.slice(0, 3) : '',
    industry: inferIndustry(place),
    business_hours: hours,
    google_review_link: reviewLink,
    website: String(place.websiteUri || '').trim().slice(0, 200)
  };
}

function isPrivateIp(address) {
  const ip = String(address || '').toLowerCase();
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80') || ip.startsWith('ff')) return true;
    if (ip.startsWith('::ffff:')) return isPrivateIp(ip.slice(7));
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl, lookupImpl = dns.lookup) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); } catch (e) { return null; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (net.isIP(host)) {
    if (isPrivateIp(host)) return null;
    return parsed;
  }
  try {
    const records = await lookupImpl(host, { all: true });
    if (!Array.isArray(records) || !records.length) return null;
    if (records.some(rec => isPrivateIp(rec.address))) return null;
  } catch (e) {
    return null;
  }
  return parsed;
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg|iframe)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&rsquo;|&lsquo;/gi, "'")
    .replace(/&lt;|&gt;/gi, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

const SERVICE_KEYWORDS = [
  'drain cleaning', 'leak repair', 'water heater', 'tankless water heater',
  'sewer repair', 'sewer line', 'hydro jetting', 'pipe repair', 'repiping',
  'toilet repair', 'faucet repair', 'garbage disposal', 'sump pump', 'gas line',
  'slab leak', 'ac repair', 'air conditioning repair', 'ac installation',
  'heating repair', 'furnace repair', 'heat pump', 'duct cleaning',
  'ductwork', 'hvac maintenance', 'tune-up', 'thermostat', 'indoor air quality',
  'mini-split', 'boiler repair', 'plumbing repair', 'emergency plumbing',
  'emergency hvac', 'commercial plumbing', 'commercial hvac',
  'roof repair', 'roof replacement', 'shingle roofing', 'metal roofing',
  'storm damage repair', 'electrical repair', 'panel upgrade', 'lighting installation',
  'ceiling fan', 'generator installation', 'pest control', 'termite treatment',
  'lawn care', 'lawn mowing', 'landscaping', 'tree removal', 'tree trimming',
  'pool cleaning', 'pool repair', 'garage door repair', 'garage door installation',
  'appliance repair', 'refrigerator repair', 'washer repair', 'flooring installation',
  'hardwood flooring', 'fence installation', 'fence repair', 'concrete driveway',
  'concrete patio', 'handyman services', 'junk removal', 'pressure washing',
  'power washing', 'gutter cleaning', 'gutter installation', 'window replacement',
  'window installation', 'interior painting', 'exterior painting', 'house painting',
  'moving services', 'packing services', 'house cleaning', 'deep cleaning',
  'kitchen remodeling', 'bathroom remodeling', 'home remodeling'
];

function extractWebsiteSignals(html, sourceUrl) {
  const titleMatch = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? htmlToText(titleMatch[1]).slice(0, 80) : '';
  const text = htmlToText(html);
  const lower = text.toLowerCase();

  const matchedServices = SERVICE_KEYWORDS.filter(kw => lower.includes(kw)).slice(0, 12);
  const services = matchedServices.join(', ').slice(0, 600);

  const areaMatch = text.match(/(?:serving|service area(?:s)?|proudly serving|covering)\s+([^\n.]{4,160})/i);
  const serviceArea = areaMatch ? areaMatch[1].replace(/\s+/g, ' ').trim().slice(0, 300) : '';

  const hoursMatch = text.match(/(?:hours|open)\s*[:\-]?\s*((?:mon(?:day)?|tue|wed|thu|fri|sat|sun)[^\n]{4,140})/i);
  const businessHours = hoursMatch ? hoursMatch[1].replace(/\s+/g, ' ').trim().slice(0, 300) : '';

  const lines = text.split('\n').map(l => l.trim()).filter(l => l.length >= 12 && l.length <= 220);
  const faqLines = [];
  for (let i = 0; i < lines.length && faqLines.length < 4; i++) {
    if (lines[i].endsWith('?') && i + 1 < lines.length && !lines[i + 1].endsWith('?')) {
      faqLines.push(`Q: ${lines[i]} A: ${lines[i + 1]}`);
    }
  }
  const faqs = faqLines.join(' ').slice(0, 1500);

  const emergencyLine = lines.find(l => /\b(emergency|same[- ]day|after[- ]hours|urgent)\b/i.test(l) && l.length <= 200) || '';
  const phoneMatch = text.match(/(?:\+?1[\s.-]?)?\(?[2-9]\d{2}\)?[\s.-]?[2-9]\d{2}[\s.-]?\d{4}/);
  const phone = phoneMatch ? (setup.usPhone(phoneMatch[0]) || '') : '';

  return {
    source_url: sourceUrl,
    title,
    services,
    service_area: serviceArea,
    business_hours: businessHours,
    faqs,
    emergency_hint: emergencyLine.slice(0, 300),
    business_phone: phone
  };
}

async function readBoundedText(response, maxBytes = MAX_SCRAPE_BYTES) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const txt = await response.text();
    return txt.slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, maxBytes - total);
      chunks.push(Buffer.from(chunk));
      total += chunk.byteLength;
      if (total >= maxBytes) break;
    }
  } finally {
    try { await reader.cancel(); } catch (e) {}
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleLookupPhone(tenant, body) {
  const phone = setup.usPhone(body.phone);
  if (!phone) return { code: 400, body: { ok: false, error: 'invalid_phone' } };
  const d10 = carrier.digits10(phone);
  const info = await enrich.lookupPhone(phone);
  if (!info) {
    return { code: 200, body: { ok: true, detected: false, phone, area_code: d10.slice(0, 3), provider: 'unknown' } };
  }
  const desc = carrier.describeCarrier(info.carrier, info.lineType, tenant.provisioning.number || '');
  await tenants.update(tenant.id, t => {
    if (desc.carrier) t.setup.data.detected_carrier = desc.carrier.slice(0, 80);
    if (desc.line_type) t.setup.data.detected_line_type = desc.line_type.slice(0, 40);
    return t;
  });
  return {
    code: 200,
    body: {
      ok: true,
      detected: true,
      phone: info.e164 || phone,
      area_code: d10.slice(0, 3),
      carrier: desc.carrier,
      line_type: desc.line_type,
      provider: desc.provider,
      label: desc.label,
      primary: desc.primary,
      primary_tel: desc.primary_tel,
      undo: desc.undo,
      portal_url: desc.portal_url,
      supports_ring_delay: desc.supports_ring_delay,
      codes: desc.codes,
      note: desc.note
    }
  };
}

async function handleSearchPlaces(body) {
  const query = String(body.query || '').trim().slice(0, 120);
  if (query.length < 2) return { code: 400, body: { ok: false, error: 'query_too_short' } };
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey) return { code: 200, body: { ok: true, configured: false, places: [] } };
  const r = await http.fetchWithTimeout('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.nationalPhoneNumber,places.internationalPhoneNumber,places.primaryType,places.types,places.regularOpeningHours.weekdayDescriptions,places.websiteUri'
    },
    body: JSON.stringify({ textQuery: query, pageSize: 5, regionCode: 'US' })
  }, 6000);
  if (!r.ok) return { code: 200, body: { ok: false, configured: true, error: 'places_unavailable', places: [] } };
  const data = await r.json();
  const places = Array.isArray(data.places) ? data.places.map(cleanPlace).filter(p => p.business_name) : [];
  return { code: 200, body: { ok: true, configured: true, places } };
}

async function handleScrapeWebsite(body, { fetchImpl = globalThis.fetch, lookupImpl = dns.lookup } = {}) {
  let current = await assertSafePublicUrl(body.url, lookupImpl);
  if (!current) return { code: 400, body: { ok: false, error: 'invalid_url' } };

  let response = null;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    response = await http.fetchWithTimeout(current.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'TradeToolsmithSetupBot/1.0 (+https://tradetoolsmith.com)',
        Accept: 'text/html,application/xhtml+xml'
      }
    }, SCRAPE_TIMEOUT_MS, fetchImpl);
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers && response.headers.get && response.headers.get('location');
      if (!loc || hops === MAX_REDIRECTS) return { code: 200, body: { ok: false, error: 'too_many_redirects' } };
      let nextUrl;
      try { nextUrl = new URL(loc, current).toString(); } catch (e) { return { code: 400, body: { ok: false, error: 'invalid_redirect' } }; }
      current = await assertSafePublicUrl(nextUrl, lookupImpl);
      if (!current) return { code: 400, body: { ok: false, error: 'blocked_redirect' } };
      continue;
    }
    break;
  }

  if (!response || !response.ok) return { code: 200, body: { ok: false, error: 'website_unreachable' } };
  const contentType = String((response.headers && response.headers.get && response.headers.get('content-type')) || '').toLowerCase();
  if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
    return { code: 200, body: { ok: false, error: 'unsupported_content_type' } };
  }
  const html = await readBoundedText(response, MAX_SCRAPE_BYTES);
  const draft = extractWebsiteSignals(html, current.toString());
  return { code: 200, body: { ok: true, draft } };
}

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
  const body = http.parsePost(event);
  if (!body) return http.json(400, { error: 'bad_request' });

  // Read-only, IP-rate-limited preview actions allowed before sign-in to pre-fill shop setup
  if (body.action === 'preview_places' || body.action === 'preview_website') {
    if (!await session.rateLimit('setup-preview-ip', http.clientIp(event), 10, 60e3)) {
      return http.json(429, { ok: false, error: 'slow_down' });
    }
    try {
      const result = body.action === 'preview_places'
        ? await handleSearchPlaces(body)
        : await handleScrapeWebsite(body);
      return http.json(result.code, result.body);
    } catch (error) {
      console.error('setup-autofill preview failed', error.message);
      return http.json(502, { ok: false, error: 'temporarily_unavailable' });
    }
  }

  const current = await session.getSession(event);
  const tenant = current && await tenants.get(current.tenant_id);
  if (!tenant) return http.json(401, { error: 'sign_in_required' });
  if (!await session.rateLimit('setup-autofill', tenant.id, 30, 60e3)) {
    return http.json(429, { error: 'slow_down' });
  }

  try {
    let result;
    if (body.action === 'lookup_phone') result = await handleLookupPhone(tenant, body);
    else if (body.action === 'search_places') result = await handleSearchPlaces(body);
    else if (body.action === 'scrape_website') result = await handleScrapeWebsite(body);
    else return http.json(400, { error: 'unknown_action' });
    return http.json(result.code, result.body);
  } catch (error) {
    console.error('setup-autofill failed', tenant.id, error.message);
    return http.json(502, { ok: false, error: 'temporarily_unavailable' });
  }
};

exports._internals = { isPrivateIp, assertSafePublicUrl, htmlToText, extractWebsiteSignals, handleScrapeWebsite, inferIndustry };

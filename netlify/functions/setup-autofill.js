// Authenticated helper for setup wizard autofill:
// - lookup_phone: uses existing Twilio Lookup v2 (line_type_intelligence) to detect carrier & line type
// - search_places: uses Google Places API (New) when GOOGLE_PLACES_API_KEY is configured
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const setup = require('../lib/setup');
const enrich = require('../lib/enrich');
const carrier = require('../lib/carrier');

const INDUSTRY_TYPES = {
  plumber: 'plumbing',
  hvac_contractor: 'hvac',
  air_conditioning_contractor: 'hvac',
  heating_contractor: 'hvac'
};

function inferIndustry(place) {
  const primary = String(place.primaryType || '').toLowerCase();
  if (INDUSTRY_TYPES[primary]) return INDUSTRY_TYPES[primary];
  const types = Array.isArray(place.types) ? place.types.map(t => String(t).toLowerCase()) : [];
  const hasPlumb = types.includes('plumber') || /plumb/i.test((place.displayName && place.displayName.text) || '');
  const hasHvac = types.some(t => /hvac|air_condition|heating/.test(t)) || /\b(hvac|air|heat|cooling|ac)\b/i.test((place.displayName && place.displayName.text) || '');
  if (hasPlumb && hasHvac) return 'plumbing and hvac';
  if (hasPlumb) return 'plumbing';
  if (hasHvac) return 'hvac';
  return '';
}

function extractCity(place) {
  const comps = Array.isArray(place.addressComponents) ? place.addressComponents : [];
  const locality = comps.find(c => Array.isArray(c.types) && c.types.includes('locality'));
  const state = comps.find(c => Array.isArray(c.types) && c.types.includes('administrative_area_level_1'));
  if (locality && locality.longText) {
    return state && state.shortText ? `${locality.longText}, ${state.shortText}` : locality.longText;
  }
  const formatted = String(place.formattedAddress || '');
  const parts = formatted.split(',').map(s => s.trim()).filter(Boolean);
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

async function handleLookupPhone(tenant, body) {
  const phone = setup.usPhone(body.phone);
  if (!phone) return { code: 400, body: { ok: false, error: 'invalid_phone' } };
  const d10 = carrier.digits10(phone);
  const info = await enrich.lookupPhone(phone);
  if (!info) {
    return {
      code: 200,
      body: { ok: true, detected: false, phone, area_code: d10.slice(0, 3), provider: 'unknown' }
    };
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
      label: desc.label
    }
  };
}

async function handleSearchPlaces(body) {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key) return { code: 200, body: { ok: true, configured: false, places: [] } };
  const query = String(body.query || '').trim().slice(0, 120);
  if (query.length < 3) return { code: 400, body: { ok: false, error: 'query_too_short' } };
  try {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.nationalPhoneNumber,places.websiteUri,places.regularOpeningHours.weekdayDescriptions,places.primaryType,places.types'
      },
      body: JSON.stringify({ textQuery: query, regionCode: 'US', pageSize: 5 }),
      signal: AbortSignal.timeout(6000)
    });
    if (!res.ok) return { code: 200, body: { ok: true, configured: true, places: [], unavailable: true } };
    const data = await res.json();
    const places = (Array.isArray(data.places) ? data.places : []).map(cleanPlace).filter(p => p.business_name);
    return { code: 200, body: { ok: true, configured: true, places } };
  } catch (err) {
    console.error('places lookup failed', err.message);
    return { code: 200, body: { ok: true, configured: true, places: [], unavailable: true } };
  }
}

const SERVICE_KEYWORDS = ['water heater','drain cleaning','leak repair','pipe repair','sewer','hvac','furnace','air conditioning','ac repair','heat pump','duct','thermostat','emergency','24/7','free estimate','financing','maintenance','installation','remodel','garage door','roofing','electrical','panel','generator'];
async function handleScrapeWebsite(body) {
  let url;
  try { url = new URL(String(body.url || '').trim()); } catch (e) { return { code: 400, body: { ok: false, error: 'invalid_url' } }; }
  if (!['http:','https:'].includes(url.protocol) || /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)) {
    return { code: 400, body: { ok: false, error: 'invalid_url' } };
  }
  try {
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'TradeToolsmithSetup/1.0' } });
    if (!res.ok) return { code: 200, body: { ok: true, scraped: false } };
    const html = (await res.text()).slice(0, 400000);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const lower = text.toLowerCase();
    const services = SERVICE_KEYWORDS.filter(k => lower.includes(k));
    const title = (html.match(/<title[^>]*>([^<]+)<\/title>/i) || [])[1] || '';
    return { code: 200, body: { ok: true, scraped: true, title: title.trim().slice(0, 120), services, summary: text.slice(0, 600) } };
  } catch (err) {
    return { code: 200, body: { ok: true, scraped: false } };
  }
}

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  const current = await session.getSession(event);
  const tenant = current && await tenants.get(current.tenant_id);
  if (!tenant) return http.json(401, { error: 'sign_in_required' });
  if (!await session.rateLimit('setup-autofill', tenant.id, 30, 60e3)) {
    return http.json(429, { error: 'slow_down' });
  }
  if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
  const body = http.parsePost(event);
  if (!body) return http.json(400, { error: 'bad_request' });
  try {
    if (body.action === 'lookup_phone') {
      const r = await handleLookupPhone(tenant, body);
      return http.json(r.code, r.body);
    }
    if (body.action === 'scrape_website') {
      const r = await handleScrapeWebsite(body);
      return http.json(r.code, r.body);
    }
    if (body.action === 'search_places') {
      const r = await handleSearchPlaces(body);
      return http.json(r.code, r.body);
    }
    return http.json(400, { error: 'bad_request' });
  } catch (err) {
    console.error('setup-autofill failed', err.message);
    return http.json(502, { error: 'temporarily_unavailable' });
  }
};

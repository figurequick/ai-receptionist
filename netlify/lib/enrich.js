// Lead enrichment — minimal form, maximal context. Everything here is verified data
// or explicitly labeled inference; fabrication is the one unforgivable sin.
const { fetchWithTimeout } = require('./http');

// Twilio Lookup v2: line type + carrier region. Cheap, verified, legitimate.
async function lookupPhone(phone) {
  const sid = process.env.TWILIO_ACCOUNT_SID, tok = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !tok || !phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  const e164 = digits.length === 10 ? '+1' + digits : '+' + digits;
  try {
    const r = await fetchWithTimeout(`https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=line_type_intelligence`, {
      headers: { Authorization: 'Basic ' + Buffer.from(sid + ':' + tok).toString('base64') }
    }, 5000);
    if (!r.ok) return null;
    const d = await r.json();
    const lti = d.line_type_intelligence || {};
    return {
      e164: d.phone_number || e164,
      lineType: lti.type || null,           // mobile | landline | voip — tells us if they run the business off a cell
      carrier: lti.carrier_name || null,
      valid: d.valid !== false
    };
  } catch (e) { return null; }
}

// Public-record enrichment: the business's own web presence. Uses a plain web search
// via DuckDuckGo's public HTML endpoint (no API key, low volume, respectful) and extracts
// only surface facts — the point is context for the human reviewer AND verified color
// for the document, never fabrication. Anything not found is simply absent.
async function businessContext(business, trade) {
  if (!business) return null;
  try {
    const q = encodeURIComponent(`${business} ${trade || ''} plumbing HVAC`);
    const r = await fetchWithTimeout(`https://html.duckduckgo.com/html/?q=${q}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; research-bot)' }
    }, 5000);
    if (!r.ok) return null;
    const html = await r.text();
    const results = [];
    const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    let m, n = 0;
    while ((m = re.exec(html)) && n < 3) {
      const snippet = m[3].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").trim();
      const title = m[2].replace(/&amp;/g, '&').trim();
      results.push({ title, snippet: snippet.slice(0, 300) });
      n++;
    }
    if (!results.length) return null;
    // extract review-count style signals if present in snippets
    const joined = results.map(r => r.snippet + ' ' + r.title).join(' ');
    const reviewM = joined.match(/(\d+)\s*(?:google\s*)?reviews?/i);
    const ratingM = joined.match(/(\d\.\d)\s*(?:star|out of|\/\s*5)/i);
    const yearsM = joined.match(/(?:since|est\.?|established)\s*(\d{4})/i);
    return {
      found: true,
      reviewCount: reviewM ? parseInt(reviewM[1]) : null,
      rating: ratingM ? parseFloat(ratingM[1]) : null,
      since: yearsM ? yearsM[1] : null,
      topResults: results
    };
  } catch (e) { return null; }
}

async function enrichLead(lead) {
  const [phone, biz] = await Promise.all([
    lookupPhone(lead.phone),
    businessContext(lead.business, lead.trade)
  ]);
  return { phone, business: biz };
}

module.exports = { enrichLead, lookupPhone, businessContext };

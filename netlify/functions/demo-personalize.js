const http = require('../lib/http');
const session = require('../lib/session');
const store = require('../lib/store');
const { usPhone } = require('../lib/setup');
const { PERSONAL_DEMO_TTL_MS } = require('../lib/demo-check');

const ALLOWED_TRADES = ['plumbing', 'hvac', 'plumbing_hvac'];
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 60 * 60e3;

exports.handler = async event => {
  if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
  const body = http.parsePost(event);
  if (!body) return http.json(400, { error: 'bad_request' });

  const businessName = String(body.business_name || '').trim();
  if (businessName.length < 2 || businessName.length > 60 || !/^[A-Za-z0-9 &'.,-]+$/.test(businessName)) {
    return http.json(400, { error: 'invalid_business_name' });
  }
  const trade = String(body.trade || '');
  if (!ALLOWED_TRADES.includes(trade)) return http.json(400, { error: 'invalid_trade' });
  const phone = usPhone(body.phone);
  if (!phone) return http.json(400, { error: 'invalid_phone' });
  const demoNumber = process.env.TT_DEMO_NUMBER;
  if (!demoNumber || usPhone(demoNumber) !== demoNumber) return http.json(503, { error: 'demo_unavailable' });

  try {
    if (!await session.rateLimit('personal-demo-ip', http.clientIp(event), RATE_LIMIT, RATE_WINDOW_MS)) {
      return http.json(429, { error: 'rate_limited' });
    }
    if (!await session.rateLimit('personal-demo-phone', phone, RATE_LIMIT, RATE_WINDOW_MS)) {
      return http.json(429, { error: 'rate_limited' });
    }
    const now = Date.now();
    await store.updateJson(`demo-personal/${phone}`, () => ({
      business_name: businessName,
      trade,
      expires_at: now + PERSONAL_DEMO_TTL_MS
    }), { consistency: 'strong' });
    return http.json(200, { ok: true, demo_number: demoNumber });
  } catch (error) {
    return http.json(503, { error: 'temporarily_unavailable' });
  }
};

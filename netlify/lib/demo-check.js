const CHECK_FROM = process.env.DEMO_CHECK_FROM_NUMBER || '+13183746366';
const PERSONAL_DEMO_TTL_MS = 15 * 60e3;
const { getJson } = require('./store');
const { usPhone } = require('./setup');

function isDemoCheckCall(caller, toNumber) {
  return caller === CHECK_FROM &&
    !!process.env.TT_DEMO_NUMBER &&
    toNumber === process.env.TT_DEMO_NUMBER;
}

async function personalDemoFor(caller, toNumber, now = Date.now()) {
  if (!process.env.TT_DEMO_NUMBER || toNumber !== process.env.TT_DEMO_NUMBER) return null;
  const phone = usPhone(caller);
  if (!phone) return null;
  const record = await getJson(`demo-personal/${phone}`, null, { consistency: 'strong' });
  if (!record || !Number.isFinite(Number(record.expires_at)) || Number(record.expires_at) <= now) return null;
  return record;
}

module.exports = { CHECK_FROM, PERSONAL_DEMO_TTL_MS, isDemoCheckCall, personalDemoFor };

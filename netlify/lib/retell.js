const crypto = require('crypto');

const REGISTER_TIMEOUT_MS = 2500;

async function registerPhoneCall({
  client,
  caller,
  toNumber,
  callSid,
  textOk = true,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = REGISTER_TIMEOUT_MS,
  AbortControllerImpl = globalThis.AbortController
}) {
  if (!env.RETELL_API_KEY || !env.RETELL_AGENT_ID || !fetchImpl || !AbortControllerImpl) return null;
  let timeout;
  try {
    const controller = new AbortControllerImpl();
    timeout = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetchImpl('https://api.retellai.com/v2/register-phone-call', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RETELL_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        agent_id: env.RETELL_AGENT_ID,
        from_number: caller,
        to_number: toNumber,
        direction: 'inbound',
        metadata: { client_id: client.id, call_sid: callSid },
        retell_llm_dynamic_variables: {
          business_name: client.business_name,
          trade: client.trade || 'home service',
          city: client.city || '',
          text_ok: textOk ? 'yes' : 'no'
        }
      }),
      signal: controller.signal
    });
    if (!response || !response.ok) return null;
    const data = await response.json();
    return data && typeof data.call_id === 'string' && data.call_id.trim()
      ? data.call_id.trim()
      : null;
  } catch (error) {
    return null;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function verifyWebhookSignature(rawBody, signatureHeader, apiKey, nowMs = Date.now()) {
  if (!apiKey || !signatureHeader) return false;
  const fields = {};
  for (const field of String(signatureHeader).split(',')) {
    const splitAt = field.indexOf('=');
    if (splitAt !== -1) fields[field.slice(0, splitAt).trim()] = field.slice(splitAt + 1).trim();
  }
  const timestamp = fields.v;
  const digestHex = fields.d;
  if (!timestamp || !/^\d+$/.test(timestamp) || !/^[\da-f]{64}$/i.test(digestHex || '')) return false;
  if (Math.abs(nowMs - Number(timestamp)) > 5 * 60 * 1000) return false;
  const expected = crypto.createHmac('sha256', apiKey).update(String(rawBody) + timestamp).digest();
  const received = Buffer.from(digestHex, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

module.exports = { registerPhoneCall, verifyWebhookSignature, REGISTER_TIMEOUT_MS };

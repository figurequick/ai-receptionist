const crypto = require('crypto');

const REGISTER_TIMEOUT_MS = 2500;

async function registerPhoneCall({
  client,
  caller,
  toNumber,
  callSid,
  textOk = true,
  hasCallerId = true,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = REGISTER_TIMEOUT_MS,
  AbortControllerImpl = globalThis.AbortController
}) {
  if (!env.RETELL_API_KEY || !env.RETELL_AGENT_ID || !fetchImpl || !AbortControllerImpl) return null;
  const businessName = client.business_name;
  const phoneStep = hasCallerId
    ? "You already have the caller's phone number from caller ID, so never ask for it."
    : 'CALLBACK NUMBER: this caller\'s number is hidden. Right after getting their name, ask: "What\'s the best phone number to reach you?" Read the number back digit by digit and confirm it.';
  const textStep = textOk
    ? `TEXT CONSENT: once the details are collected, ask this question word for word, in a single turn. Never shorten, paraphrase or summarize it, and never replace it with a shorter question such as "Can I text you?". If the caller interrupts before you finish, read the whole question again from the start. The question: "Can ${businessName} text you a confirmation and updates about this request? Message frequency varies, and message and data rates may apply. Reply HELP for help or STOP to opt out anytime. Our terms and privacy policy are linked in the text. Is it okay to text you, yes or no?" Only a clear yes counts. On yes say: "You're all set. You'll get a text from ${businessName} shortly." On no or anything unclear say: "No problem, the team will call you back." Never ask twice.`
    : 'TEXTING: this caller cannot receive texts. Do not ask about texting, do not offer a text, and never say a text is coming. Go straight to the close.';
  let timeout;
  try {
    const controller = new AbortControllerImpl();
    timeout = setTimeout(() => controller.abort(), timeoutMs);
    const requestBody = {
      agent_id: env.RETELL_AGENT_ID,
      from_number: caller,
      to_number: toNumber,
      direction: 'inbound',
      metadata: { client_id: client.id, call_sid: callSid },
      retell_llm_dynamic_variables: {
        business_name: client.business_name,
        trade: client.trade || 'home service',
        city: client.city || 'the area',
        text_ok: textOk ? 'yes' : 'no',
        text_step: textStep,
        phone_step: phoneStep,
        close_step: client.demo_close ? `Then say exactly: "${client.demo_close}"` : '',
        ...(client.voice_profile && {
          services: client.voice_profile.services,
          service_area: client.voice_profile.service_area,
          business_hours: `${client.voice_profile.business_hours} (${client.voice_profile.timezone})`,
          emergency_rules: client.voice_profile.emergency_instructions,
          booking_preferences: client.voice_profile.booking_preferences,
          faqs: client.voice_profile.faqs || 'none provided',
          booking_enabled: client.booking_enabled ? 'yes' : 'no',
          current_date: new Intl.DateTimeFormat('en-US', {
            timeZone: client.voice_profile.timezone, dateStyle: 'full'
          }).format(new Date())
        })
      }
    };
    if (typeof env.RETELL_AGENT_VERSION === 'string' && /^-?\d+$/.test(env.RETELL_AGENT_VERSION)) {
      requestBody.agent_version = Number(env.RETELL_AGENT_VERSION);
    }
    const response = await fetchImpl('https://api.retellai.com/v2/register-phone-call', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.RETELL_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(requestBody),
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

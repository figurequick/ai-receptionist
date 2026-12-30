const crypto = require('crypto');

const REGISTER_TIMEOUT_MS = 2500;

async function registerPhoneCall({
  client,
  caller,
  toNumber,
  callSid,
  textOk = true,
  hasCallerId = true,
  personalDemo = null,
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = REGISTER_TIMEOUT_MS,
  AbortControllerImpl = globalThis.AbortController
}) {
  if (!env.RETELL_API_KEY || !env.RETELL_AGENT_ID || !fetchImpl || !AbortControllerImpl) return null;
  const businessName = personalDemo && personalDemo.business_name || client.business_name;
  const trade = personalDemo && personalDemo.trade || client.trade || 'home service';
  const phoneStep = hasCallerId
    ? "You already have the caller's phone number from caller ID, so never ask for it."
    : 'CALLBACK NUMBER: this caller\'s number is hidden. Right after getting their name, ask: "What\'s the best phone number to reach you?" Read the number back digit by digit and confirm it.';
  const textStep = textOk
    ? `TEXT CONSENT: once the details are collected, ask this question word for word, in a single turn. Never shorten, paraphrase or summarize it, and never replace it with a shorter question such as "Can I text you?". If the caller interrupts before you finish, read the whole question again from the start. The question: "Can ${businessName} text you a confirmation and updates about this request? Message frequency varies, and message and data rates may apply. Reply HELP for help or STOP to opt out anytime. Our terms and privacy policy are linked in the text. Is it okay to text you, yes or no?" If the caller is speaking Spanish, ask this exact Spanish version instead, word for word: "¿Puede ${businessName} enviarle un mensaje de texto con la confirmación y novedades sobre esta solicitud? La frecuencia de mensajes varía y pueden aplicar tarifas de mensajes y datos. Responda HELP para ayuda o STOP para cancelar en cualquier momento. Nuestros términos y política de privacidad están enlazados en el mensaje. ¿Está bien enviarle mensajes de texto, sí o no?" Only a clear yes (or a clear sí) counts. On yes say: "You're all set. You'll get a text from ${businessName} shortly." On no or anything unclear say: "No problem, the team will call you back." Never ask twice.`
    : 'TEXTING: this caller cannot receive texts. Do not ask about texting, do not offer a text, and never say a text is coming. Go straight to the close.';
  // Spanish, plainly: this is prompt-level parity. The assistant is told to
  // run the whole call in Spanish when the shop chose Spanish or the caller
  // speaks Spanish. The phone voice itself is still the same voice and the
  // agent is still set to English in Retell, so this is not a separate
  // Spanish voice and has not been proven on a live Spanish call.
  const langPref = String((client.voice_profile && client.voice_profile.language_preference) || client.language_preference || 'en');
  const languageStep = langPref === 'es'
    ? 'LANGUAGE: this shop chose Spanish. Speak Spanish for the whole call, including the greeting, every question, the emergency lines and the close. Only switch to English if the caller asks for English.'
    : langPref === 'en_es'
      ? 'LANGUAGE: match the caller. If the caller speaks Spanish, run the whole call in Spanish, including every question, the emergency lines and the close. If the caller speaks English, run the call in English. Never mix languages in one turn.'
      : 'LANGUAGE: speak English, unless the caller speaks Spanish. If the caller speaks Spanish, switch and run the rest of the call in Spanish, including every question, the emergency lines and the close. Never mix languages in one turn.';
  const recordingLine = ((client.voice_profile && client.voice_profile.recording_notice === false) || client.recording_notice === false)
    ? '' : 'This call is recorded.';
  const profile = (client && client.voice_profile && typeof client.voice_profile === 'object') ? client.voice_profile : {};
  const clip = (val, max) => String(val == null ? '' : val).replace(/\s+/g, ' ').trim().slice(0, max);
  const bookingLink = client && client.booking_enabled === true && /^https:\/\/[^\s"'<>]+$/i.test(String(client.booking_link || ''))
    ? String(client.booking_link).trim().slice(0, 300) : '';
  let timeout;
  try {
    const controller = new AbortControllerImpl();
    timeout = setTimeout(() => controller.abort(), timeoutMs);
    const requestBody = {
      agent_id: env.RETELL_AGENT_ID,
      from_number: caller,
      to_number: toNumber,
      direction: 'inbound',
      metadata: {
        client_id: client.id,
        call_sid: callSid,
        ...(personalDemo && { personal_demo: true })
      },
      retell_llm_dynamic_variables: {
        business_name: businessName,
        trade,
        city: client.city || 'the area',
        text_ok: textOk ? 'yes' : 'no',
        text_step: textStep,
        phone_step: phoneStep,
        // The published prompt references {{close_step}}; it must always be supplied.
        services: clip(profile.services || client.services, 600),
        service_area: clip(profile.service_area || client.service_area, 300),
        business_hours: clip(profile.business_hours || client.business_hours, 300),
        timezone: clip(profile.timezone || client.timezone, 64),
        emergency_instructions: clip(profile.emergency_instructions || client.emergency_instructions, 600),
        faqs: clip(profile.faqs || client.faqs, 1500),
        booking_link: bookingLink,
        service_area_zips: clip(profile.service_area_zips || client.service_area_zips, 400),
        language_preference: clip(profile.language_preference || client.language_preference || 'en', 16),
        language_step: languageStep,
        recording_line: recordingLine,
        recording_notice: (profile.recording_notice === false || client.recording_notice === false) ? 'off' : 'on',
        close_step: client.demo_close ? `Then say exactly: "${client.demo_close}"` : ''
      }
    };
    if (/^\d+$/.test(env.RETELL_AGENT_VERSION || '')) {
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

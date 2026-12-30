const { getClientByNumber } = require('../lib/store');
const { enabled, twiml, xmlEscape, accountSidForClient } = require('../lib/twilio');
const { verifyWebhookSignature } = require('../lib/retell');
const { workerBaseUrl } = require('../lib/worker-url');

const response = (result, statusCode = 200) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ result })
});

function rawBody(event) {
  const body = typeof event.body === 'string' ? event.body : '';
  return event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

exports.transferDelayMs = 6500;

exports.handler = async event => {
  const body = rawBody(event || {});
  const headers = (event && event.headers) || {};
  const signature = headers['x-retell-signature'] || headers['X-Retell-Signature'];
  const signingKey = process.env.RETELL_API_KEY;
  if (!verifyWebhookSignature(body, signature, signingKey)) return response('transfer_failed', 401);

  try {
    const payload = JSON.parse(body);
    const call = payload && payload.call || {};
    // Why the assistant is transferring: a real emergency, or the caller
    // asked for a person / is angry / has a billing question. Older prompt
    // versions send no reason; those transfers were emergencies only.
    const args = (payload && (payload.args || payload.arguments)) || {};
    const reason = ['emergency', 'human_request', 'angry_caller', 'billing'].includes(args.reason)
      ? args.reason : 'emergency';
    const metadata = call.metadata || {};
    const callSid = metadata.call_sid;
    const toNumber = call.to_number;
    const clientId = metadata.client_id;
    if (typeof toNumber !== 'string' || !toNumber ||
      typeof clientId !== 'string' || !clientId ||
      typeof callSid !== 'string' || !/^CA[0-9a-f]{32}$/i.test(callSid) ||
      !enabled()) {
      return response('transfer_failed');
    }

    const client = await getClientByNumber(toNumber);
    const destination = client && String(client.transfer_number || client.owner_phone || '').trim();
    if (!client || client.id !== clientId || !destination) {
      // No number to transfer to: say so plainly so the assistant collects
      // the caller's details instead. The lead still saves after the call
      // and the owner is still alerted (retell-webhook).
      try { await require('../lib/metrics').incr({ transfer_failures: 1 }); } catch (metricError) {}
      return response('transfer_failed');
    }

    const actionUrl = `${workerBaseUrl(event)}/.netlify/functions/voice-ai-bridge?step=transfer-done&to=${encodeURIComponent(toNumber)}`;
    const callTwiml = twiml(
      `<Dial callerId="${xmlEscape(toNumber)}" timeout="25" action="${xmlEscape(actionUrl)}" method="POST">${xmlEscape(destination)}</Dial>`
    );
    await new Promise(resolve => setTimeout(resolve, exports.transferDelayMs));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const twilioResponse = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSidForClient(client)}/Calls/${callSid}.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({ Twiml: callTwiml }).toString(),
          signal: controller.signal
        }
      );
      const ok = !!(twilioResponse && twilioResponse.ok);
      try { await require('../lib/metrics').incr({ [`transfer_${reason}`]: 1, ...(ok ? {} : { transfer_failures: 1 }) }); } catch (metricError) {}
      return response(ok ? 'transferring' : 'transfer_failed');
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    try { await require('../lib/metrics').incr({ transfer_failures: 1 }); } catch (metricError) {}
    return response('transfer_failed');
  }
};

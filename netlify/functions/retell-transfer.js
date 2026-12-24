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
    if (!client || client.id !== clientId || !client.owner_phone ||
      !String(client.owner_phone).trim()) {
      try { await require('../lib/metrics').incr({ transfer_failures: 1 }); } catch (metricError) {}
      return response('transfer_failed');
    }

    const actionUrl = `${workerBaseUrl(event)}/.netlify/functions/voice-ai-bridge?step=transfer-done&to=${encodeURIComponent(toNumber)}`;
    const callTwiml = twiml(
      `<Dial callerId="${xmlEscape(toNumber)}" timeout="25" action="${xmlEscape(actionUrl)}" method="POST">${xmlEscape(client.transfer_number || client.owner_phone)}</Dial>`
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
      if (!ok) {
        try { await require('../lib/metrics').incr({ transfer_failures: 1 }); } catch (metricError) {}
      }
      return response(ok ? 'transferring' : 'transfer_failed');
    } finally {
      clearTimeout(timeout);
    }
  } catch (error) {
    try { await require('../lib/metrics').incr({ transfer_failures: 1 }); } catch (metricError) {}
    return response('transfer_failed');
  }
};

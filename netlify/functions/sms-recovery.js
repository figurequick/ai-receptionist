const { enabled: twilioEnabled } = require('../lib/twilio');
const { getJson, putJson, getConvo, saveConvo } = require('../lib/store');
const { alertInterrupted } = require('../lib/alerts');
const { fetchWithTimeout } = require('../lib/http');

const HOURS_2 = 2 * 60 * 60e3;
const MINUTES_5 = 5 * 60e3;
const MINUTES_3 = 3 * 60e3;
const MINUTES_2 = 2 * 60e3;

function response(counts) {
  return { statusCode: 200, body: JSON.stringify(counts) };
}

function digits(phone) {
  return String(phone || '').replace(/\D/g, '').slice(-10);
}

function handledByLegacyEntry(messages, body, sentAt) {
  const expected = String(body || '').trim();
  return messages.some((entry) => {
    if (entry.direction !== 'in' || entry.sid) return false;
    const entryBody = String(entry.body || '').trim().replace(/ \[sent photo\(s\)\]$/, '');
    const entryAt = Date.parse(entry.at || '');
    return entryBody === expected && Number.isFinite(entryAt) && Math.abs(entryAt - sentAt) <= MINUTES_2;
  });
}

async function fetchMessages(number, date) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json?To=${encodeURIComponent(number)}&DateSent%3E=${encodeURIComponent(date)}&PageSize=100`;
  const result = await fetchWithTimeout(url, { headers: { Authorization: 'Basic ' + auth } }, 8000);
  if (!result.ok) throw new Error(`Twilio messages fetch failed: ${result.status}`);
  const data = await result.json();
  return Array.isArray(data.messages) ? data.messages : [];
}

async function run(now = Date.now()) {
  const timestamp = now instanceof Date ? now.getTime() : Number(now);
  const counts = { checked: 0, recovered: 0, stalled: 0, errors: 0 };
  if (!twilioEnabled()) return response(counts);

  try {
    const beats = (await getJson('system/cron-heartbeats', {})) || {};
    beats['sms-recovery'] = new Date(timestamp).toISOString();
    await putJson('system/cron-heartbeats', beats);
  } catch (e) {
    console.error('sms recovery heartbeat failed', e && e.message);
  }

  let index;
  try {
    index = (await getJson('clients/index', {})) || {};
  } catch (e) {
    console.error('sms recovery client index failed', e && e.message);
    counts.errors++;
    return response(counts);
  }

  const ownNumbers = new Set(Object.keys(index));
  const lowerBound = timestamp - HOURS_2;
  const upperBound = timestamp - MINUTES_3;
  const queryDate = new Date(lowerBound).toISOString().slice(0, 10);

  for (const [number, clientId] of Object.entries(index)) {
    let client;
    try {
      client = await getJson('clients/' + clientId, null);
    } catch (e) {
      console.error('sms recovery client lookup failed', e && e.message);
      counts.errors++;
      continue;
    }
    if (!client) continue;

    let messages;
    try {
      messages = await fetchMessages(number, queryDate);
    } catch (e) {
      console.error('sms recovery Twilio fetch failed', e && e.message);
      counts.errors++;
      continue;
    }

    for (const message of messages) {
      const sentAt = Date.parse(message.date_sent || '');
      if (message.direction !== 'inbound' || !Number.isFinite(sentAt) || sentAt < lowerBound || sentAt > upperBound) continue;
      if (ownNumbers.has(message.from)) continue;
      if (!client.demo && client.owner_phone && digits(message.from) === digits(client.owner_phone)) continue;
      counts.checked++;

      const sid = message.sid || null;
      const body = String(message.body || '');
      const media = Number.parseInt(message.num_media || '0', 10) || 0;
      const at = new Date(sentAt).toISOString();
      try {
        let convo = await getConvo(clientId, message.from);
        if (!convo) {
          convo = {
            client_id: clientId,
            customer_phone: message.from,
            channel: 'sms',
            status: 'active',
            messages: [],
            created_at: at
          };
        }
        if (!Array.isArray(convo.messages)) convo.messages = [];

        const handled = (sid && convo.messages.some((entry) => entry.direction === 'in' && entry.sid === sid)) ||
          handledByLegacyEntry(convo.messages, body, sentAt);
        if (handled) {
          const processingAt = Date.parse((convo.processing && convo.processing.at) || '');
          if (sid && convo.processing && convo.processing.sid === sid &&
              Number.isFinite(processingAt) && timestamp - processingAt > MINUTES_5) {
            convo.interrupted = { sid, at: new Date(timestamp).toISOString(), recovered: true };
            delete convo.processing;
            await saveConvo(clientId, message.from, convo);
            counts.stalled++;
            await alertInterrupted(client, number, message.from, body, sid);
          }
          continue;
        }

        convo.messages.push({
          direction: 'in',
          body: body + (media > 0 ? ' [sent photo(s)]' : ''),
          at,
          sid,
          media,
          recovered: true
        });
        delete convo.processing;
        if (/^(stop|unsubscribe|leave me alone)\b/i.test(body.trim())) {
          convo.status = 'closed';
          await saveConvo(clientId, message.from, convo);
          counts.recovered++;
          continue;
        }

        convo.interrupted = { sid, at, recovered: true };
        await saveConvo(clientId, message.from, convo);
        counts.recovered++;
        await alertInterrupted(client, number, message.from, body, sid);
      } catch (e) {
        console.error('sms recovery message failed', e && e.message);
        counts.errors++;
      }
    }
  }

  return response(counts);
}

exports.handler = async () => run();
exports.run = run;

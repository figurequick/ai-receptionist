const API_BASE = 'https://api.twilio.com/2010-04-01';
const USAGE_ALERT_URL = `${(process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '')}/.netlify/functions/usage-alert`;
const { fetchWithTimeout } = require('./http');

function authorization() {
  const accountSid = process.env.TWILIO_ACCOUNT_SID || '';
  const authToken = process.env.TWILIO_AUTH_TOKEN || '';
  return 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');
}

async function request(url, { method = 'GET', body } = {}) {
  const headers = { Authorization: authorization() };
  const options = { method, headers };
  if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    options.body = body;
  }
  const response = await fetchWithTimeout(url, options, 15000);
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Twilio request failed (${response.status}): ${detail}`);
  }
  return response.json();
}

async function ensureUsageTrigger(subaccountSid) {
  const url = `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/Usage/Triggers.json`;
  const response = await request(url);
  const triggers = response.usage_triggers || response.triggers || [];
  if (triggers.some(trigger => trigger.callback_url === USAGE_ALERT_URL)) return;
  await request(url, {
    method: 'POST',
    body: new URLSearchParams({
      UsageCategory: 'totalprice',
      TriggerBy: 'price',
      TriggerValue: process.env.SUBACCOUNT_DAILY_USAGE_ALERT_USD || '5',
      Recurring: 'daily',
      CallbackUrl: USAGE_ALERT_URL,
      CallbackMethod: 'POST'
    }).toString()
  });
}

async function provisionContractor(
  { clientId, areaCode, nearNumber, region, existing = {}, onSubaccount },
  {
    voiceUrl = 'https://tradetoolsmith.com/.netlify/functions/twilio-voice',
    smsUrl = 'https://tradetoolsmith.com/.netlify/functions/twilio-sms',
    voiceFallbackUrl = process.env.TWILIO_VOICE_FALLBACK_URL || 'https://tt-fallback-1421-prod.twil.io/voice-fallback?voice_only=1'
  } = {}
) {
  const id = String(clientId || '');
  if (!/^[a-z0-9-]{3,40}$/.test(id) || id === 'ids' || id === 'index') {
    throw new Error('invalid client id');
  }
  if (!/^\d{3}$/.test(String(areaCode || ''))) throw new Error('invalid area code');
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    throw new Error('Twilio main-account credentials are not configured');
  }

  const updateNumber = async (subSid, numberSid) => request(
    `${API_BASE}/Accounts/${encodeURIComponent(subSid)}/IncomingPhoneNumbers/${encodeURIComponent(numberSid)}.json`,
    {
      method: 'POST',
      body: new URLSearchParams({
        VoiceUrl: voiceUrl,
        VoiceMethod: 'POST',
        SmsUrl: smsUrl,
        SmsMethod: 'POST',
        VoiceFallbackUrl: voiceFallbackUrl,
        VoiceFallbackMethod: 'POST'
      }).toString()
    }
  );

  const mainAccountSid = process.env.TWILIO_ACCOUNT_SID;
  let subaccountSid = existing.twilio_subaccount_sid;
  let reusedSubaccount = !!subaccountSid;
  if (subaccountSid) {
    const account = await request(`${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}.json`);
    if (account.owner_account_sid !== mainAccountSid || account.status !== 'active' ||
        (account.friendly_name && account.friendly_name !== `tt-${clientId}`)) {
      throw new Error('existing subaccount must be active, tenant-specific, and owned by the main account');
    }
  } else {
    const accountQuery = new URLSearchParams({ FriendlyName: `tt-${clientId}`, Status: 'active' });
    const accounts = await request(`${API_BASE}/Accounts.json?${accountQuery.toString()}`);
    const orphan = (accounts.accounts || []).find(account => account.owner_account_sid === mainAccountSid);
    if (orphan) {
      subaccountSid = orphan.sid;
      reusedSubaccount = true;
    } else {
      const account = await request(`${API_BASE}/Accounts.json`, {
        method: 'POST',
        body: new URLSearchParams({ FriendlyName: `tt-${clientId}` }).toString()
      });
      subaccountSid = account.sid;
    }
    if (!subaccountSid) throw new Error('Twilio did not return a subaccount SID');
    await onSubaccount?.(subaccountSid);
  }

  await ensureUsageTrigger(subaccountSid);

  if (existing.twilio_number && existing.twilio_number_sid) {
    await updateNumber(subaccountSid, existing.twilio_number_sid);
    return {
      subaccountSid,
      numberSid: existing.twilio_number_sid,
      number: existing.twilio_number
    };
  }

  if (reusedSubaccount) {
    const owned = await request(
      `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/IncomingPhoneNumbers.json?PageSize=1`
    );
    const number = (owned.incoming_phone_numbers || [])[0];
    if (number && number.sid && number.phone_number) {
      await updateNumber(subaccountSid, number.sid);
      return { subaccountSid, numberSid: number.sid, number: number.phone_number };
    }
  }

  const query = new URLSearchParams({
    AreaCode: areaCode,
    VoiceEnabled: 'true',
    PageSize: '5'
  });
  let available = await request(
    `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/AvailablePhoneNumbers/US/Local.json?${query.toString()}`
  );
  let numbers = available.available_phone_numbers || [];
  if (!numbers.length && nearNumber) {
    for (const distance of ['50', '100']) {
      const nearQuery = new URLSearchParams({
        NearNumber: nearNumber,
        Distance: distance,
        VoiceEnabled: 'true',
        PageSize: '5'
      });
      available = await request(
        `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/AvailablePhoneNumbers/US/Local.json?${nearQuery.toString()}`
      );
      numbers = available.available_phone_numbers || [];
      if (numbers.length) break;
    }
  }
  if (!numbers.length && ((region && /^[A-Z]{2}$/.test(region)) || process.env.PROVISION_REGION_FALLBACK === 'true')) {
    const fallbackQuery = new URLSearchParams({
      ...(region && /^[A-Z]{2}$/.test(region) ? { InRegion: region } : {}),
      VoiceEnabled: 'true',
      PageSize: '5'
    });
    available = await request(
      `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/AvailablePhoneNumbers/US/Local.json?${fallbackQuery.toString()}`
    );
    numbers = available.available_phone_numbers || [];
  }
  if (!numbers.length) throw new Error('no local numbers available in area code ' + areaCode);

  const bought = await request(`${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/IncomingPhoneNumbers.json`, {
    method: 'POST',
    body: new URLSearchParams({
      PhoneNumber: numbers[0].phone_number,
      VoiceUrl: voiceUrl,
      VoiceMethod: 'POST',
      SmsUrl: smsUrl,
      SmsMethod: 'POST',
      VoiceFallbackUrl: voiceFallbackUrl,
      VoiceFallbackMethod: 'POST',
      FriendlyName: `tt-${clientId}`
    }).toString()
  });
  if (!bought.sid || !bought.phone_number) throw new Error('Twilio did not return the purchased number');
  return { subaccountSid, numberSid: bought.sid, number: bought.phone_number };
}

// Confirms the purchased number really points at this deployment before it is offered for testing.
async function verifyNumber(subaccountSid, numberSid, { voiceUrl }) {
  const number = await request(
    `${API_BASE}/Accounts/${encodeURIComponent(subaccountSid)}/IncomingPhoneNumbers/${encodeURIComponent(numberSid)}.json`
  );
  if (number.voice_url !== voiceUrl) throw new Error('number is not routed to the receptionist');
}

async function setSubaccountStatus(subSid, status) {
  if (status !== 'suspended' && status !== 'active') {
    throw new Error('subaccount status must be suspended or active');
  }
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    throw new Error('Twilio main-account credentials are not configured');
  }
  const body = new URLSearchParams({ Status: status }).toString();
  return request(`${API_BASE}/Accounts/${encodeURIComponent(subSid)}.json`, { method: 'POST', body });
}

module.exports = { provisionContractor, verifyNumber, setSubaccountStatus };

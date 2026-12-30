// Batches C-F + human escape + Spanish prompt (2026-12-30).
// Plain checks that customer texting is consent-gated, every marketed trade
// can sign up, website fill is wired, and qualified leads can reach Jobber
// or a lead webhook without ever losing the lead.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const setup = require('../netlify/lib/setup');
const jobber = require('../netlify/lib/jobber');
const brain = require('../netlify/lib/brain');
const { registerPhoneCall } = require('../netlify/lib/retell');
const autofill = require('../netlify/functions/setup-autofill')._internals;

test('C: self-serve provisioning enables customer SMS, owner can turn it off', () => {
  const src = fs.readFileSync(path.join(root, 'netlify/lib/provisioning.js'), 'utf8');
  assert.ok(!src.includes('sms_disabled: true'), 'provisioning must not hardcode SMS off');
  assert.ok(src.includes('sms_disabled: d.customer_sms_enabled === false'));
  assert.ok(src.includes('missed_call_sms: d.customer_sms_enabled !== false'));
  const voice = fs.readFileSync(path.join(root, 'netlify/functions/twilio-voice.js'), 'utf8');
  assert.ok(voice.includes('client.sms_disabled !== true && client.missed_call_sms === true'));
  assert.ok(voice.includes('callerOptedOut'), 'opted-out callers are never asked');
  const webhook = fs.readFileSync(path.join(root, 'netlify/functions/retell-webhook.js'), 'utf8');
  assert.ok(webhook.includes("convo.written_consent_source = 'voice-call'"));
  assert.ok(webhook.includes("convo.status !== 'closed'"));
  // Follow-ups and reviews stay gated on consent.
  for (const f of ['followup-sequence.js', 'review-requests.js']) {
    assert.ok(fs.readFileSync(path.join(root, 'netlify/functions', f), 'utf8').includes('written_consent_at'), f);
  }
  const sms = fs.readFileSync(path.join(root, 'netlify/functions/twilio-sms.js'), 'utf8');
  assert.ok(sms.includes('stop|unsubscribe'), 'STOP preserved');
  assert.ok(sms.includes('help|info'), 'HELP preserved');
});

test('D: every marketed trade validates, old values still work', () => {
  const pages = fs.readdirSync(path.join(root, 'site')).filter(f => f.endsWith('.html'));
  for (const trade of ['plumbing', 'hvac', 'plumbing and hvac', 'roofing', 'electrical',
    'cleaning', 'pest control', 'lawn care', 'garage door', 'other home service']) {
    assert.ok(setup.INDUSTRIES.includes(trade), trade);
    assert.equal(setup.validate({ industry: trade }).values.industry, trade);
  }
  assert.ok(pages.includes('roofing.html') && pages.includes('electrical.html'));
  assert.ok(setup.validate({ industry: 'spaceships' }).errors.industry);
  assert.equal(autofill.inferIndustry({ primaryType: 'roofing_contractor' }), 'roofing');
  assert.equal(autofill.inferIndustry({ displayName: { text: 'Bayou Pest Control' } }), 'pest control');
  const prompt = brain.systemPrompt({ business_name: 'Bayou Roofing', trade: 'roofing' });
  assert.ok(prompt.includes('think in that trade'));
  assert.ok(prompt.includes('Never ask a plumbing question about a non-plumbing job'));
});

test('E: setup screen fills from website and prompt knows the shop', () => {
  const html = fs.readFileSync(path.join(root, 'site/setup.html'), 'utf8');
  assert.ok(html.includes("action: 'scrape_website'"));
  assert.ok(html.includes('Fill from my website'));
  for (const id of ['website', 'services', 'service_area', 'business_hours', 'faqs', 'booking_link']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  const draft = autofill.extractWebsiteSignals(
    '<title>Bayou Roofing</title><p>Roof repair and shingle roofing. Serving Monroe and Ruston.</p>',
    'https://example.com');
  assert.match(draft.services, /roof repair/);
  const llm = JSON.parse(fs.readFileSync(path.join(root, 'retell/llm_config.json'), 'utf8'));
  for (const v of ['{{services}}', '{{service_area}}', '{{business_hours}}', '{{faqs}}',
    '{{emergency_instructions}}', '{{recording_notice}}', '{{booking_link}}', '{{language_step}}']) {
    assert.ok(llm.general_prompt.includes(v), v);
    assert.ok(v.slice(2, -2) in llm.default_dynamic_variables, `default for ${v}`);
  }
  const texter = fs.readFileSync(path.join(root, 'netlify/functions/voice-texter-background.js'), 'utf8');
  assert.ok(texter.includes('Book here:'), 'booking link rides the consented text');
  assert.ok(texter.includes('no consent'), 'text-back still consent-checked');
});

test('F: lead webhook is signed, https-only, lead-only; Jobber push never throws', async () => {
  assert.equal(jobber.safeWebhookUrl('http://hooks.example.com/x'), null);
  assert.equal(jobber.safeWebhookUrl('https://127.0.0.1/x'), null);
  assert.equal(jobber.safeWebhookUrl('https://hooks.example.com/x'), 'https://hooks.example.com/x');
  const client = { id: 'shop-1', business_name: 'Bayou Roofing', lead_webhook_url: 'https://hooks.example.com/leads', lead_webhook_secret: 'test-secret-123' };
  const lead = { name: 'Alex', customer_phone: '+13185550123', service: 'Roof repair', urgency: 'urgent', address: '123 Oak St', summary: 'Leak', channel: 'voice', created_at: '2026-12-30T00:00:00Z', transcript: 'SECRET', board_token: 'SECRET' };
  const payload = jobber.leadPayload(client, lead);
  assert.ok(!JSON.stringify(payload).includes('SECRET'));
  let seen;
  const oldFetch = global.fetch;
  global.fetch = async (url, options) => { seen = { url, options }; return { ok: true, status: 200 }; };
  try {
    const convo = {};
    const result = await jobber.pushQualifiedLead(client, lead, convo);
    assert.equal(result.webhook.ok, true);
    assert.ok(convo.lead_webhook_sent_at);
    const expected = 'sha256=' + crypto.createHmac('sha256', 'test-secret-123').update(seen.options.body).digest('hex');
    assert.equal(seen.options.headers['X-TradeToolsmith-Signature'], expected);
    // Failure is recorded, never thrown.
    global.fetch = async () => { throw new Error('down'); };
    const convo2 = {};
    const failed = await jobber.pushQualifiedLead(client, lead, convo2);
    assert.equal(failed.webhook.ok, false);
    assert.match(convo2.lead_webhook_error, /down/);
  } finally { global.fetch = oldFetch; }
  const webhook = fs.readFileSync(path.join(root, 'netlify/functions/retell-webhook.js'), 'utf8');
  assert.ok(webhook.includes('spam.saveLead && leadSaved'), 'spam never pushed');
  const sms = fs.readFileSync(path.join(root, 'netlify/functions/twilio-sms.js'), 'utf8');
  assert.ok(sms.includes('newlyQualified'), 'SMS push once, on qualify');
});

test('human escape + Spanish: prompt, transfer reason, language step', async () => {
  const llm = JSON.parse(fs.readFileSync(path.join(root, 'retell/llm_config.json'), 'utf8'));
  assert.match(llm.general_prompt, /GETTING A PERSON/);
  assert.match(llm.general_prompt, /reason billing/);
  assert.match(llm.general_prompt, /reason angry_caller/);
  const tool = llm.general_tools.find(t => t.name === 'transfer_to_owner');
  assert.deepEqual(tool.parameters.properties.reason.enum,
    ['emergency', 'human_request', 'angry_caller', 'billing']);
  const transfer = fs.readFileSync(path.join(root, 'netlify/functions/retell-transfer.js'), 'utf8');
  assert.ok(transfer.includes("'human_request'"));
  const agent = JSON.parse(fs.readFileSync(path.join(root, 'retell/agent_config.json'), 'utf8'));
  assert.ok(agent.post_call_analysis_data.some(f => f.name === 'human_requested'));

  let body;
  const fetchImpl = async (url, options) => { body = JSON.parse(options.body); return { ok: true, json: async () => ({ call_id: 'c1' }) }; };
  await registerPhoneCall({
    client: { id: 's1', business_name: 'Bayou Roofing', trade: 'roofing', city: 'Monroe',
      language_preference: 'es', recording_notice: false,
      voice_profile: { services: 'roof repair', language_preference: 'es', recording_notice: false } },
    caller: '+13185550123', toNumber: '+13185550111', callSid: 'CA1', textOk: true,
    env: { RETELL_API_KEY: 'k', RETELL_AGENT_ID: 'a' }, fetchImpl
  });
  const vars = body.retell_llm_dynamic_variables;
  assert.match(vars.language_step, /Speak Spanish for the whole call/);
  assert.equal(vars.recording_line, '');
  assert.equal(vars.services, 'roof repair');
  assert.match(vars.text_step, /Responda HELP/);
  assert.match(vars.text_step, /STOP/);
});

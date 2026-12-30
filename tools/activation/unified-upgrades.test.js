const h = require('./harness');
process.env.TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || 'ACmain';
process.env.TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || 'maintoken';
const test = require('node:test');
const assert = require('node:assert/strict');

const store = require('../../netlify/lib/store');
const tenants = require('../../netlify/lib/tenants');
const billing = require('../../netlify/lib/billing');
const voiceBridge = require('../../netlify/functions/voice-ai-bridge');
const ownerAck = require('../../netlify/functions/owner-ack');
const leadOutcome = require('../../netlify/functions/lead-outcome');
const boardFn = require('../../netlify/functions/board');
const boardLink = require('../../netlify/functions/board-link');
const crypto = require('node:crypto');
function signedBridge(params) {
  const rawUrl = 'https://app.test/.netlify/functions/voice-ai-bridge?step=transfer-done&to=%2B13185550199';
  const all = { ...params };
  const data = rawUrl + Object.keys(all).sort().map(k => k + all[k]).join('');
  const signature = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN).update(data).digest('base64');
  return { httpMethod: 'POST', rawUrl, headers: { host: 'app.test', 'x-twilio-signature': signature }, body: new URLSearchParams(all).toString() };
}

test.beforeEach(() => h.reset());

test('voice-ai-bridge transfer-done verifies AccountSid and does not falsely say owner was alerted when alert dispatch fails', async () => {
  await store.saveClient({
    id: 'shop-1',
    business_name: 'Acadiana Plumbing',
    twilio_number: '+13185550199',
        owner_phone: '+13185550101',
    owner_email: 'owner@acadiana.test'
  });

  // 1) Cross-tenant AccountSid mismatch rejected before side effects
  const badRes = await voiceBridge.handler(signedBridge({ AccountSid: 'AC_WRONG', DialCallStatus: 'no-answer', From: '+13185550222', CallSid: 'CA_BAD' }));
  assert.equal(badRes.statusCode, 403);
  assert.equal(h.peek('transfer-alert-seen/CA_BAD'), null);

  // 2) Valid AccountSid with failing Twilio + Email channels (no TWILIO creds in test env -> alert failed)
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const prevResend = process.env.RESEND_API_KEY;
  const prevLeadFrom = process.env.LEAD_FROM;
  delete process.env.RESEND_API_KEY;
  delete process.env.LEAD_FROM;
  try {
    const res = await voiceBridge.handler(signedBridge({ AccountSid: process.env.TWILIO_ACCOUNT_SID, DialCallStatus: 'no-answer', From: '+13185550222', CallSid: 'CA_FAIL' }));
    assert.equal(res.statusCode, 200);
    assert.doesNotMatch(res.body, /the owner has been alerted/);
    assert.match(res.body, /Please try calling again shortly/);
    const convo = await store.getConvo('shop-1', '+13185550222');
    assert.equal(convo.urgency, 'emergency');
  } finally {
    if (prevSid !== undefined) process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok !== undefined) process.env.TWILIO_AUTH_TOKEN = prevTok;
    if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
    if (prevLeadFrom !== undefined) process.env.LEAD_FROM = prevLeadFrom;
  }
});

test('billing.confirmCheckout rejects cross-tenant sessions and rescues payment_pending tenants', async () => {
  await tenants.ensure('t-unified-1', 'owner@example.test');
  await tenants.update('t-unified-1', t => {
    t.billing.customer_id = 'cus_123';
    t.billing.checkout_session_id = 'cs_123';
    t.billing.status = 'payment_pending';
    return t;
  });

  const crossTenantStripe = {
    checkout: {
      sessions: {
        retrieve: async () => ({
          id: 'cs_123',
          status: 'complete',
          mode: 'setup',
          customer: 'cus_123',
          metadata: { tenant_id: 'other-tenant-id', plan: 'founding' },
          setup_intent: { status: 'succeeded', payment_method: 'pm_999' }
        })
      }
    }
  };
  await billing.confirmCheckout(await tenants.get('t-unified-1'), { stripe: crossTenantStripe });
  assert.equal((await tenants.get('t-unified-1')).billing.status, 'payment_pending');

  const sameTenantStripe = {
    checkout: {
      sessions: {
        retrieve: async () => ({
          id: 'cs_123',
          status: 'complete',
          mode: 'setup',
          customer: 'cus_123',
          metadata: { tenant_id: 't-unified-1', plan: 'founding' },
          setup_intent: { status: 'succeeded', payment_method: 'pm_999' }
        })
      }
    }
  };
  await billing.confirmCheckout(await tenants.get('t-unified-1'), { stripe: sameTenantStripe });
  const updated = await tenants.get('t-unified-1');
  assert.equal(updated.billing.status, 'card_on_file');
  assert.equal(updated.billing.payment_method_id, 'pm_999');
});

test('owner-ack and lead-outcome GET are scanner-safe read-only; POST updates state and board', async () => {
  const createdAt = '2026-12-26T12:00:00.000Z';
  await store.saveClient({
    id: 'shop-2',
    business_name: 'Bayou HVAC',
    twilio_number: '+13185550188',
    owner_phone: '+13185550100',
    board_token: 'secret-token-123',
    google_review_link: 'https://g.page/bayou/review'
  });
  const phone = '+13185550333';
  await store.saveConvo('shop-2', phone, {
    client_id: 'shop-2',
    customer_phone: phone,
    created_at: createdAt,
    updated_at: createdAt,
    written_consent_at: createdAt,
    messages: [{ direction: 'in', body: 'Need AC check', at: createdAt }]
  });
  await store.saveLead('shop-2', phone, { name: 'Chris', service: 'No cooling', urgency: 'urgent' });
  await store.mergeBoardEntry('shop-2', phone);

  const getAck = await ownerAck.handler({
    httpMethod: 'GET',
    queryStringParameters: { client: 'shop-2', token: 'secret-token-123', phone }
  });
  assert.equal(getAck.statusCode, 200);
  assert.match(getAck.body, /method="POST"/);
  assert.equal((await store.getConvo('shop-2', phone)).owner_ack_at, undefined);

  const postAck = await ownerAck.handler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client: 'shop-2', token: 'secret-token-123', phone }).toString()
  });
  assert.equal(postAck.statusCode, 200);
  assert.ok((await store.getConvo('shop-2', phone)).owner_ack_at);

  const getOut = await leadOutcome.handler({
    httpMethod: 'GET',
    queryStringParameters: { client: 'shop-2', token: 'secret-token-123', phone, outcome: 'booked' }
  });
  assert.equal(getOut.statusCode, 200);
  assert.equal((await store.getConvo('shop-2', phone)).outcome, undefined);

  const postOut = await leadOutcome.handler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'shop-2', token: 'secret-token-123', phone, outcome: 'booked', json: '1' })
  });
  assert.equal(postOut.statusCode, 200);
  const body = JSON.parse(postOut.body);
  assert.equal(body.outcome, 'booked');
  assert.equal((await store.getConvo('shop-2', phone)).lead_status, 'WON');
});

test('board.js checks expected_created_at mismatch, stores won_amount/review request, and board-link sends security headers', async () => {
  const createdAt = '2026-12-26T15:00:00.000Z';
  await store.saveClient({
    id: 'shop-3',
    business_name: 'Delta Plumbing',
    twilio_number: '+13185550177',
    board_token: 'tok-3',
    google_review_link: 'https://g.page/delta/review'
  });
  const phone = '+13185550444';
  await store.saveConvo('shop-3', phone, {
    client_id: 'shop-3',
    customer_phone: phone,
    created_at: createdAt,
    updated_at: createdAt,
    written_consent_at: createdAt,
    messages: []
  });
  await store.saveLead('shop-3', phone, { name: 'Dana', service: 'Water heater', urgency: 'urgent' });
  await store.mergeBoardEntry('shop-3', phone);

  const mismatch = await boardFn.handler({
    httpMethod: 'POST',
    queryStringParameters: { client: 'shop-3', token: 'tok-3' },
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: 'shop-3', phone, expected_created_at: '2026-01-01T00:00:00.000Z', status: 'WON', won_amount: 625 })
  });
  assert.equal(mismatch.statusCode, 409);
  assert.equal(JSON.parse(mismatch.body).error, 'lead_mismatch');

  const okSave = await boardFn.handler({
    httpMethod: 'POST',
    queryStringParameters: { client: 'shop-3', token: 'tok-3' },
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: 'shop-3', phone, expected_created_at: createdAt, status: 'WON', won_amount: 625, request_review: true })
  });
  assert.equal(okSave.statusCode, 200);

  const boardGet = await boardFn.handler({
    httpMethod: 'GET',
    queryStringParameters: { client: 'shop-3', token: 'tok-3' }
  });
  assert.equal(boardGet.statusCode, 200);
  const boardData = JSON.parse(boardGet.body);
  assert.equal(boardData.stats.won_revenue, 625);
  assert.equal(boardData.has_review_link, true);
  assert.equal(boardData.leads[0].won_amount, 625);
  assert.ok(boardData.leads[0].review_request_at);
  assert.ok(boardData.leads[0].lead_id);

  const { boardSlug } = require('../../netlify/lib/links');
  const client3 = (await store.listClients()).find(c => c.id === 'shop-3');
  const linkRes = await boardLink.handler({ queryStringParameters: { slug: boardSlug(client3) } });
  assert.equal(linkRes.statusCode, 302);
  assert.equal(linkRes.headers['Referrer-Policy'], 'no-referrer');
  assert.equal(linkRes.headers['X-Robots-Tag'], 'noindex, nofollow');
});


test('optional google_review_link validates HTTPS URLs and copies into client record', async () => {
  const setup = require('../../netlify/lib/setup');
  const provisioning = require('../../netlify/lib/provisioning');
  const tenants = require('../../netlify/lib/tenants');

  const ok = setup.validate({ google_review_link: 'https://g.page/r/example-shop/review' });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.values.google_review_link, 'https://g.page/r/example-shop/review');

  const empty = setup.validate({ google_review_link: '' });
  assert.deepEqual(empty.errors, {});
  assert.equal(empty.values.google_review_link, '');

  for (const bad of ['http://g.page/r/insecure', 'javascript:alert(1)', 'not a url', 'https://example.com/has space']) {
    const res = setup.validate({ google_review_link: bad });
    assert.ok(res.errors.google_review_link, `expected error for ${bad}`);
  }

  const tid = 'review-test-tenant';
  await tenants.ensure(tid, 'reviews@example.test');
  await tenants.update(tid, t => {
    t.setup.completed_at = '2026-12-28T00:00:00.000Z';
    t.setup.data = {
      business_name: 'Review Ready Plumbing',
      industry: 'plumbing',
      city: 'Monroe',
      owner_first_name: 'Alex',
      owner_email: 'reviews@example.test',
      owner_phone: '+13185550111',
      business_phone: '+13185550112',
      area_code: '318',
      transfer_number: '+13185550113',
      timezone: 'America/Chicago',
      emergency_instructions: 'Transfer active leaks.',
      google_review_link: 'https://g.page/r/review-ready/review'
    };
    return t;
  });
  await provisioning.syncClient(tid);
  const stored = await store.readStrict(`clients/${tid}`);
  assert.equal(stored.data.google_review_link, 'https://g.page/r/review-ready/review');

  // Clearing optional field should preserve any existing client link
  await tenants.update(tid, t => { t.setup.data.google_review_link = ''; return t; });
  await provisioning.syncClient(tid);
  const preserved = await store.readStrict(`clients/${tid}`);
  assert.equal(preserved.data.google_review_link, 'https://g.page/r/review-ready/review');
});

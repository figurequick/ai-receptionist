// Lead assignment, in-board SMS consent guards, and board slug strength.
const h = require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');

const store = require('../../netlify/lib/store');
const boardFn = require('../../netlify/functions/board');
const boardLink = require('../../netlify/functions/board-link');
const links = require('../../netlify/lib/links');

test.beforeEach(() => h.reset());

async function seed(convoExtra = {}) {
  const createdAt = '2026-12-29T15:00:00.000Z';
  await store.saveClient({
    id: 'shop-board',
    business_name: 'Bayou Plumbing',
    twilio_number: '+13185550199',
    owner_phone: '+13185550100',
    owner_first_name: 'Jordan',
    board_token: 'tok-board',
    team_members: [
      { name: 'Sam Rivera', role: 'tech', phone: '+13185550143', email: 'sam@example.test', notify: true },
      { name: 'Alex Chen', role: 'office', phone: '+13185550144', notify: false }
    ]
  });
  const phone = '+13185550444';
  await store.saveConvo('shop-board', phone, {
    client_id: 'shop-board',
    customer_phone: phone,
    created_at: createdAt,
    updated_at: createdAt,
    name: 'Maria',
    service: 'Burst pipe',
    messages: [{ direction: 'in', body: 'Pipe is leaking, can you come today?', at: createdAt }],
    ...convoExtra
  });
  await store.saveLead('shop-board', phone, { name: 'Maria', service: 'Burst pipe', urgency: 'urgent' });
  await store.mergeBoardEntry('shop-board', phone);
  return { phone, createdAt };
}

function post(body) {
  return boardFn.handler({
    httpMethod: 'POST',
    queryStringParameters: { client: 'shop-board', token: 'tok-board' },
    headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '203.0.113.9' },
    body: JSON.stringify({ client_id: 'shop-board', ...body })
  });
}
function get() {
  return boardFn.handler({
    httpMethod: 'GET',
    queryStringParameters: { client: 'shop-board', token: 'tok-board' },
    headers: { 'x-nf-client-connection-ip': '203.0.113.9' }
  });
}

test('assignment saves, clears, and board read exposes team names without contact details', async () => {
  const { phone, createdAt } = await seed();
  const res = await post({ phone, expected_created_at: createdAt, assigned_to: 'Sam Rivera' });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).assigned_to, 'Sam Rivera');
  assert.equal((await store.getConvo('shop-board', phone)).assigned_to, 'Sam Rivera');

  const board = JSON.parse((await get()).body);
  assert.equal(board.leads[0].assigned_to, 'Sam Rivera');
  assert.equal(board.owner_name, 'Jordan');
  assert.deepEqual(board.team, [
    { name: 'Sam Rivera', role: 'tech' },
    { name: 'Alex Chen', role: 'office' }
  ]);
  assert.doesNotMatch(JSON.stringify(board.team), /5550143|sam@example/);
  // Customer texted first, so in-board reply is allowed.
  assert.equal(board.leads[0].sms_can_send, true);

  const cleared = await post({ phone, expected_created_at: createdAt, assigned_to: null });
  assert.equal(cleared.statusCode, 200);
  assert.equal((await store.getConvo('shop-board', phone)).assigned_to, null);
});

test('in-board SMS sends from the shop number and joins the thread', async () => {
  const { phone, createdAt } = await seed();
  const client = (await store.listClients())[0];
  const calls = [];
  const result = await boardFn.sendBoardSms(client, phone,
    { body: 'On our way, see you at 2 PM.', expected_created_at: createdAt },
    async (from, to, body) => { calls.push({ from, to, body }); return { ok: true, sid: 'SM123' }; });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].from, '+13185550199');
  assert.equal(calls[0].to, phone);
  assert.match(calls[0].body, /On our way/);
  assert.match(calls[0].body, /Reply STOP to opt out/);
  const convo = await store.getConvo('shop-board', phone);
  assert.equal(convo.messages.at(-1).direction, 'out');
  assert.equal(convo.messages.at(-1).manual, true);
  assert.ok(convo.owner_ack_at);
  const board = JSON.parse((await get()).body);
  assert.match(board.leads[0].messages.at(-1).body, /On our way/);
});

test('in-board SMS is blocked after STOP and without any consent', async () => {
  const stopped = await seed({
    messages: [
      { direction: 'in', body: 'Need help', at: '2026-12-29T15:00:00.000Z' },
      { direction: 'in', body: 'STOP', at: '2026-12-29T15:05:00.000Z' }
    ]
  });
  const client = (await store.listClients())[0];
  let sent = 0;
  const blocked = await boardFn.sendBoardSms(client, stopped.phone,
    { body: 'Hello?', expected_created_at: stopped.createdAt },
    async () => { sent++; return { ok: true }; });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'sms_blocked');
  assert.match(blocked.message, /STOP/);
  assert.equal(sent, 0);
  const board = JSON.parse((await get()).body);
  assert.equal(board.leads[0].sms_can_send, false);
  assert.match(board.leads[0].sms_block_reason, /STOP/);

  h.reset();
  const noConsent = await seed({
    messages: [{ direction: 'in', body: '[AI call] Burst pipe', at: '2026-12-29T15:00:00.000Z', voice_only: true, call_sid: 'CA1' }]
  });
  const client2 = (await store.listClients())[0];
  const refused = await boardFn.sendBoardSms(client2, noConsent.phone,
    { body: 'Hello?', expected_created_at: noConsent.createdAt },
    async () => { sent++; return { ok: true }; });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /permission/);
  assert.equal(sent, 0);
});

test('stronger slug for new links, legacy slug still resolves', async () => {
  await seed();
  const client = (await store.listClients())[0];
  const legacy = links.boardSlug(client);
  const strong = links.boardSlugStrong(client);
  assert.match(legacy, /^bayou-[a-z0-9]{6}$/);
  assert.match(strong, /^bayou-[a-z0-9]{12}$/);
  assert.equal(links.boardShortUrl(client), `https://tradetoolsmith.com/b/${strong}`);
  for (const slug of [legacy, strong]) {
    const res = await boardLink.handler({
      queryStringParameters: { slug },
      headers: { 'x-nf-client-connection-ip': '203.0.113.10' }
    });
    assert.equal(res.statusCode, 302, slug);
    assert.match(res.headers.Location, /board\.html\?client=shop-board&token=/);
  }
  const missing = await boardLink.handler({
    queryStringParameters: { slug: 'bayou-zzzzzzzzzzzz' },
    headers: { 'x-nf-client-connection-ip': '203.0.113.11' }
  });
  assert.equal(missing.statusCode, 404);
});

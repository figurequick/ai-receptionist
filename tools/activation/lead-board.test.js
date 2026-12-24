const w = require('./fakes');
const test = require('node:test');
const assert = require('node:assert');

test.beforeEach(() => w.reset());

const client = {
  id: 'shop-one',
  business_name: 'One Plumbing',
  board_token: 'board-one',
  owner_email: 'one@example.test'
};

async function seed() {
  await w.h.poke('clients/shop-one', client);
  await w.h.poke('clients/ids', [client.id]);
  await w.h.poke('convos/shop-one/%2B13185550111', {
    client_id: client.id, customer_phone: '+13185550111', name: 'Pat',
    service: 'Water heater leak', address: '1 Elm St', urgency: 'urgent',
    callback_time: 'Friday afternoon', summary: 'No hot water',
    status: 'active', messages: [], created_at: '2026-12-23T10:00:00.000Z',
    updated_at: '2026-12-23T10:00:00.000Z'
  });
  await w.h.poke('convos-index/shop-one', {
    '+13185550111': { status: 'active', updated_at: '2026-12-23T10:00:00.000Z' }
  });
  await w.h.poke('leads/shop-one/%2B13185550111', {
    client_id: client.id, customer_phone: '+13185550111', name: 'Pat'
  });
}

function event(method, body) {
  return {
    httpMethod: method,
    queryStringParameters: { client: client.id, token: client.board_token },
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : ''
  };
}

test('Lead Board preserves detail and updates status, notes and reminders atomically', async () => {
  await seed();
  const board = w.fn('board');
  let response = await board(event('GET'));
  assert.strictEqual(response.statusCode, 200);
  const before = JSON.parse(response.body);
  assert.strictEqual(before.leads[0].lead_status, 'NEW');
  assert.strictEqual(before.leads[0].callback_time, 'Friday afternoon');

  const at = new Date(Date.now() + 864e5).toISOString();
  response = await board(event('POST', {
    phone: '+13185550111', status: 'CONTACTED', note: 'Called and left voicemail', follow_up_at: at
  }));
  assert.strictEqual(response.statusCode, 200);
  const after = JSON.parse((await board(event('GET'))).body).leads[0];
  assert.strictEqual(after.lead_status, 'FOLLOW_UP');
  assert.strictEqual(after.notes[0].text, 'Called and left voicemail');
  assert.strictEqual(after.follow_up_at, at);
});

test('Lead Board refuses another tenant and invalid input', async () => {
  await seed();
  assert.strictEqual((await w.fn('board')({
    httpMethod: 'GET',
    queryStringParameters: { client: client.id, token: 'wrong' }
  })).statusCode, 403);
  const bad = await w.fn('board')(event('POST', { phone: '+13185550111', status: 'BOOKED' }));
  assert.strictEqual(bad.statusCode, 400);
});

test('due follow-up reminders are tenant-scoped and sent once', async () => {
  await seed();
  await w.h.poke('convos/shop-one/%2B13185550111', {
    ...w.h.peek('convos/shop-one/%2B13185550111'),
    follow_up_at: new Date(Date.now() - 1000).toISOString(),
    followup_notifying_at: new Date(Date.now() - 16 * 60e3).toISOString()
  });
  const followups = require('../../netlify/functions/lead-followups');
  assert.strictEqual((await followups.run()).sent, 1);
  assert.strictEqual((await followups.run()).sent, 0);
  assert.strictEqual(w.world.emails.filter(message => /Follow up now/.test(message.subject)).length, 1);
});

test('concurrent lead writes retain every message and scheduled jobs are not public', async () => {
  await seed();
  const store = require('../../netlify/lib/store');
  const base = w.h.peek('convos/shop-one/%2B13185550111');
  await Promise.all([
    store.saveConvo(client.id, '+13185550111', { ...base, messages: [...base.messages, { direction: 'in', body: 'one', at: '2026-12-23T10:01:00.000Z' }] }),
    store.saveConvo(client.id, '+13185550111', { ...base, messages: [...base.messages, { direction: 'out', body: 'two', at: '2026-12-23T10:02:00.000Z' }] })
  ]);
  const saved = w.h.peek('convos/shop-one/%2B13185550111');
  assert.deepStrictEqual(saved.messages.map(message => message.body), ['one', 'two']);
  assert.strictEqual((await w.fn('provision-sweep')({ httpMethod: 'GET' })).statusCode, 405);
  assert.strictEqual((await w.fn('lead-followups')({ httpMethod: 'POST' })).statusCode, 405);
});

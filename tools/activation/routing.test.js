const h = require('./harness');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../../netlify/lib/store');

const shop = (i, extra) => ({ id: `shop-${i}`, business_name: `Shop ${i}`, twilio_number: `+1555000010${i}`, ...extra });

test.beforeEach(() => h.reset());

test('a failed index read aborts the save instead of erasing other routes', async () => {
  await store.saveClient(shop(1));
  await store.saveClient(shop(2));
  h.failReads('clients/index');
  await assert.rejects(store.saveClient(shop(3)), /injected read failure/);
  assert.deepStrictEqual(Object.keys(h.peek('clients/index')).sort(), ['+15550000101', '+15550000102']);
  assert.strictEqual((await store.getClientByNumber('+15550000101')).id, 'shop-1');
});

test('concurrent saves keep every number routed', async () => {
  await Promise.all([1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => store.saveClient(shop(i))));
  assert.strictEqual(Object.keys(h.peek('clients/index')).length, 9);
  assert.strictEqual(h.peek('clients/ids').length, 9);
  for (let i = 1; i <= 9; i++) {
    assert.strictEqual((await store.getClientByNumber(shop(i).twilio_number)).id, `shop-${i}`);
  }
});

test('records written by the old code still route, and the legacy index stays usable for rollback', async () => {
  h.poke('clients/legacy', shop(7, { id: 'legacy' }));
  h.poke('clients/index', { '+15550000107': 'legacy' });
  assert.strictEqual((await store.getClientByNumber('+15550000107')).id, 'legacy');
  await store.saveClient(shop(1));
  assert.deepStrictEqual(h.peek('clients/index'), { '+15550000107': 'legacy', '+15550000101': 'shop-1' });
});

test('a stale per-number key never routes to the wrong business', async () => {
  await store.saveClient(shop(1));
  await store.saveClient(shop(1, { twilio_number: '+15550000999' }));
  await store.saveClient(shop(2, { twilio_number: '+15550000101' }));
  assert.strictEqual((await store.getClientByNumber('+15550000101')).id, 'shop-2');
});

test('removing a client removes only its own routes', async () => {
  await store.saveClient(shop(1));
  await store.saveClient(shop(2));
  await store.removeClient('shop-1');
  assert.strictEqual(await store.getClientByNumber('+15550000101'), null);
  assert.strictEqual((await store.getClientByNumber('+15550000102')).id, 'shop-2');
  assert.deepStrictEqual(h.peek('clients/ids'), ['shop-2']);
});

test('a rejected write is not reported as saved', async () => {
  h.failWrites('clients/index');
  await assert.rejects(store.saveClient(shop(1)), /injected write failure/);
});

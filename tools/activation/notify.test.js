const h = require('./harness');
const test = require('node:test');
const assert = require('node:assert');
const mail = require('../../netlify/lib/mail');

const sent = [];
let responses = [];
mail.enabled = () => true;
mail.send = async message => { sent.push(message); return responses.shift() || { ok: true }; };
const { notifyOwner } = require('../../netlify/lib/notify');

const tenant = { id: 'tt-a', business_name: 'A Plumbing', owner_email: 'owner@a.test', self_serve: true };

test.beforeEach(() => { h.reset(); sent.length = 0; responses = []; process.env.OWNER_EMAIL = 'admin@tt.test'; });

test('the alert goes to that business only', async () => {
  assert.strictEqual((await notifyOwner(tenant, { kind: 'ai-call', subject: 's', text: 't' })).ok, true);
  assert.deepStrictEqual(sent.map(m => m.to), ['owner@a.test']);
});

test('a transient rejection is retried once without a duplicate afterwards', async () => {
  responses = [{ ok: false }];
  assert.strictEqual((await notifyOwner(tenant, { kind: 'ai-call', subject: 's', text: 't' })).ok, true);
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(h.peek('notify-failures'), null);
});

test('a persistent failure is recorded and reported to the administrator', async () => {
  responses = [{ ok: false }, { ok: false }];
  assert.strictEqual((await notifyOwner(tenant, { kind: 'ai-call', subject: 's', text: 't' })).ok, false);
  assert.strictEqual(h.peek('notify-failures')[0].client_id, 'tt-a');
  assert.strictEqual(sent.at(-1).to, 'admin@tt.test');
});

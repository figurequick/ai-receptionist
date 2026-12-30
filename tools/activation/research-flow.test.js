// Research flow: quick-start defaults -> hear test call -> card gate ->
// one-tap forwarding. No number is bought before the card, and the founding
// trial clock starts at activation, not signup or card save.
const w = require('./fakes');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { TERMS_VERSION } = require('../../netlify/lib/terms');

test.beforeEach(() => { w.reset(); process.env.TT_DEMO_NUMBER = '+13185158267'; });

test('quick-start minimal fields complete setup, test call precedes card, no pre-card purchase', async () => {
  const { cookie } = await w.signIn('owner@bayou.test');
  let view = await w.view(cookie);
  assert.strictEqual(view.card_last.next, 'finish_setup');

  const submitted = await w.act(cookie, 'submit_setup', {
    data: {
      business_name: 'Bayou Plumbing', industry: 'plumbing',
      owner_phone: '3185550101', city: '', owner_first_name: '',
      emergency_instructions: '', area_code: '', transfer_number: '',
      quick_start: true, quick_start_auto_live: true, use_dedicated_number: true
    }
  });
  assert.strictEqual(submitted.code, 200, JSON.stringify(submitted.body));

  view = await w.view(cookie);
  assert.strictEqual(view.setup.completed, true);
  assert.ok(view.setup.data.emergency_instructions, 'smart emergency default applied');
  assert.strictEqual(view.setup.data.area_code, '318');
  assert.strictEqual(view.card_last.next, 'hear_test_call');
  assert.strictEqual(view.number, null);
  assert.strictEqual(w.world.twilio.purchases, 0, 'no Twilio number bought before card');

  const prepared = await w.act(cookie, 'prepare_demo_test', {});
  assert.strictEqual(prepared.code, 200, JSON.stringify(prepared.body));
  assert.strictEqual(prepared.body.demo_number, '+13185158267');
  const personal = w.h.peek('demo-personal/+13185550101');
  assert.strictEqual(personal.business_name, 'Bayou Plumbing');
  assert.strictEqual(w.world.twilio.purchases, 0);

  assert.strictEqual((await w.act(cookie, 'confirm_demo_test', {})).code, 200);
  view = await w.view(cookie);
  assert.ok(view.activation.demo_test_at);
  assert.strictEqual(view.activation.test_passed_at, null, 'demo never substitutes for provisioned test');
  assert.strictEqual(view.card_last.next, 'save_card_to_get_number');
});

test('founding card save starts no trial; trial is created only at activation', async () => {
  const { cookie } = await w.signIn('trial@bayou.test');
  await w.act(cookie, 'submit_setup', {
    data: {
      business_name: 'Bayou HVAC', industry: 'hvac', owner_phone: '3185550102',
      quick_start: true, quick_start_auto_live: true, use_dedicated_number: true
    }
  });
  await w.act(cookie, 'confirm_demo_test', {});
  const checkout = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(checkout.code, 200, JSON.stringify(checkout.body));
  const id = checkout.body.url.split('/').pop();
  w.completeCheckout(id);
  assert.strictEqual((await w.stripeEvent('checkout.session.completed', { id })).statusCode, 200);
  const view = await w.view(cookie);
  assert.strictEqual(view.billing.status, 'card_on_file');
  assert.strictEqual(view.billing.trial_ends_at, null, 'trial clock not started at card save');
  assert.strictEqual(w.world.stripe.subscriptions.size, 0, 'no subscription until activation');
});

test('account page order is setup, test call, card, forwarding; wizard has quick-start', () => {
  const root = path.resolve(__dirname, '../..');
  const account = fs.readFileSync(path.join(root, 'site/account.html'), 'utf8');
  const order = ['id="setup-action"', 'id="test-before-card"', 'id="checkout"', 'id="activation"']
    .map(marker => account.indexOf(marker));
  assert.ok(order.every(i => i >= 0), 'all flow sections present');
  assert.deepStrictEqual([...order].sort((a, b) => a - b), order, 'sections in research order');
  assert.match(account, /Hear a test call/);
  assert.match(account, /of 4 done/);
  assert.doesNotMatch(account, /Setup confirmed \(no card needed\)|trial starts at go-live\)/);
  assert.match(account, /trial clock starts only when your receptionist is activated/);
  assert.match(account, /forwarding/i);
  const setup = fs.readFileSync(path.join(root, 'site/setup.html'), 'utf8');
  assert.match(setup, /Quick shop setup/);
  assert.match(setup, /quick_start_auto_live: true/);
  assert.match(setup, /No card until you go live/);
});

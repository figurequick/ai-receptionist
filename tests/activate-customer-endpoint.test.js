const assert = require('node:assert/strict');
const test = require('node:test');
const w = require('../tools/activation/fakes');
const tenants = require('../netlify/lib/tenants');
const provisioning = require('../netlify/lib/provisioning');

const adminSecret = 'test-admin-secret';
process.env.ADMIN_SECRET = adminSecret;
let tenantSequence = 0;

test.beforeEach(() => w.reset());

async function createTenant({ billingStatus = 'active', numberStatus = 'provisioned', suspended = false } = {}) {
  const tenantId = `admin-override-${++tenantSequence}`;
  const email = `${tenantId}@example.test`;
  await tenants.ensure(tenantId, email);

  const customerId = `cus_${tenantId}`;
  const subscriptionId = `sub_${tenantId}`;
  if (billingStatus === 'active') {
    w.world.stripe.subscriptions.set(subscriptionId, {
      id: subscriptionId,
      metadata: { tenant_id: tenantId },
      customer: customerId,
      status: 'active'
    });
  }

  await tenants.update(tenantId, tenant => {
    tenant.setup = {
      data: {
        business_name: 'Override Test Plumbing',
        industry: 'plumbing',
        city: 'Monroe',
        owner_first_name: 'Test',
        owner_email: email,
        owner_phone: '+13182220001',
        business_phone: '+13182220002',
        transfer_number: '+13182220003',
        timezone: 'America/Chicago',
        emergency_instructions: 'Call emergency services when required'
      },
      completed: true,
      completed_at: '2026-12-27T00:00:00.000Z'
    };
    tenant.billing = billingStatus === 'active'
      ? {
        plan: 'standard',
        status: 'active',
        customer_id: customerId,
        subscription_id: subscriptionId
      }
      : { plan: null, status: billingStatus };
    tenant.provisioning = { status: numberStatus };
    tenant.activation = suspended ? { suspended: true } : {};
    return tenant;
  });
  return tenantId;
}

async function invoke(body) {
  return w.fn('activate-customer')(w.post(body));
}

function responseBody(response) {
  return JSON.parse(response.body);
}

test('bad admin secret returns 403', async () => {
  const response = await invoke({ secret: 'wrong-secret', client_id: 'missing' });
  assert.equal(response.statusCode, 403);
});

test('unknown tenant returns 404', async () => {
  const response = await invoke({ secret: adminSecret, client_id: 'not-a-tenant' });
  assert.equal(response.statusCode, 404);
});

test('legacy activated client returns a conflict without invoking provisioning', async () => {
  const tenantId = await createTenant();
  w.h.poke(`clients/${tenantId}`, { id: tenantId, activated_at: '2025-01-01T00:00:00.000Z' });
  const originalActivate = provisioning.activate;
  let activationCalls = 0;
  provisioning.activate = async () => {
    activationCalls++;
    return { ok: true };
  };
  let response;
  try {
    response = await invoke({ secret: adminSecret, client_id: tenantId });
  } finally {
    provisioning.activate = originalActivate;
  }

  assert.equal(response.statusCode, 409);
  assert.deepEqual(responseBody(response), { ok: false, error: 'legacy_activated' });
  assert.equal(activationCalls, 0);
  assert.equal(w.world.stripe.created.length, 0);
});

test('admin override activates without test-call or forwarding records', async () => {
  const tenantId = await createTenant();
  const response = await invoke({ secret: adminSecret, client_id: tenantId });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(responseBody(response), { ok: true });

  const tenant = await tenants.get(tenantId);
  assert.ok(tenant.activation.activated_at);
  assert.equal(tenant.activation.admin_override_at, tenant.activation.activated_at);
  assert.equal(tenant.activation.test_passed_at, undefined);
  assert.equal(tenant.activation.forwarding_verified_at, undefined);
});

test('override does not bypass the billing blocker', async () => {
  const tenantId = await createTenant({ billingStatus: 'payment_pending' });
  const response = await invoke({ secret: adminSecret, client_id: tenantId });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(responseBody(response).blockers, ['billing']);
  const tenant = await tenants.get(tenantId);
  assert.equal(tenant.activation.activated_at, undefined);
  assert.equal(tenant.activation.admin_override_at, undefined);
});

test('override does not bypass the provisioned-number blocker', async () => {
  const tenantId = await createTenant({ numberStatus: 'needs_input' });
  const response = await invoke({ secret: adminSecret, client_id: tenantId });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(responseBody(response).blockers, ['number']);
  const tenant = await tenants.get(tenantId);
  assert.equal(tenant.activation.activated_at, undefined);
  assert.equal(tenant.activation.admin_override_at, undefined);
});

test('override does not activate a suspended tenant', async () => {
  const tenantId = await createTenant({ suspended: true });
  const response = await invoke({ secret: adminSecret, client_id: tenantId });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(responseBody(response).blockers, ['suspended']);
  const tenant = await tenants.get(tenantId);
  assert.equal(tenant.activation.activated_at, undefined);
  assert.equal(tenant.activation.admin_override_at, undefined);
});

test('activation without override still requires test-call and forwarding records', async () => {
  const tenantId = await createTenant();
  const result = await provisioning.activate(tenantId);
  assert.deepEqual(result, { ok: false, blockers: ['test_call', 'forwarding'] });
  const tenant = await tenants.get(tenantId);
  assert.equal(tenant.activation.activated_at, undefined);
  assert.equal(tenant.activation.admin_override_at, undefined);
});

test('repeated admin override requests preserve the original activation timestamps', async () => {
  const tenantId = await createTenant();
  const first = await invoke({ secret: adminSecret, client_id: tenantId });
  const activated = await tenants.get(tenantId);
  const second = await invoke({ secret: adminSecret, client_id: tenantId });
  const repeated = await tenants.get(tenantId);

  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
  assert.equal(repeated.activation.activated_at, activated.activation.activated_at);
  assert.equal(repeated.activation.admin_override_at, activated.activation.admin_override_at);
  assert.equal(w.world.stripe.created.length, 0);
});

test('admin override does not mark an activation that already occurred without override', async () => {
  const tenantId = await createTenant();
  const activatedAt = '2026-12-26T00:00:00.000Z';
  await tenants.update(tenantId, tenant => {
    tenant.activation.activated_at = activatedAt;
    return tenant;
  });

  const response = await invoke({ secret: adminSecret, client_id: tenantId });
  const tenant = await tenants.get(tenantId);
  assert.equal(response.statusCode, 200);
  assert.equal(tenant.activation.activated_at, activatedAt);
  assert.equal(tenant.activation.admin_override_at, undefined);
});

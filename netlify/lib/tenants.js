// Tenant records live apart from clients/, so scheduled jobs never act on half-finished signups.
const { readStrict, updateJson } = require('./store');

const key = id => `tenants/${id}`;

async function get(id) {
  const found = await readStrict(key(id));
  return found ? found.data : null;
}

// mutate receives a copy of the tenant; return undefined to leave it unchanged.
async function update(id, mutate) {
  return updateJson(key(id), async current => {
    if (!current) throw new Error('unknown tenant ' + id);
    return mutate(structuredClone(current));
  });
}

async function ensure(id, email, attribution) {
  const cleanAttr = require('./analytics').sanitizeAttribution(attribution);
  await updateJson(key(id), current => current ? undefined : {
    id, account_email: email, created_at: new Date().toISOString(),
    ...(cleanAttr ? { attribution: cleanAttr } : {}),
    setup: { data: {} }, billing: { status: 'none' }, provisioning: {}, activation: {}
  });
  await updateJson('tenants-ids', ids => (ids || []).includes(id) ? undefined : [...(ids || []), id]);
}

async function listIds() {
  const found = await readStrict('tenants-ids');
  return found ? found.data : [];
}

const ENTITLED = ['card_on_file', 'trialing', 'active', 'past_due'];
const entitled = tenant => !!tenant && ENTITLED.includes(tenant.billing.status);

module.exports = { get, update, ensure, listIds, entitled };

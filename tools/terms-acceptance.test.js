const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const modulePath = relative => require.resolve(path.join(root, relative));
const paths = {
  store: modulePath('netlify/lib/store.js'),
  mail: modulePath('netlify/lib/mail.js'),
  alerts: modulePath('netlify/lib/alerts.js'),
  provision: modulePath('netlify/lib/provision.js'),
  links: modulePath('netlify/lib/links.js'),
  termsAccept: modulePath('netlify/functions/terms-accept.js'),
  clientAdmin: modulePath('netlify/functions/client-admin.js')
};
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const tests = [];

function test(name, run) {
  tests.push({ name, run });
}

function loadHandler(target, mocks) {
  const originalTarget = require.cache[target] || null;
  const originals = new Map();
  for (const [id, exports] of Object.entries(mocks)) {
    originals.set(id, require.cache[id] || null);
    const mocked = new Module(id);
    mocked.filename = id;
    mocked.loaded = true;
    mocked.exports = exports;
    require.cache[id] = mocked;
  }
  delete require.cache[target];
  try {
    const handler = require(target).handler;
    return {
      handler,
      restore() {
        delete require.cache[target];
        if (originalTarget) require.cache[target] = originalTarget;
        for (const [id, original] of originals) {
          if (original) require.cache[id] = original;
          else delete require.cache[id];
        }
      }
    };
  } catch (error) {
    delete require.cache[target];
    if (originalTarget) require.cache[target] = originalTarget;
    for (const [id, original] of originals) {
      if (original) require.cache[id] = original;
      else delete require.cache[id];
    }
    throw error;
  }
}

function makeStore(initial = {}) {
  const data = new Map(Object.entries(initial).map(([key, value]) => [key, clone(value)]));
  const writes = [];
  let saves = 0;
  return {
    data,
    writes,
    get saves() { return saves; },
    module: {
      getJson: async key => clone(data.get(key) || null),
      saveClient: async client => {
        saves++;
        const key = 'clients/' + client.id;
        data.set(key, clone(client));
        writes.push(key);
        if (client.twilio_number) writes.push('clients/index');
        writes.push('clients/ids');
      },
      listClients: async () => [],
      listConvos: async () => [],
      getConvo: async () => null,
      putJson: async (key, value) => {
        writes.push(key);
        data.set(key, clone(value));
      },
      deleteKey: async key => data.delete(key)
    }
  };
}

function withEnv(values) {
  const originals = new Map();
  for (const [key, value] of Object.entries(values)) {
    originals.set(key, process.env[key]);
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of originals) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function termsHandler(store, send = async () => ({ ok: true }), sendFounderText = async () => ({ skipped: true })) {
  const loaded = loadHandler(paths.termsAccept, {
    [paths.store]: store.module,
    [paths.mail]: { send },
    [paths.alerts]: { sendFounderText }
  });
  return loaded;
}

function request(method, query = {}, fields = {}, options = {}) {
  const body = new URLSearchParams(fields).toString();
  return {
    httpMethod: method,
    queryStringParameters: query,
    headers: options.headers || {},
    body: method === 'POST' && options.base64 ? Buffer.from(body).toString('base64') : body,
    isBase64Encoded: !!options.base64
  };
}

function assertHeaders(result) {
  assert.equal(result.headers['Cache-Control'], 'no-store');
  assert.equal(result.headers['X-Robots-Tag'], 'noindex');
  assert.equal(result.headers['Content-Type'], 'text/html; charset=utf-8');
}

test('T-TERMS-GET-TOKEN-404', async () => {
  const store = makeStore({ 'clients/shop': { id: 'shop', terms_token: 'secret' } });
  const loaded = termsHandler(store);
  try {
    for (const query of [{ c: 'shop' }, { c: 'shop', t: 'wrong' }, { c: 'shop', t: 'secrex' }]) {
      const result = await loaded.handler(request('GET', query));
      assert.equal(result.statusCode, 404);
      assert.equal(result.body, 'Link not found');
      assertHeaders(result);
    }
    assert.equal(store.saves, 0);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-TOKEN-404', async () => {
  const store = makeStore({ 'clients/shop': { id: 'shop', terms_token: 'secret' } });
  const loaded = termsHandler(store);
  try {
    for (const fields of [
      { c: 'shop', full_name: 'Owner', agree: 'yes' },
      { c: 'shop', t: 'wrong' },
      { c: 'shop', t: 'secrex', full_name: 'Owner', agree: 'yes' }
    ]) {
      const result = await loaded.handler(request('POST', {}, fields));
      assert.equal(result.statusCode, 404);
      assert.equal(result.body, 'Link not found');
      assertHeaders(result);
    }
    assert.equal(store.saves, 0);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-VERSION-MISMATCH-409', async () => {
  const original = { id: 'shop', business_name: 'Shop Plumbing', terms_token: 'secret' };
  const store = makeStore({ 'clients/shop': original });
  const loaded = termsHandler(store);
  try {
    for (const fields of [
      { c: 'shop', t: 'secret', version: '2025-12-09', full_name: 'Owner Name', agree: 'yes' },
      { c: 'shop', t: 'secret', full_name: 'Owner Name', agree: 'yes' }
    ]) {
      const result = await loaded.handler(request('POST', {}, fields));
      assert.equal(result.statusCode, 409);
      assert.match(result.body, /The terms were updated since you opened this page\. Please review and agree again\./);
      assert.match(result.body, /name="version" value="2026-12-20"/);
      assertHeaders(result);
    }
    assert.equal(store.saves, 0);
    assert.equal(store.writes.length, 0);
    assert.deepEqual(store.data.get('clients/shop'), original);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-GET-ESCAPES-CLIENT', async () => {
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: '<script>alert(1)</script>',
      terms_token: 'secret'
    }
  });
  const loaded = termsHandler(store);
  try {
    const result = await loaded.handler(request('GET', { c: 'shop', t: 'secret' }));
    assert.equal(result.statusCode, 200);
    assertHeaders(result);
    assert.match(result.body, /Terms for &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(result.body, /Terms of Use \(version 2026-12-20\)/);
    assert.match(result.body, /name="version" value="2026-12-20"/);
    assert.match(result.body, /The first 10 shops pay \$197\/month, locked in as long as you stay\. No setup fee\. No minute limit and no per-minute charges\. Nothing is charged until your first real job is booked\. If no job is booked within 30 days of going live, you owe nothing\. No contract, cancel anytime\./);
    assert.match(result.body, /href="\/terms\.html" target="_blank"/);
    assert.match(result.body, /name="full_name" type="text"[^>]*required/);
    assert.match(result.body, /name="agree" type="checkbox" value="yes" required/);
    assert.doesNotMatch(result.body, /<script>alert\(1\)<\/script>/);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-VALIDATION-SAVES-NOTHING', async () => {
  const original = { id: 'shop', business_name: 'Shop Plumbing', terms_token: 'secret' };
  const store = makeStore({ 'clients/shop': original });
  const loaded = termsHandler(store);
  try {
    for (const fields of [
      { c: 'shop', t: 'secret', version: '2026-12-20', full_name: '', agree: 'yes' },
      { c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'Owner Name' },
      { c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'A', agree: 'yes' },
      { c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'x'.repeat(101), agree: 'yes' }
    ]) {
      const result = await loaded.handler(request('POST', {}, fields));
      assert.equal(result.statusCode, 400);
      assert.match(result.body, /role="alert"/);
      assert.match(result.body, /<form action="\/accept" method="post">/);
      assertHeaders(result);
    }
    assert.equal(store.saves, 0);
    assert.equal(store.writes.length, 0);
    assert.deepEqual(store.data.get('clients/shop'), original);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-SAVES-AND-EMAILS', async () => {
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      terms_token: 'secret',
      twilio_number: '+13185550123'
    }
  });
  const sent = [];
  const texts = [];
  const restoreEnv = withEnv({ OWNER_SMS_EMAIL: 'jacob@example.com' });
  const loaded = termsHandler(store, async message => {
    sent.push(message);
    return { ok: true };
  }, async body => {
    texts.push(body);
    return { ok: true };
  });
  const userAgent = 'Browser/'.padEnd(340, 'x');
  try {
    const result = await loaded.handler(request('POST', {}, {
      c: 'shop',
      t: 'secret',
      version: '2026-12-20',
      full_name: '  <script>Owner</script>  ',
      agree: 'yes'
    }, {
      base64: true,
      headers: {
        'x-nf-client-connection-ip': '203.0.113.8',
        'x-forwarded-for': '198.51.100.2, 198.51.100.3',
        'user-agent': userAgent
      }
    }));
    const saved = store.data.get('clients/shop');
    assert.equal(result.statusCode, 200);
    assertHeaders(result);
    assert.match(result.body, /Accepted by &lt;script&gt;Owner&lt;\/script&gt; on \d{4}-\d{2}-\d{2}/);
    assert.doesNotMatch(result.body, /<form/);
    assert.equal(saved.terms_acceptance.version, '2026-12-20');
    assert.equal(saved.terms_acceptance.name, '<script>Owner</script>');
    assert.match(saved.terms_acceptance.accepted_at, /^\d{4}-\d\d-\d\dT.*Z$/);
    assert.equal(saved.terms_acceptance.ip, '203.0.113.8');
    assert.equal(saved.terms_acceptance.user_agent.length, 300);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'jacob@example.com');
    assert.equal(sent[0].subject, 'Terms accepted: Shop Plumbing by <script>Owner</script>');
    assert.deepEqual(texts, ['Signed up: Shop Plumbing accepted the terms (<script>Owner</script>).']);
    assert.equal(store.saves, 0);
    assert.deepEqual(store.writes, ['clients/shop']);
  } finally {
    loaded.restore();
    restoreEnv();
  }
});

test('T-TERMS-POST-FORWARDED-IP-FALLBACK', async () => {
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      terms_token: 'secret',
      twilio_number: '+13185550123'
    }
  });
  const loaded = termsHandler(store);
  try {
    const result = await loaded.handler(request('POST', {}, {
      c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'Owner Name', agree: 'yes'
    }, { headers: { 'x-forwarded-for': '198.51.100.2, 198.51.100.3' } }));
    assert.equal(result.statusCode, 200);
    assert.equal(store.data.get('clients/shop').terms_acceptance.ip, '198.51.100.2');
    assert.deepEqual(store.writes, ['clients/shop']);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-REPEAT-DOES-NOT-OVERWRITE', async () => {
  const acceptedAt = '2026-01-02T03:04:05.000Z';
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      terms_token: 'secret',
      terms_acceptance: { version: '2026-12-20', accepted_at: acceptedAt, name: 'First Owner' }
    }
  });
  let emails = 0;
  const restoreEnv = withEnv({ OWNER_SMS_EMAIL: 'jacob@example.com' });
  const loaded = termsHandler(store, async () => { emails++; });
  try {
    const result = await loaded.handler(request('POST', {}, {
      c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'Second Owner', agree: 'yes'
    }));
    assert.equal(result.statusCode, 200);
    assert.match(result.body, /Accepted by First Owner on 2026-01-02/);
    assert.equal(store.data.get('clients/shop').terms_acceptance.accepted_at, acceptedAt);
    assert.equal(store.data.get('clients/shop').terms_acceptance.name, 'First Owner');
    assert.equal(store.saves, 0);
    assert.equal(store.writes.length, 0);
    assert.equal(emails, 0);

    const getResult = await loaded.handler(request('GET', { c: 'shop', t: 'secret' }));
    assert.equal(getResult.statusCode, 200);
    assert.match(getResult.body, /Accepted by First Owner on 2026-01-02/);
    assert.doesNotMatch(getResult.body, /<form/);
  } finally {
    loaded.restore();
    restoreEnv();
  }
});

test('T-TERMS-POST-OLDER-ACCEPTANCE-HISTORY', async () => {
  const oldAcceptance = { version: '2025-01-01', accepted_at: '2025-01-02T00:00:00.000Z', name: 'Old Owner' };
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      terms_token: 'secret',
      twilio_number: '+13185550123',
      terms_acceptance: oldAcceptance,
      terms_history: [{ version: '2024-01-01', name: 'Earlier Owner' }]
    }
  });
  const loaded = termsHandler(store);
  try {
    const result = await loaded.handler(request('POST', {}, {
      c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'New Owner', agree: 'yes'
    }));
    const saved = store.data.get('clients/shop');
    assert.equal(result.statusCode, 200);
    assert.deepEqual(saved.terms_history, [
      { version: '2024-01-01', name: 'Earlier Owner' },
      oldAcceptance
    ]);
    assert.equal(saved.terms_acceptance.version, '2026-12-20');
    assert.equal(saved.terms_acceptance.name, 'New Owner');
    assert.deepEqual(store.writes, ['clients/shop']);
  } finally {
    loaded.restore();
  }
});

test('T-TERMS-POST-MAIL-FAILURE-DOES-NOT-FAIL', async () => {
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      terms_token: 'secret',
      twilio_number: '+13185550123'
    }
  });
  const restoreEnv = withEnv({ OWNER_SMS_EMAIL: 'jacob@example.com' });
  const originalError = console.error;
  console.error = () => {};
  const loaded = termsHandler(store, async () => { throw new Error('mail unavailable'); });
  try {
    const result = await loaded.handler(request('POST', {}, {
      c: 'shop', t: 'secret', version: '2026-12-20', full_name: 'Owner Name', agree: 'yes'
    }));
    assert.equal(result.statusCode, 200);
    assert.equal(store.data.get('clients/shop').terms_acceptance.name, 'Owner Name');
    assert.equal(store.saves, 0);
    assert.deepEqual(store.writes, ['clients/shop']);
  } finally {
    loaded.restore();
    restoreEnv();
    console.error = originalError;
  }
});

test('T-TERMS-OTHER-METHOD-405', async () => {
  const store = makeStore();
  const loaded = termsHandler(store);
  try {
    const result = await loaded.handler(request('DELETE'));
    assert.equal(result.statusCode, 405);
    assert.equal(result.body, 'Method Not Allowed');
    assertHeaders(result);
  } finally {
    loaded.restore();
  }
});

test('T-ADMIN-TERMS-LINK-AND-EXISTING-BEHAVIOR', async () => {
  const store = makeStore({
    'clients/shop': {
      id: 'shop',
      business_name: 'Shop Plumbing',
      twilio_number: '+13185550123',
      terms_acceptance: { version: '2026-12-20', name: 'Owner Name' }
    },
    'clients/managed': {
      id: 'managed',
      business_name: 'Managed Shop',
      twilio_subaccount_sid: 'AC_MANAGED',
      active: true
    }
  });
  const statuses = [];
  const provisionCalls = [];
  const restoreEnv = withEnv({ ADMIN_SECRET: 'admin-secret', SITE_URL: 'https://terms.example/' });
  const loaded = loadHandler(paths.clientAdmin, {
    [paths.store]: store.module,
    [paths.provision]: {
      provisionContractor: async options => {
        provisionCalls.push(options);
        return { number: '+13185550123', numberSid: 'PN_TEST', subaccountSid: 'AC_TEST' };
      },
      setSubaccountStatus: async (sid, status) => statuses.push([sid, status])
    },
    [paths.links]: { boardShortUrl: () => 'https://terms.example/b/shop-token' }
  });
  try {
    const denied = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ terms_link: { client_id: 'shop' } })
    });
    assert.equal(denied.statusCode, 403);

    const missing = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ secret: 'admin-secret', terms_link: { client_id: 'missing' } })
    });
    assert.equal(missing.statusCode, 404);

    const first = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ secret: 'admin-secret', terms_link: { client_id: 'shop' } })
    });
    const firstBody = JSON.parse(first.body);
    const savedToken = store.data.get('clients/shop').terms_token;
    assert.equal(first.statusCode, 200);
    assert.equal(firstBody.ok, true);
    assert.equal(firstBody.accepted.name, 'Owner Name');
    assert.match(savedToken, /^[a-f0-9]{32}$/);
    assert.equal(firstBody.url, `https://terms.example/accept?c=shop&t=${savedToken}`);

    const second = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ secret: 'admin-secret', terms_link: { client_id: 'shop' } })
    });
    assert.equal(JSON.parse(second.body).url, firstBody.url);
    assert.equal(store.saves, 0);
    assert.deepEqual(store.writes, ['clients/shop']);

    const provisioned = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({
        secret: 'admin-secret',
        provision: { client: { id: 'new-shop', business_name: 'New Shop' }, area_code: '318' }
      })
    });
    const provisionedBody = JSON.parse(provisioned.body);
    assert.equal(provisioned.statusCode, 200);
    assert.equal(provisionCalls.length, 1);
    assert.equal(provisionedBody.number, '+13185550123');
    assert.equal(store.data.get('clients/new-shop').twilio_subaccount_sid, 'AC_TEST');

    const suspended = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ secret: 'admin-secret', suspend: { id: 'managed' } })
    });
    const reactivated = await loaded.handler({
      httpMethod: 'POST',
      body: JSON.stringify({ secret: 'admin-secret', reactivate: { id: 'managed' } })
    });
    assert.equal(suspended.statusCode, 200);
    assert.equal(reactivated.statusCode, 200);
    assert.deepEqual(statuses, [['AC_MANAGED', 'suspended'], ['AC_MANAGED', 'active']]);
    assert.equal(store.data.get('clients/managed').active, true);
  } finally {
    loaded.restore();
    restoreEnv();
  }
});

test('T-NETLIFY-ACCEPT-REDIRECT-KEEPS-BOARD-REDIRECT', async () => {
  const config = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  assert.match(config, /\[\[redirects\]\]\s+from = "\/accept"\s+to = "\/\.netlify\/functions\/terms-accept"\s+status = 200/);
  assert.match(config, /\[\[redirects\]\]\s+from = "\/b\/\*"\s+to = "\/\.netlify\/functions\/board-link\?slug=:splat"\s+status = 200/);
});

async function main() {
  let passed = 0;
  const failures = [];
  for (const entry of tests) {
    try {
      await entry.run();
      passed++;
      console.log(`✓ ${entry.name}`);
    } catch (error) {
      failures.push({ name: entry.name, error });
      console.error(`✗ ${entry.name}: ${error.stack || error}`);
    }
  }
  console.log(`\nTerms acceptance: ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

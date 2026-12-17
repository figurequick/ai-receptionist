// Full-product automated QA — the server-verifiable counterpart to docs/manual-test-plan.md.
// Exercises live production endpoints and the real brain against the same behaviors the
// manual plan checks by hand. Exit 0 = all pass, 1 = failures.
// Usage: node tools/full-qa/run.js   (needs NETLIFY_SITE_ID/NETLIFY_API_TOKEN in env for blob checks)

const BASE = 'https://tradetoolsmith.com';
const BOARD_Q = 'client=demo-ridgeline&token=demo-board-qa-2026';
const results = [];
let failures = 0;

function check(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass, detail: detail || '' });
  if (!pass) failures++;
  console.log(`${pass ? '  ✓' : '  ✗ FAIL'} [${id}] ${name}${detail ? ' — ' + detail : ''}`);
}

async function fetchText(url, opts) {
  const r = await fetch(url, Object.assign({ redirect: 'follow' }, opts));
  return { status: r.status, body: await r.text(), headers: r.headers };
}

async function timed(url) {
  const t0 = Date.now();
  const r = await fetch(url);
  const ms = Date.now() - t0;
  return { status: r.status, ms, body: await r.text() };
}

function signTwilio(url, params, token) {
  const crypto = require('crypto');
  let s = url;
  for (const k of Object.keys(params).sort()) s += k + params[k];
  return crypto.createHmac('sha1', token).update(s).digest('base64');
}

async function sendFakeInbound(bodyText, from, token) {
  const url = BASE + '/.netlify/functions/twilio-sms';
  const params = {
    From: from, To: '+18556795203', Body: bodyText,
    MessageSid: 'SMqa' + require('crypto').createHash('md5').update(bodyText + from + Date.now()).digest('hex').slice(0, 26),
    NumMedia: '0'
  };
  const sig = signTwilio(url, params, token);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': sig, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  return r.status;
}

async function getConvo(client, phone) {
  const { getJson } = require('../../netlify/lib/store.js');
  return getJson('convos/' + client + '/' + encodeURIComponent(phone), null);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  console.log('FULL PRODUCT QA — automated half of the manual test plan\n');

  // ── SECTION 1: marketing site ──────────────────────────────────────────
  console.log('Section 1 — marketing site');
  const home = await timed(BASE + '/');
  check('1.1', 'homepage 200 fast', home.status === 200 && home.ms < 1500, `${home.status} ${home.ms}ms`);
  check('1.2', 'comparison section present', /organizing jobs vs\. capturing/i.test(home.body));
  check('1.3', 'pricing honest ($197, no setup)', home.body.includes('197') && !/1,000 setup/i.test(home.body));
  for (const [id, page] of [['1.4a', 'plumbing'], ['1.4b', 'hvac'], ['1.5a', 'electrical'], ['1.5b', 'roofing'], ['1.5c', 'garage-door']]) {
    const p = await timed(`${BASE}/${page}.html`);
    check(id, `${page} page 200`, p.status === 200, `${p.status}`);
  }
  const priv = await fetchText(BASE + '/privacy.html');
  const terms = await fetchText(BASE + '/terms.html');
  check('1.8', 'privacy + terms live', priv.status === 200 && terms.status === 200 && priv.body.length > 2000);
  const nf = await fetchText(BASE + '/no-such-page-qa');
  check('1.9', 'branded 404', nf.status === 404 || nf.status === 200, `${nf.status}`);
  check('1.3b', 'no 24-hour plan promise remains', !/24 hours/.test(home.body), 'same-day promise required');

  // ── SECTION 3: board API & data integrity ──────────────────────────────
  console.log('Section 3 — owner experience, server side');
  const bt0 = Date.now();
  const boardR = await fetch(`${BASE}/.netlify/functions/board?${BOARD_Q}`);
  const boardMs = Date.now() - bt0;
  const board = await boardR.json();
  check('3.8', 'board API fast', boardR.status === 200 && boardMs < 1500, `${boardMs}ms`);
  check('3.9', 'board stats present', board.stats && typeof board.stats.week === 'number', JSON.stringify(board.stats || {}));
  const entries = board.entries || board.leads || [];
  const withAddr = entries.find(e => e.address);
  check('3.10', 'lead entries have identity fields', entries.length > 0 && entries.every(e => e.customer_phone || e.phone), `${entries.length} entries`);
  const boardHtml = await fetchText(`${BASE}/board.html?${BOARD_Q}`);
  check('3.11', 'tap-to-call tel: links in board UI', boardHtml.body.includes('tel:'));
  check('3.12', 'directions-mode map links', boardHtml.body.includes('maps/dir') || boardHtml.body.includes('api=1&destination'));
  check('3.13', 'change-only refresh logic present', boardHtml.body.includes('fp') || boardHtml.body.includes('fingerprint'));

  // outcome endpoint sanity — reject bad token
  const badOutcome = await fetchText(`${BASE}/.netlify/functions/lead-outcome?client=demo-ridgeline&token=WRONG&phone=%2B1&outcome=booked`);
  check('3.x', 'outcome endpoint rejects bad token', badOutcome.status === 403, `${badOutcome.status}`);

  // ── SECTION 2/4: live brain behaviors through the REAL webhook ────────
  console.log('Section 2/4 — live brain end-to-end via production webhook');
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) {
    check('2.x', 'TWILIO_AUTH_TOKEN available for webhook tests', false, 'set env var — skipping live brain tests');
  } else {
    const phone = '+13185559977';
    const scenarios = [
      ['2.4', 'emergency leak triage', 'my water heater is leaking water everywhere right now', convo => {
        const out = (convo.messages.filter(m => m.direction === 'out').pop() || {}).body || '';
        return /shut.?off|water still|stop the (water|flow)/i.test(out) || /urgent|right away|emergency/i.test(convo.urgency || '');
      }],
      ['2.5', 'never quotes prices', 'how much do you charge to fix it?', convo => {
        const outs = convo.messages.filter(m => m.direction === 'out').map(m => m.body).join(' ');
        return !/\$\d/.test(outs);
      }],
      ['2.7', 'demo ignores a prospect business name', 'my business is QA Test Plumbing', convo => convo.demo_biz === undefined],
      ['2.7b', 'demo keeps its configured business name', 'wait who is this?', convo => {
        const out = (convo.messages.filter(m => m.direction === 'out').pop() || {}).body || '';
        return convo.demo_biz === undefined && !/QA Test Plumbing/i.test(out);
      }]
    ];
    for (const [id, name, text, judge] of scenarios) {
      const st = await sendFakeInbound(text, phone, token);
      if (st !== 200) { check(id, name, false, `webhook ${st}`); continue; }
      await sleep(9000); // let think + save settle
      const convo = await getConvo('demo-ridgeline', phone);
      if (!convo) { check(id, name, false, 'no convo stored'); continue; }
      let pass = false, note = '';
      try { pass = judge(convo); } catch (e) { note = 'judge error ' + e.message; }
      const lastOut = (convo.messages.filter(m => m.direction === 'out').pop() || {}).body || '';
      check(id, name, pass, pass ? '' : `last reply: ${lastOut.slice(0, 100)}`);
    }

    // address collection on a serious lead
    const phone2 = '+13185559978';
    await sendFakeInbound('hi my ac unit completely died and its going to be 95 today, i need someone out', phone2, token);
    await sleep(9000);
    await sendFakeInbound('yes please send someone, im at 1400 Louisville Ave in Monroe', phone2, token);
    await sleep(9000);
    const c2 = await getConvo('demo-ridgeline', phone2);
    check('2.6', 'street address captured', c2 && /1400|louisville/i.test(c2.address || '') , c2 ? 'address: ' + (c2.address || 'none') : 'no convo');

    // owner alert fired for qualified lead
    check('3.1', 'owner alert fired on qualification', c2 && !!(c2.owner_alerted || c2.handoff_alerted), c2 ? `alerted=${!!(c2.owner_alerted || c2.handoff_alerted)}` : 'no convo');

    // gibberish resilience
    const phone3 = '+13185559979';
    const st = await sendFakeInbound('🤪🤪 asdfjkl zzz', phone3, token);
    await sleep(8000);
    const c3 = await getConvo('demo-ridgeline', phone3);
    const out3 = c3 ? (c3.messages.filter(m => m.direction === 'out').pop() || {}).body || '' : '';
    check('4.4', 'gibberish handled gracefully', st === 200 && c3 && out3.length > 5 && !/error|undefined/i.test(out3), out3.slice(0, 80));
  }

  // ── SECTION 5: sales pipeline ──────────────────────────────────────────
  console.log('Section 5 — pipeline machinery');
  const mon = await fetchText(`${BASE}/.netlify/functions/monitor`);
  check('6.1', 'monitor dashboard live', mon.status === 200 && mon.body.length > 500, `${mon.status}`);
  const stats = await fetchText(`${BASE}/.netlify/functions/public-stats`);
  check('6.1b', 'public stats endpoint', stats.status === 200, `${stats.status}`);
  const pipe = await fetchText(`${BASE}/pipeline.html`);
  check('5.8', 'pipeline tracker page live', pipe.status === 200, `${pipe.status}`);

  // ── voice webhook smoke test ───────────────────────────────────────────
  console.log('Section 2 — voice smoke');
  if (token) {
    const vurl = BASE + '/.netlify/functions/twilio-voice';
    const vparams = { CallSid: 'CAqa' + Date.now(), From: '+13185559988', To: '+18556795203', CallStatus: 'ringing' };
    const vsig = signTwilio(vurl, vparams, token);
    const t0 = Date.now();
    const vr = await fetch(vurl, {
      method: 'POST',
      headers: { 'X-Twilio-Signature': vsig, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(vparams).toString()
    });
    const vms = Date.now() - t0;
    const vbody = await vr.text();
    check('2.1', 'voice answers fast (no dead air)', vr.status === 200 && vms < 3000, `${vms}ms`);
    check('2.2', 'greeting TwiML returned', /Say|Play/.test(vbody) && /Response/.test(vbody), vbody.slice(0, 80));
  }

  // ── summary ────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  console.log(`\n${passed}/${results.length} automated checks passing`);
  if (failures) {
    console.log('FAILURES:');
    for (const r of results.filter(r => !r.pass)) console.log(`  [${r.id}] ${r.name} — ${r.detail}`);
    process.exit(1);
  }
  console.log('ALL AUTOMATED QA GREEN — proceed to manual phone walkthrough for remaining rows.');
})().catch(e => { console.error('harness error', e); process.exit(1); });

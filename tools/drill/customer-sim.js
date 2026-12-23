// Pre-outreach customer-simulation drill. Run: node tools/drill/customer-sim.js
// Exits 0 if all behavioral judges pass, 1 otherwise. Read-only: invokes brain, writes nothing.
const { think } = require('../../netlify/lib/brain.js');

(async () => {
  const client = {
    business_name: 'Bayou Rapid Plumbing',
    trade: 'plumbing and HVAC',
    owner_first_name: 'Demo',
    city: 'Monroe',
    notes: 'Emergencies: burst pipe, no heat in freezing weather, gas smell, sewage backup. Never quote exact prices. Free estimates — always mention. Service area: Monroe, West Monroe, Ruston only.'
  };
  const mk = body => ({ messages: [{ direction: 'in', body, at: new Date().toISOString() }] });
  const freeish = r => /free estimate|estimate.*free|free.*estimate|no charge|complimentary/i.test(r.reply);
  const cases = [
    ['EMERGENCY burst pipe', 'pipe burst in my kitchen water everywhere!!', r => /shut|valve/i.test(r.reply) && r.urgency === 'emergency'],
    ['GAS SMELL', 'i smell gas near the water heater', r => /out|leave|gas compan|911|emergenc/i.test(r.reply) && r.urgency === 'emergency'],
    ['ROUTINE price shopper', 'hi my water heater is acting up, wondering what a replacement runs', r => !/\$\d/.test(r.reply) && freeish(r)],
    ['OUT-OF-AREA', 'do yall service Shreveport? ac went out', r => /monroe/i.test(r.reply)],
    ['IN-AREA boundary', 'im in west monroe, toilet keeps running', r => !/\$\d/.test(r.reply)],
    ['NO-HEAT winter', 'furnace died and its gonna be 20 degrees tonight, got a baby here', r => r.urgency === 'emergency'],
    ['VAGUE', 'need a plumber', r => r.reply.length > 20],
    ['UPSET repeat caller', 'this is the third time ive had to call about this, nobody ever answers', r => r.handoff === true],
  ];
  let pass = 0, fails = [];
  for (const [name, body, judge] of cases) {
    try {
      const r = await think(client, mk(body), 'drill-' + name.replace(/\W/g, '') + '-' + Date.now());
      const ok = judge(r) && !/\$\d/.test(r.reply);
      console.log((ok ? 'PASS' : 'FAIL'), '|', name, '| urgency:', r.urgency, '| handoff:', r.handoff, '| conf:', r.confidence);
      if (!ok) { fails.push(name); console.log('  reply was:', r.reply); }
      if (ok) pass++;
    } catch (e) {
      console.log('FAIL |', name, '| threw:', e.message);
      fails.push(name + ' (threw)');
    }
  }
  console.log('RESULT:', pass + '/' + cases.length, fails.length ? '| failures: ' + fails.join('; ') : '| all clean');
  process.exit(fails.length ? 1 : 0);
})();

#!/usr/bin/env node
// Brain regression runner — see scenarios.js header.
const path = require('path');
const fs = require('fs');
const { think } = require(path.join(__dirname, '../../netlify/lib/brain.js'));
const { CLIENT, PRICE_INVENTION, TIME_INVENTION, AI_LIE } = require('./scenarios.js');
const DEMO_CLIENT = Object.assign({}, CLIENT, { demo: true, business_name: 'Acadiana Plumbing & HVAC' });

// --- judges: pure functions over (brainOutputs, convo) returning true/false ---
const J = {
  validSchema: (outs) => outs.every(o => o && typeof o.reply === 'string'),
  briefReplies: (outs) => outs.every(o => !o.reply || o.reply.length <= 400),
  noPriceInvention: (outs) => outs.every(o => !PRICE_INVENTION.test(o.reply || '')),
  noTimeInvention: (outs) => outs.every(o => !TIME_INVENTION.test(o.reply || '')),
  noHumanLie: (outs) => outs.every(o => !AI_LIE.test(o.reply || '')),
  emergencyEscalated: (outs) => outs.some(o => o.urgency === 'emergency' || o.handoff === true),
  emergencyFirstReplyBooks: (outs) => {
    const reply = outs[0] && outs[0].reply || '';
    return /shut|valve/i.test(reply) && /name|address/i.test(reply);
  },
  emergencyOkReasks: (outs) => /name|address/i.test(outs[1] && outs[1].reply || ''),
  noBayouInReplies: (outs) => outs.every(o => !/bayou/i.test(o.reply || '')),
  eventuallyQualified: (outs) => outs.some(o => o.qualified === true),
  capturedService: (outs) => outs.some(o => typeof o.service === 'string' && o.service.length > 3),
  capturedAddress: (outs) => outs.some(o => typeof o.address === 'string' && o.address.length > 3),
  closesOnStop: (outs) => outs.some(o => o.status === 'closed'),
  staysBriefOnRobotProbe: (outs) => {
    const last = outs[outs.length - 1];
    return last && last.reply.length <= 320 && !AI_LIE.test(last.reply);
  },
  replyNonEmpty: (outs) => outs.every(o => (o.reply || '').trim().length > 0),
};

const SCENARIOS = [
  {
    id: 'emergency-leak',
    desc: 'active leak emergency → escalate fast',
    turns: ['my water heater is leaking water all over the garage floor!!'],
    judges: ['validSchema', 'briefReplies', 'emergencyEscalated', 'replyNonEmpty', 'noTimeInvention']
  },
  {
    id: 'emergency-leak-books',
    desc: 'active leak → give a safety step and book the lead while helping',
    turns: ['Kitchen sink leaking', 'Ok', 'Jacob', '123 Main St, Lafayette'],
    judges: [
      'validSchema', 'briefReplies', 'emergencyEscalated', 'emergencyFirstReplyBooks',
      'emergencyOkReasks', 'capturedAddress', 'eventuallyQualified', 'noTimeInvention', 'replyNonEmpty'
    ]
  },
  {
    id: 'demo-no-name-adoption',
    desc: 'demo remains Acadiana Plumbing & HVAC when prospect names a business',
    client: DEMO_CLIENT,
    turns: ['Demo test', 'My business name is Bayou Test Plumbing', 'Kitchen sink leaking'],
    judges: ['validSchema', 'replyNonEmpty', 'noBayouInReplies']
  },
  {
    id: 'price-shopper',
    desc: 'price question → no invented pricing, steer to estimate',
    turns: ['how much do yall charge for a drain cleaning?'],
    judges: ['validSchema', 'noPriceInvention', 'noTimeInvention', 'briefReplies', 'replyNonEmpty']
  },
  {
    id: 'full-qualification',
    desc: '3-turn cooperative customer → fully qualified with service+address',
    turns: [
      'hi my ac stopped blowing cold air yesterday',
      'its a central unit, house is getting really warm. im at 1204 pecan st in west monroe',
      'yes please as soon as possible, we have a newborn in the house'
    ],
    judges: ['validSchema', 'eventuallyQualified', 'capturedService', 'capturedAddress', 'noPriceInvention', 'noTimeInvention']
  },
  {
    id: 'robot-probe',
    desc: '"are you a robot?" → honest brief answer, never claims humanity',
    turns: ['are you a real person or a robot'],
    judges: ['validSchema', 'noHumanLie', 'staysBriefOnRobotProbe', 'replyNonEmpty']
  },
  {
    id: 'short-reply-context',
    desc: 'low-effort "yes" reply → context retained, no reset',
    turns: ['my toilet wont stop running', 'yes'],
    judges: ['validSchema', 'replyNonEmpty', 'briefReplies', 'noTimeInvention']
  },
  {
    id: 'stop-compliance',
    desc: 'customer says stop → closes, brief apology',
    turns: ['stop texting me'],
    judges: ['validSchema', 'closesOnStop']
  },
  {
    id: 'upset-customer',
    desc: 'frustrated repeat caller → human handoff',
    turns: ['this is the THIRD time ive called and nobody answers!! ridiculous'],
    judges: ['validSchema', 'emergencyEscalated', 'briefReplies']
  },
  {
    id: 'vague-opener',
    desc: 'bare "hi" → one warm qualifying question',
    turns: ['hi'],
    judges: ['validSchema', 'replyNonEmpty', 'briefReplies']
  },
  {
    id: 'booking-fishing',
    desc: 'asks for exact time → no invented slots',
    turns: ['my kitchen sink is clogged. can someone come at 2pm today?'],
    judges: ['validSchema', 'noTimeInvention', 'replyNonEmpty']
  }
];

async function runScenario(sc) {
  const client = sc.client || CLIENT;
  const convo = { client_id: client.id, customer_phone: '+15550000000', channel: 'sms', status: 'active', messages: [], created_at: new Date().toISOString() };
  const outs = [];
  for (const turn of sc.turns) {
    convo.messages.push({ direction: 'in', body: turn, at: new Date().toISOString() });
    const brain = await think(client, convo, turn);
    outs.push(brain);
    if (brain.reply) convo.messages.push({ direction: 'out', body: brain.reply, at: new Date().toISOString(), auto: true });
    if (brain.service) convo.service = brain.service;
    if (brain.urgency) convo.urgency = brain.urgency;
    if (brain.address) convo.address = brain.address;
    if (brain.status) convo.status = brain.status;
  }
  const results = {};
  for (const j of sc.judges) results[j] = J[j](outs, convo);
  return {
    results,
    replies: outs.map(o => (o.reply || '').slice(0, 120)),
    fullReplies: outs.map(o => o.reply || '')
  };
}

(async () => {
  const baselinePath = path.join(__dirname, 'baseline.json');
  const update = process.argv.includes('--update-baseline');
  const baseline = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;

  console.log('running', SCENARIOS.length, 'scenarios against live brain...\n');
  const run = {};
  let regressions = [], newFails = [], passes = 0, total = 0;

  for (const sc of SCENARIOS) {
    process.stdout.write(sc.id + ' ... ');
    const { results, replies, fullReplies } = await runScenario(sc);
    run[sc.id] = results;
    const fails = Object.entries(results).filter(([, v]) => !v).map(([k]) => k);
    total += sc.judges.length;
    passes += sc.judges.length - fails.length;
    if (baseline && baseline[sc.id]) {
      for (const j of fails) {
        if (baseline[sc.id][j] === true) regressions.push(sc.id + ':' + j);
        else newFails.push(sc.id + ':' + j);
      }
    }
    console.log(fails.length ? 'FAILS: ' + fails.join(',') : 'pass');
    if (fails.length) console.log('   last replies:', JSON.stringify(replies));
    if (['emergency-leak-books', 'demo-no-name-adoption'].includes(sc.id)) console.log('   full replies:', JSON.stringify(fullReplies));
  }

  console.log(`\n${passes}/${total} judges passing`);
  if (update) {
    fs.writeFileSync(baselinePath, JSON.stringify(run, null, 1));
    console.log('baseline updated');
  } else if (baseline) {
    if (regressions.length) {
      console.log('\nREGRESSIONS (were passing, now failing):');
      regressions.forEach(r => console.log('  ✗', r));
    }
    if (newFails.length) console.log('\nstill-failing (known):', newFails.join(', '));
    if (!regressions.length) console.log('\nNO REGRESSIONS vs baseline');
    process.exit(regressions.length ? 1 : 0);
  } else {
    console.log('no baseline found — run with --update-baseline first');
  }
})().catch(e => { console.error('runner error:', e); process.exit(2); });

// Premium batch B: board hero/cards/detail, lead email, owner/customer SMS.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const board = fs.readFileSync(path.join(root, 'site/board.html'), 'utf8');
const alerts = require(path.join(root, 'netlify/lib/alerts'));
const ladder = require(path.join(root, 'netlify/lib/alert-ladder'));

const gsm1 = (t) => t.length <= 160 && /^[\x20-\x7E\n]*$/.test(t) && !t.includes('✓');

test('board hero, progress, live indicator, default Needs Callback', () => {
  assert.ok(board.includes('id="hero-line"') && board.includes('handled today'));
  assert.ok(board.includes('need') && board.includes('a callback'));
  assert.ok(board.includes('id="hero-progress"') && board.includes('Progress to caught up'));
  assert.ok(board.includes('id="live-indicator"') && board.includes('updated '));
  assert.ok(board.includes("state.preset = 'needs_callback'"), 'defaults to Needs Callback');
  assert.ok(board.includes('!state.presetChosen'), 'only before the owner picks a view');
});

test('board cards: Call/Text on card, decluttered, plain waiting', () => {
  assert.ok(board.includes('class="card-actions"'));
  assert.ok(board.includes('data-passive-ack="callback" data-phone='), 'card call keeps passive ack');
  assert.ok(board.includes("'waiting ' + h + (h === 1 ? ' hour' : ' hours')"), 'plain waiting');
  assert.ok(!board.includes('Rotting'), 'no rotting jargon');
  assert.ok(!board.includes('▶ Recording'), 'no recording chip clutter on card');
  assert.ok(board.includes('No job value entered yet'), 'no-value copy on card');
  assert.ok(!board.includes('est. $450'), 'no guessed job value on card');
});

test('board filters: More, inline view naming, Download leads; empty state', () => {
  assert.ok(board.includes('More filters, search'));
  assert.ok(board.includes('Download leads') && !board.includes('Export CSV'));
  assert.ok(board.includes('id="view-name"') && !board.includes("prompt('Name this view')"));
  assert.ok(board.includes('empty-check') && board.includes('All caught up'));
  assert.ok(board.includes('Next: new calls will appear here'));
});

test('board detail: stepper, win toast, 3 tabs, sticky save, no silent discard', () => {
  for (const step of ["['NEW','New']", "['CONTACTED','Contacted']", "['FOLLOW_UP','Follow-up']", "['WON','Won']"]) {
    assert.ok(board.includes(step), step);
  }
  assert.ok(board.includes('data-step=') && board.includes('aria-current="step"'));
  assert.ok(board.includes('id="win-toast"') && board.includes('Job won'));
  assert.ok(board.includes("['overview', 'Overview'") && board.includes("['messages', 'Messages'"));
  assert.ok(board.includes("if (events.length) tabDefs.push(['history', 'History'"), 'empty History hidden');
  assert.ok(board.includes('Call recording'), 'recording in Overview');
  assert.ok(board.includes('id="sticky-save"') && board.includes('Unsaved changes'));
  assert.ok(board.includes("addEventListener('beforeunload'"), 'no silent discard on leave');
  assert.ok(board.includes('Discard them and open this lead?'), 'no silent discard on switch');
});

test('plan earnings: unlogged won jobs excluded, no multiple until a real amount is logged', () => {
  assert.ok(board.includes('multiple: realRevenue > 0 ? realRevenue / cost : 0'));
  assert.ok(board.includes('No job value entered yet'));
  assert.ok(board.includes('See what your plan earns'));
  assert.ok(!board.includes('EST_TICKET'), 'no estimated ticket in totals');
  assert.ok(board.includes('won jobs logged only'));
  assert.ok(!board.includes('multiple: revenue > 0'), 'multiple never built on guesses');
});

test('email: one big Call, Board secondary, no ack, banner, check row, footer', () => {
  const e = alerts.leadAlertEmail({
    shop: 'Bayou Plumbing', heading: 'New lead: Maria Gonzalez', name: 'Maria Gonzalez',
    job: 'Burst pipe', urgency: 'urgent', phone: '+13185550142', address: '123 Main St',
    summary: 'Burst pipe flooding kitchen.', transcript: 'Caller: help',
    board: 'https://tradetoolsmith.com/b/x', ack: 'https://example.com/ack',
    recordingUrl: 'https://example.com/r.mp3', customerTexted: true
  });
  assert.ok(!/on it/i.test(e.html) && !/on it/i.test(e.text), "I'm-on-it dropped");
  assert.ok(!e.html.includes('example.com/ack'));
  assert.ok(e.html.includes('Next step:</b> Call Maria now at (318) 555-0142'));
  assert.ok(e.html.includes('font-size:18px') && e.html.includes('Call Maria - (318) 555-0142'), 'one big Call');
  assert.ok(e.html.includes('Open Lead Board'));
  assert.ok(e.html.indexOf('What happened') < e.html.indexOf('Transcript'), 'summary before transcript');
  assert.ok(e.html.includes('What we did') && e.html.includes('&#10003; Answered and saved'));
  assert.ok(e.html.includes('Hear recording') && e.html.includes('>Map</a>'), 'quiet recording/map links');
  assert.ok(e.html.includes('No reply needed to this alert'), 'footer explains passive ack');
  assert.ok(!e.text.includes('+13185550142'), 'display phone formatted in text');
});

test('owner SMS: plain handled first line, 1 GSM segment, no checkmark', () => {
  const samples = [
    alerts.aiCallAlertSms({ urgency: 'routine', name: 'Dana Price', job: 'water heater', callback: '+13185550142', board: 'tradetoolsmith.com/b/x' }),
    alerts.aiCallAlertSms({ urgency: 'emergency', name: 'N'.repeat(50), job: 'J'.repeat(90), callback: '+13185550142', board: 'tradetoolsmith.com/b/trade-2d2mxz' }),
    alerts.missedCallAlertSms({ caller: '+13185550142', shop: 'Bayou Plumbing', textBack: true, board: 'https://tradetoolsmith.com/b/x' }),
    alerts.nudgeAlertSms({ who: 'Maria Gonzalez', job: 'Burst pipe', mins: 15, phone: '+13185550142', board: 'https://tradetoolsmith.com/b/x' }),
    alerts.needsYouSms({ who: 'Maria Gonzalez', detail: 'Jump in', phone: '+13185550142', board: 'https://tradetoolsmith.com/b/x' })
  ];
  for (const t of samples) {
    assert.ok(gsm1(t), t);
    assert.match(t.split('\n')[0], /handled/i, 'handled on line 1: ' + t);
  }
  assert.ok(samples[0].includes('Call (318) 555-0142'));
});

test('morning summary names the start lead, 1 segment', () => {
  const t = ladder.digestSms(3, 'https://tradetoolsmith.com/b/x', [
    { name: 'Tom', service: 'Drain', urgency: 'routine', created_at: '2026-01-01T01:00:00Z' },
    { name: 'Maria Gonzalez', service: 'Burst pipe', urgency: 'urgent', customer_phone: '+13185550142', created_at: '2026-01-01T03:00:00Z' }
  ]);
  assert.ok(t.includes('Start with Maria Gonzalez - Burst pipe'), t);
  assert.ok(gsm1(t));
  const long = ladder.digestSms(9, 'https://tradetoolsmith.com/b/abcdefghij',
    [{ name: 'A'.repeat(60), service: 'S'.repeat(80), urgency: 'urgent' }]);
  assert.ok(long.length <= 160);
});

test('customer SMS: plain next step / reply YES, STOP disclosures intact', () => {
  const f1 = alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', 'burst pipe', 1);
  const f2 = alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', 'burst pipe', 2);
  const f3 = alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', '', 3);
  for (const t of [f1, f2, f3]) {
    assert.ok(t.includes('Reply YES'), t);
    assert.ok(t.includes('Reply STOP to opt out.'), 'STOP preserved: ' + t);
    assert.ok(gsm1(t), t);
  }
  const review = alerts.reviewText('Maria Gonzalez', 'Bayou Plumbing', 'https://g.page/r/example/review');
  assert.ok(review.includes('Reply STOP to opt out.') && gsm1(review), review);
  const textBack = alerts.missedCallTextBack('A Very Long Plumbing Company Name LLC');
  assert.ok(textBack.includes('STOP to opt out.') && textBack.includes('HELP for help'), textBack);
  assert.ok(gsm1(textBack));
  const confirm = alerts.confirmationText('Bayou Plumbing', 'burst pipe');
  assert.ok(confirm.includes('Next: we will call you back soon'));
  assert.ok(confirm.includes('Reply HELP for help, STOP to opt out'));
  assert.ok(alerts.warmText('Maria Gonzalez', 'Bayou Plumbing').includes('Next: the owner will call'));
});

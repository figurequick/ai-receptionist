// Lead Board shortfalls: leads-first layout, KPI/queue definition consistency,
// capitalized labels, no cookie banner on app screens, Call/Text first in detail.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const board = fs.readFileSync(path.join(root, 'site/board.html'), 'utf8');
const analytics = fs.readFileSync(path.join(root, 'site/assets/analytics.js'), 'utf8');
const boardFn = fs.readFileSync(path.join(root, 'netlify/functions/board.js'), 'utf8');

// Evaluate the board's own preset/priority helpers against mock leads.
function helpers() {
  const start = board.indexOf('var PRESET_DEFS');
  const end = board.indexOf('function filtered()');
  assert.ok(start > 0 && end > start, 'helpers present');
  const src = board.slice(start, end);
  const state = { me: 'Jacob Levy' };
  const relative = () => 'Jan 1';
  const factory = new Function('state', 'relative',
    src + '; return { presetMatch, priorityRank, labelUrgency, labelStatus, nextReason, PRESET_DEFS };');
  return factory(state, relative);
}

const now = Date.now(), h = 3600e3;
const iso = ms => new Date(now - ms).toISOString();
const leads = [
  { name: 'Maria', urgency: 'emergency', lead_status: 'NEW', created_at: iso(3 * h), assigned_to: 'Jacob Levy' },
  { name: 'James', urgency: 'urgent', lead_status: 'NEW', created_at: iso(26 * h) },
  { name: 'Priya', urgency: 'routine', lead_status: 'FOLLOW_UP', follow_up_at: iso(2 * h), created_at: iso(50 * h) },
  { name: 'Tom', urgency: 'routine', lead_status: 'CONTACTED', created_at: iso(8 * h) },
  { name: 'Sarah', urgency: 'routine', lead_status: 'WON', urgency2: 'urgent', created_at: iso(72 * h) },
  { name: 'WonUrgent', urgency: 'urgent', lead_status: 'WON', created_at: iso(80 * h) },
  { name: 'Lisa', urgency: 'routine', lead_status: 'LOST', created_at: iso(90 * h) }
];
const count = (H, preset) => leads.filter(l => H.presetMatch(l, preset)).length;

test('KPI counts use the same predicate as the queue they open', () => {
  const H = helpers();
  assert.equal(count(H, 'needs_callback'), 3, 'new + urgent + overdue follow-up, open only');
  assert.equal(count(H, 'new'), 2);
  assert.equal(count(H, 'attention'), 2, 'won urgent job does not inflate Urgent');
  assert.equal(count(H, 'follow'), 1);
  assert.equal(count(H, 'won'), 2, 'Jobs won KPI is Won only');
  assert.equal(count(H, 'closed'), 3, 'Won / Lost chip is Won + Lost');
  assert.equal(count(H, 'all'), leads.length);
  assert.equal(count(H, 'mine'), 1);
  // Frontend counts from presetMatch, not from a second server definition.
  assert.ok(board.includes("countPreset('needs_callback')"));
  assert.ok(!board.includes('stats.needs_callback'));
  // Backend stats carry the identical definitions.
  assert.ok(boardFn.includes("lead.lead_status !== 'WON' && lead.lead_status !== 'LOST' && (lead.lead_status === 'NEW'"));
  assert.ok(boardFn.includes('Definitions match the board KPIs exactly'));
  // Every KPI tile explains itself.
  for (const def of ['Open leads that are new', 'Open emergency or urgent leads', 'Jobs you won']) {
    assert.ok(board.includes(def), def);
  }
});

test('which lead first: emergency, urgent, overdue, longest-waiting new, closed last', () => {
  const H = helpers();
  const sorted = [...leads].sort((a, b) => H.priorityRank(a) - H.priorityRank(b)).map(l => l.name);
  assert.deepEqual(sorted.slice(0, 3), ['Maria', 'James', 'Priya']);
  assert.ok(sorted.indexOf('Sarah') > sorted.indexOf('Tom'), 'closed sinks below open');
  assert.match(H.nextReason(leads[0]), /^Emergency · waiting 3 hours$/);
  assert.ok(board.includes('Start here'));
  assert.ok(board.includes('Sorted by urgency, then longest waiting'));
  assert.ok(board.includes('id="next-line"'));
});

test('leads first: filters/search/saved views/performance collapsed, features preserved', () => {
  assert.ok(board.includes('<details class="controls controls-panel" id="controls-panel">'));
  assert.ok(!board.includes('id="controls-panel" open'), 'collapsed by default');
  const panel = board.slice(board.indexOf('id="controls-panel"'), board.indexOf('id="bulk-bar"'));
  for (const feature of ['id="search"', 'id="saved-views"', 'id="report-panel"', 'id="chips"',
    'id="me-row"', 'id="export-csv"', 'How your leads are doing', 'Download leads', 'id="view-name"', 'Save view']) {
    assert.ok(panel.includes(feature), feature + ' preserved inside collapsed panel');
  }
  // Detail features preserved: messages, timeline, audit, recording, assignment, ROI.
  for (const feature of ['data-panel="messages"', 'data-panel="history"', 'Call recording',
    'Full call transcript', 'id="lead-assignee"', 'id="roi-tile"', 'won-chip']) {
    assert.ok(board.includes(feature), feature);
  }
  // Compact chrome before leads.
  assert.ok(board.includes('.stat b{font-size:22px'));
  assert.ok(board.includes('@media(max-width:640px)'));
});

test('detail: Call/Text primary before tabs, tabs wrap, urgency capitalized', () => {
  const H = helpers();
  assert.equal(H.labelUrgency('emergency'), 'Emergency');
  assert.equal(H.labelUrgency('urgent'), 'Urgent');
  assert.equal(H.labelUrgency(undefined), 'Routine');
  assert.equal(H.labelStatus('FOLLOW_UP'), 'Follow-up');
  assert.ok(!board.includes("esc(lead.urgency || 'routine')"), 'no raw lowercase urgency');
  const primary = board.indexOf('class="primary-actions"');
  const tabs = board.indexOf("+ tabBar +");
  assert.ok(primary > 0 && tabs > primary, 'Call/Text render before the tab bar');
  assert.ok(board.includes('>Call</a>') && board.includes('>Text</a>'));
  assert.ok(board.includes('.tabs{flex-wrap:wrap;overflow-x:visible}'), 'tabs wrap instead of truncating');
  assert.ok(board.includes("['history', 'History'"), 'History tab replaces Timeline/Recording/Audit tabs');
  assert.ok(!board.includes("['recording', 'Recording'"), 'recording lives in Overview, not its own tab');
  assert.ok(board.includes('detail.scrollIntoView'), 'mobile tap brings detail into view');
  assert.ok(board.includes('Next step:</b>'), 'next-step banner in detail');
  assert.ok(board.includes('value="\' + esc(lead.next_step || \'\')'), 'saved next step shown in its field');
});

test('no cookie banner on app/board screens; phone format preserved', () => {
  assert.ok(analytics.includes('isAppScreen'));
  assert.ok(analytics.includes('/^\\/(board|account)(\\.html)?$/'));
  assert.ok(analytics.includes("else if (!isAppScreen && consent() !== 'no'"));
  const phone = fs.readFileSync(path.join(root, 'site/assets/phone.js'), 'utf8');
  assert.ok(phone.includes("(318) 555-0142"), 'documented display format');
  assert.ok(board.includes('ttFormatPhone(lead.phone)'));
});

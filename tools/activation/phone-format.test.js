const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { formatPhone, formatPhonesInText } = require('../../netlify/lib/phone');
const alerts = require('../../netlify/lib/alerts');

test('formatPhone: professional (318) 555-0142 from every input shape', () => {
  for (const v of ['+13185550142', '13185550142', '3185550142', '318-555-0142', '(318) 555-0142', '+1 (318) 555-0142'])
    assert.equal(formatPhone(v), '(318) 555-0142', v);
  assert.equal(formatPhone(''), '');
  assert.equal(formatPhone(null), '');
  assert.equal(formatPhone('+442071234567'), '+442071234567'); // international untouched
  assert.equal(formatPhone('+13185550142 x12'), '(318) 555-0142 x12');
});

test('formatPhonesInText: embedded numbers formatted, dial codes untouched', () => {
  assert.equal(formatPhonesInText('Call +13185550142'), 'Call (318) 555-0142');
  assert.equal(formatPhonesInText('code **61*13185550142#'), 'code **61*13185550142#');
});

test('SMS alerts: formatted callback, still one GSM segment', () => {
  const sms = alerts.aiCallAlertSms({ urgency: 'urgent', name: 'Maria Gonzalez', job: 'Burst pipe flooding kitchen', callback: '+13185550142', board: 'tradetoolsmith.com/b/trade-2d2mxz' });
  assert.ok(sms.includes('Call (318) 555-0142'));
  assert.ok(sms.length <= 160, String(sms.length));
  const worst = alerts.aiCallAlertSms({ urgency: 'emergency', name: 'Maria Gonzalez With Long Name', job: 'Burst pipe flooding the whole kitchen and hallway right now please hurry', address: '12345 Long Street Name, Monroe, LA 71201', callback: '+13185550142', board: 'tradetoolsmith.com/b/trade-2d2mxz' });
  assert.ok(worst.includes('Call (318) 555-0142') && worst.length <= 160, worst);
  for (const t of [
    alerts.missedCallAlertSms({ caller: '+13185550142', shop: 'Bayou Plumbing', board: 'https://tradetoolsmith.com/b/x' }),
    alerts.nudgeAlertSms({ who: '+13185550142', job: 'Burst pipe', mins: 15, phone: '+13185550142', board: 'tradetoolsmith.com/b/x' }),
    alerts.needsYouSms({ who: '+13185550142', detail: 'jump in', phone: '+13185550142', board: 'tradetoolsmith.com/b/x' })
  ]) assert.ok(t.includes('(318) 555-0142') && !t.includes('+1318') && t.length <= 160, t);
});

test('email: formatted display, tel: href stays E.164', () => {
  const em = alerts.leadAlertEmail({ shop: 'Bayou Plumbing', heading: 'New lead', name: '+13185550142', phone: '+13185550142', job: 'Burst pipe', urgency: 'urgent', board: 'https://tradetoolsmith.com/b/x' });
  assert.ok(em.text.includes('Call: (318) 555-0142'));
  assert.ok(em.html.includes('(318) 555-0142'));
  assert.ok(em.html.includes('href="tel:+13185550142"'));
  assert.ok(!em.text.includes('+13185550142'));
});

test('browser pages load central formatter and keep raw hrefs', () => {
  const root = path.resolve(__dirname, '..', '..');
  for (const page of ['board.html', 'account.html', 'setup.html']) {
    const html = fs.readFileSync(path.join(root, 'site', page), 'utf8');
    assert.ok(html.includes('/assets/phone.js'), page);
    assert.ok(html.includes('ttFormatPhone'), page);
  }
  const board = fs.readFileSync(path.join(root, 'site', 'board.html'), 'utf8');
  assert.ok(board.includes("href=\"tel:' + esc(lead.phone)"), 'tel href raw');
  const account = fs.readFileSync(path.join(root, 'site', 'account.html'), 'utf8');
  assert.ok(account.includes('data-forward-number'), 'forwarding dial codes raw');
});

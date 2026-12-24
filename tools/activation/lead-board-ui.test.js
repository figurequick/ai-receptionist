const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const boardHtml = fs.readFileSync(path.resolve(__dirname, '../../site/board.html'));
const lead = {
  client_id: 'shop-one',
  phone: '+13185550111',
  name: 'Pat Smith',
  service: 'No hot water',
  address: '1 Elm St, Monroe, LA',
  urgency: 'urgent',
  callback_time: 'Friday afternoon',
  summary: 'Water heater is leaking and the caller has no hot water.',
  lead_status: 'NEW',
  updated_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  notes: [],
  messages: []
};

test('Lead Board is usable on mobile and saves lead updates', async () => {
  const saves = [];
  let reads = 0;
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/.netlify/functions/board')) {
      if (request.method === 'POST') {
        let body = '';
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
          saves.push(JSON.parse(body));
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      reads++;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({
        business: 'Bayou Plumbing',
        stats: { total: 1, new: 1, attention: 1, follow_up: 0, won: 0 },
        leads: [lead]
      }));
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(boardHtml);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const base = `http://127.0.0.1:${server.address().port}`;
    await page.goto(`${base}/board.html?client=shop-one&token=token`);
    await page.locator('.lead').click();
    assert.match(await page.locator('#detail').textContent(), /Friday afternoon/);
    await page.locator('#lead-status').selectOption('FOLLOW_UP');
    await page.locator('#follow').fill('2030-01-02T09:30');
    await page.locator('#note').fill('Called and left voicemail');
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST' && response.url().includes('/.netlify/functions/board'));
    const reloadedAfterSave = page.waitForResponse(response =>
      response.request().method() === 'GET' && response.url().includes('/.netlify/functions/board'));
    await page.locator('#save').click();
    await Promise.all([saved, reloadedAfterSave]);
    assert.strictEqual(saves.length, 1);
    assert.strictEqual(saves[0].status, 'FOLLOW_UP');
    assert.strictEqual(saves[0].note, 'Called and left voicemail');
    const beforeRefresh = reads;
    const refreshed = page.waitForResponse(response =>
      response.request().method() === 'GET' && response.url().includes('/.netlify/functions/board'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await refreshed;
    assert.ok(reads > beforeRefresh, 'visibility refresh should reload board data');
    const width = await page.locator('body').evaluate(element => ({
      content: element.scrollWidth, viewport: element.clientWidth
    }));
    assert.ok(width.content <= width.viewport, JSON.stringify(width));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

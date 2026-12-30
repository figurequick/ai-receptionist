const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');

const root = path.join(__dirname, '..');
const pages = JSON.parse(fs.readFileSync(path.join(root, 'content/trades.json'), 'utf8'))
  .trades.map(item => `/${item.slug}.html`);
const port = 4175;
let server;

async function ready() {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return;
    } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('sitewide test server did not start');
}

(async () => {
  server = spawn('python3', ['-m', 'http.server', String(port), '--directory', 'site'], {
    cwd: root, stdio: 'ignore'
  });
  await ready();
  const browser = await chromium.launch({ headless: true });
  try {
    for (const viewport of [
      { width: 320, height: 844 }, { width: 360, height: 844 }, { width: 375, height: 844 },
      { width: 390, height: 844 }, { width: 768, height: 900 }, { width: 1440, height: 900 }
    ]) {
      const page = await browser.newPage({ viewport });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      for (const pathname of pages) {
        const response = await page.goto(`http://127.0.0.1:${port}${pathname}`, { waitUntil: 'domcontentloaded' });
        assert.equal(response.status(), 200, pathname);
        const width = await page.locator('body').evaluate(element => ({
          content: element.scrollWidth, viewport: element.clientWidth
        }));
        assert.ok(width.content <= width.viewport, `${pathname} overflows at ${viewport.width}px`);
        assert.equal(await page.locator('#final-form').getAttribute('action'), '/thanks.html?callback=1', pathname);
      }
      assert.deepEqual(errors, [], `browser errors at ${viewport.width}px`);
      await page.close();
    }
    console.log(`Sitewide customer pages passed: ${pages.length} pages at mobile and desktop widths.`);
  } finally {
    await browser.close();
    server.kill();
  }
})().catch(error => {
  if (server) server.kill();
  console.error(error);
  process.exitCode = 1;
});

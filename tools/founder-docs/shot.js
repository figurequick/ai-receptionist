const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome' });
  const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
  await page.goto('file:///home/ubuntu/repos/tradetoolsmith/tools/founder-docs/playbook.html');
  await page.evaluate(() => window.scrollTo(0, 2600));
  await page.screenshot({ path: '/tmp/pb-preview.png' });
  await browser.close();
})();

const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome' });
  const page = await browser.newPage({ viewport: { width: 850, height: 1100 } });
  await page.goto('file:///home/ubuntu/repos/tradetoolsmith/tools/client-docs/customer-welcome.html');
  await page.screenshot({ path: '/tmp/cw-cover.png' });
  await browser.close();
})();

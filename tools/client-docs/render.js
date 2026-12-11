const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome' });
  const page = await browser.newPage();
  await page.goto('file:///home/ubuntu/repos/tradetoolsmith/tools/client-docs/customer-welcome.html');
  await page.pdf({
    path: '/home/ubuntu/repos/tradetoolsmith/tools/client-docs/Trade-Toolsmith-Customer-Guide.pdf',
    format: 'Letter', printBackground: true, margin: { top: '20mm', bottom: '20mm', left: '18mm', right: '18mm' }
  });
  await browser.close();
  console.log('rendered');
})();

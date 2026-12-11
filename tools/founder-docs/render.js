const { chromium } = require('playwright-core');
(async () => {
  const browser = await chromium.launch({ executablePath: '/home/ubuntu/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome' });
  const page = await browser.newPage();
  await page.goto('file:///home/ubuntu/repos/tradetoolsmith/tools/founder-docs/playbook.html');
  await page.pdf({
    path: '/home/ubuntu/repos/tradetoolsmith/tools/founder-docs/Trade-Toolsmith-Playbook.pdf',
    format: 'Letter', printBackground: true, margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' }
  });
  await browser.close();
  console.log('rendered');
})();

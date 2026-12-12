import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/';
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext();
const pages = [
  'release-dispatch.html', 'route-readiness.html', 'release-media.html',
  'release-service.html', 'release-readiness.html', 'release-handover.html',
  'site-receipt.html', 'site-notice.html', 'release-audit.html', 'release-smoke.html',
];
const failures = [];
for (const name of pages) {
  const page = await context.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(BASE + name, { waitUntil: 'load' });
  await page.waitForTimeout(400);
  if (errors.length) failures.push({ name, errors });
  await page.close();
}
if (failures.length) {
  console.error(JSON.stringify(failures, null, 2));
  process.exit(1);
}
console.log('全部页面加载无控制台错误：' + pages.join('、'));
await browser.close();

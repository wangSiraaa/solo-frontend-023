import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage();   // 不注入 __visBridge
await page.goto('http://127.0.0.1:8123/#/duty', { waitUntil: 'networkidle0' });
await page.waitForFunction(() => window.__duty);
const r = await page.evaluate(() => ({
  bridge: window.__visBridge ?? null,
  testVis: window.__testVisibility ?? null,
  log: window.__duty.eventLog().map((e) => e.msg),
}));
console.log(JSON.stringify(r, null, 1));
if (r.bridge !== null) process.exitCode = 1;
else console.log('PROD-OK: 无标记时测试桥不存在，仅标准 visibilitychange 生效');
await browser.close();

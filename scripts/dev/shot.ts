import { chromium } from '@playwright/test';
// usage: tsx scripts/dev/shot.ts out.png WxH url [url2 out2 ...]
const [, , ...args] = process.argv;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (let i = 0; i < args.length; i += 3) {
  const [out, size, url] = [args[i]!, args[i + 1]!, args[i + 2]!];
  const [w, h] = size.split('x').map(Number);
  const page = await browser.newPage({ viewport: { width: w!, height: h! } });
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  page.on('console', (m) => { if (m.type() === 'error') console.error('console', m.text()); });
  await page.goto(url);
  await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: out });
  await page.close();
  console.log('saved', out);
}
await browser.close();

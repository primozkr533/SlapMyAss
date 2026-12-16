import { chromium, type Page } from '@playwright/test';
// Visual QA flow: TV + simulated phones through a full game, taking screenshots.
// usage: tsx scripts/dev/flow.ts [baseUrl] [outDir] [tvSize]
const base = process.argv[2] ?? 'http://localhost:5173';
const out = process.argv[3] ?? '/tmp/shots/flow';
const [tw, th] = (process.argv[4] ?? '1280x720').split('x').map(Number);
const [pw, ph] = (process.argv[5] ?? '390x844').split('x').map(Number);
const { mkdirSync } = await import('node:fs');
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const tvCtx = await browser.newContext({ viewport: { width: tw!, height: th! } });
const tv = await tvCtx.newPage();
tv.on('pageerror', (e) => console.error('[tv] pageerror', e.message));
tv.on('console', (m) => m.type() === 'error' && console.error('[tv]', m.text()));
await tv.goto(`${base}/tv?q=medium`);
await tv.waitForSelector('[data-testid=room-code]', { timeout: 120000 });
const code = (await tv.textContent('[data-testid=room-code]'))!.trim();
console.log('room', code);
await tv.waitForTimeout(1500);
await tv.screenshot({ path: `${out}/tv-01-lobby-empty.png` });

async function phone(name: string, avatarIdx: number): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: pw!, height: ph! }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error(`[${name}] pageerror`, e.message));
  await p.goto(`${base}/j/${code}?sim=1`);
  await p.fill('[data-testid=nickname]', name);
  await p.locator('button[aria-label]').nth(avatarIdx).click();
  await p.check('[data-testid=age]');
  return p;
}

const host = await phone('Maja', 2);
await host.screenshot({ path: `${out}/phone-01-join.png` });
await host.click('[data-testid=join]');
await host.waitForSelector('[data-testid=setup]');
await host.screenshot({ path: `${out}/phone-02-setup.png` });
await host.click('[data-testid=enable-motion]');
await host.waitForTimeout(400);
await host.screenshot({ path: `${out}/phone-03-calib-still.png` });
await host.waitForSelector('[data-testid=sim-swing]', { timeout: 15000 });
await host.screenshot({ path: `${out}/phone-04-calib-practice.png` });
await host.click('[data-testid=sim-swing]');
await host.waitForSelector('[data-testid=main]', { timeout: 15000 });

const p2 = await phone('Luka', 5);
await p2.click('[data-testid=join]');
await p2.waitForSelector('[data-testid=pending]');
await p2.screenshot({ path: `${out}/phone-05-pending.png` });
await tv.waitForTimeout(800);
await tv.screenshot({ path: `${out}/tv-02-lobby-players.png` });
await host.click('[data-testid=open-host]');
await host.waitForSelector('[data-testid=join-request]');
await host.screenshot({ path: `${out}/phone-06-host-request.png` });
await host.click('[data-testid=approve]');
await p2.waitForSelector('[data-testid=use-touch]');
await p2.click('[data-testid=use-touch]');
await p2.waitForSelector('[data-testid=main]');
// Settings: one attempt each for the screenshot run.
await host.getByRole('button', { name: '1', exact: true }).first().click();
await host.click('[data-testid=char-valentina]');
await host.waitForTimeout(600);
await host.screenshot({ path: `${out}/phone-07-host-panel.png`, fullPage: true });
await tv.waitForTimeout(2500);
await tv.screenshot({ path: `${out}/tv-03-lobby-valentina.png` });
await host.click('[data-testid=start]');
await host.click('[data-testid=close-host]');

let shotN = 4;
const finished = async () => (await host.locator('[data-testid=finished]').count()) > 0;
for (let turn = 0; turn < 6 && !(await finished()); turn++) {
  // Wait for someone's GO.
  await tv.waitForSelector('[data-testid=go]', { timeout: 60000 });
  await tv.screenshot({ path: `${out}/tv-${String(shotN++).padStart(2, '0')}-go.png` });
  const hostTurn = (await host.locator('[data-testid=swing-now]').count()) > 0;
  if (hostTurn) {
    await host.screenshot({ path: `${out}/phone-08-swing.png` });
    await host.click('[data-testid=sim-strong]');
  } else {
    await p2.waitForSelector('[data-testid=touch-pad]', { timeout: 5000 });
    await p2.screenshot({ path: `${out}/phone-09-touch.png` });
    const box = (await p2.locator('[data-testid=touch-pad] > div.relative').boundingBox())!;
    await p2.mouse.move(box.x + 40, box.y + box.height * 0.8);
    await p2.mouse.down();
    for (let i = 1; i <= 12; i++) {
      await p2.mouse.move(box.x + 40 + i * 22, box.y + box.height * 0.8 - i * 30);
      await p2.waitForTimeout(12);
    }
    await p2.mouse.up();
  }
  await tv.waitForSelector('[data-testid=score-reveal]', { timeout: 20000 });
  await tv.waitForTimeout(1500);
  await tv.screenshot({ path: `${out}/tv-${String(shotN++).padStart(2, '0')}-score.png` });
  if (hostTurn) await host.screenshot({ path: `${out}/phone-10-result.png` });
  else await p2.screenshot({ path: `${out}/phone-11-spectate.png` });
  await tv.waitForTimeout(2500);
}
await tv.waitForSelector('[data-testid=winner]', { timeout: 60000 });
await tv.waitForTimeout(2500);
await tv.screenshot({ path: `${out}/tv-${String(shotN).padStart(2, '0')}-winner.png` });
await host.screenshot({ path: `${out}/phone-12-finished.png` });
await browser.close();
console.log('done');

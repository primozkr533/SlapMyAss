/**
 * Renders the compatibility-mode sprites (front / rear / victory) from the 3D models with
 * headless Chrome + the /dev/stage viewer, then crops and stores them as WebP.
 * usage: pnpm dev (web on :5173) && tsx scripts/render-sprites.ts
 */
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const base = process.env.BASE_URL ?? 'http://localhost:5173';
const poses: Record<string, string> = {
  front: 'view=front&mode=idle&steps=40',
  rear: 'view=back&mode=idle&steps=40',
  victory: 'view=front&mode=victory&steps=70',
};
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const id of ['luna', 'valentina', 'kira']) {
  const dir = `apps/web/public/assets/characters/${id}/sprites`;
  mkdirSync(dir, { recursive: true });
  for (const [pose, q] of Object.entries(poses)) {
    const page = await browser.newPage({ viewport: { width: 720, height: 1200 } });
    await page.goto(`${base}/dev/stage?char=${id}&alpha=1&${q}`);
    await page.waitForSelector('body[data-ready="1"]', { timeout: 120000 });
    const url = await page.evaluate(() => document.querySelector('canvas')!.toDataURL('image/png'));
    const png = `/tmp/sprite-${id}-${pose}.png`;
    writeFileSync(png, Buffer.from(url.split(',')[1]!, 'base64'));
    // Crop to the alpha bounding box and encode as WebP (Pillow).
    execFileSync('python3', ['-c', `
import sys
from PIL import Image
im = Image.open(sys.argv[1]); bb = im.getchannel('A').getbbox(); im = im.crop(bb)
im.thumbnail((360, 900)); im.save(sys.argv[2], 'WEBP', quality=86, method=4)
`, png, `${dir}/${pose}.webp`]);
    console.log('sprite', id, pose);
    await page.close();
  }
}
await browser.close();

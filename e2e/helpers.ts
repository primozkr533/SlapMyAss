import { expect, type Browser, type Page } from '@playwright/test';

export async function openTv(browser: Browser, path = '/tv?q=low'): Promise<{ tv: Page; code: string }> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const tv = await ctx.newPage();
  await tv.goto(path);
  const codeEl = tv.getByTestId('room-code');
  await expect(codeEl).toBeVisible({ timeout: 90_000 });
  const code = (await codeEl.textContent())!.trim();
  return { tv, code };
}

export async function openPhone(browser: Browser, code: string, name: string, opts: { sim?: boolean } = { sim: true }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.goto(`/j/${code}${opts.sim ? '?sim=1' : ''}`);
  await p.getByTestId('nickname').fill(name);
  await p.getByTestId('age').check();
  await p.getByTestId('join').click();
  return p;
}

/** Simulated-motion calibration: stillness completes automatically, then one practice swing. */
export async function calibrateSim(p: Page): Promise<void> {
  await p.getByTestId('enable-motion').click();
  await p.getByTestId('sim-swing').click({ timeout: 20_000 });
  await expect(p.getByTestId('main')).toBeVisible({ timeout: 20_000 });
}

export async function useTouch(p: Page): Promise<void> {
  await p.getByTestId('use-touch').click();
  await expect(p.getByTestId('main')).toBeVisible();
}

export async function hostPanel(p: Page): Promise<void> {
  if (!(await p.getByTestId('host-sheet').isVisible())) await p.getByTestId('open-host').click();
}

export async function closeHost(p: Page): Promise<void> {
  if (await p.getByTestId('host-sheet').isVisible()) await p.getByTestId('close-host').click();
}

export async function touchSwipe(p: Page): Promise<void> {
  const pad = p.getByTestId('touch-pad').locator('div.relative');
  const box = (await pad.boundingBox())!;
  await p.mouse.move(box.x + 40, box.y + box.height * 0.85);
  await p.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await p.mouse.move(box.x + 40 + i * 22, box.y + box.height * 0.85 - i * 32);
    await p.waitForTimeout(12);
  }
  await p.mouse.up();
}

/**
 * Plays every turn that lands on one of `phones` until the TV shows a winner.
 * Motion phones swing with the simulator; touch phones swipe the pad.
 */
export async function playUntilWinner(tv: Page, phones: { page: Page; touch?: boolean; kind?: string }[], maxMs = 180_000): Promise<void> {
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    if (await tv.getByTestId('winner').first().isVisible()) return;
    for (const ph of phones) {
      if (ph.touch) {
        if (await ph.page.getByTestId('touch-pad').isVisible()) await touchSwipe(ph.page);
      } else if (await ph.page.getByTestId('swing-now').isVisible()) {
        const btn = ph.page.getByTestId(`sim-${ph.kind ?? 'medium'}`);
        if (await btn.isVisible()) await btn.click().catch(() => undefined);
        await ph.page.waitForTimeout(1500);
      }
    }
    await tv.waitForTimeout(250);
  }
  throw new Error('game did not finish in time');
}

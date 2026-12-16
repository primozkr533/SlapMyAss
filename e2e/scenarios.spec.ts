import { expect, test } from '@playwright/test';
import { calibrateSim, closeHost, hostPanel, openPhone, openTv, playUntilWinner, useTouch } from './helpers';

test.describe.configure({ mode: 'serial' });

test('Scenario 1: classic game, host approval, motion + touch players, rematch', async ({ browser }) => {
  const { tv, code } = await openTv(browser);
  const host = await openPhone(browser, code, 'Ana');
  await calibrateSim(host);
  await expect(tv.getByTestId('player-list')).toContainText('Ana');

  const p2 = await openPhone(browser, code, 'Bor');
  await expect(p2.getByTestId('pending')).toBeVisible();
  await hostPanel(host);
  await host.getByTestId('approve').click();
  await useTouch(p2);
  await expect(tv.getByTestId('player-list')).toContainText('Bor');

  // One attempt each, Valentina.
  await host.getByRole('button', { name: '1', exact: true }).first().click();
  await host.getByTestId('char-valentina').click();
  await host.getByTestId('start').click();
  await closeHost(host);

  await expect(tv.getByTestId('current-player')).toBeVisible({ timeout: 30_000 });
  await playUntilWinner(tv, [{ page: host, kind: 'strong' }, { page: p2, touch: true }]);
  await expect(tv.getByTestId('leaderboard').first()).toContainText('Ana');
  await expect(host.getByTestId('finished')).toBeVisible();

  // Rematch from the host phone.
  await hostPanel(host);
  await host.getByTestId('rematch').click();
  await closeHost(host);
  await expect(tv.getByTestId('current-player')).toBeVisible({ timeout: 30_000 });
});

test('Scenario 2: ten-player tournament with eliminations', async ({ browser }) => {
  test.setTimeout(480_000);
  const { tv, code } = await openTv(browser);
  const host = await openPhone(browser, code, 'Host');
  await calibrateSim(host);
  await hostPanel(host);
  for (let i = 0; i < 9; i++) await host.getByTestId('add-bot').click();
  await expect(host.getByTestId('host-panel')).toContainText('(10/10)');
  await host.getByRole('button', { name: 'Tournament' }).click();
  await host.getByTestId('start').click();
  await closeHost(host);
  await playUntilWinner(tv, [{ page: host, kind: 'strong' }], 450_000);
  await expect(tv.getByTestId('leaderboard').first()).toContainText('Host');
  await expect(tv.getByTestId('winner').first()).toBeVisible();
});

test('Scenario 3: precision and party modes', async ({ browser }) => {
  const { tv, code } = await openTv(browser);
  const host = await openPhone(browser, code, 'Pia');
  await calibrateSim(host);
  await hostPanel(host);
  await host.getByTestId('add-bot').click();
  await host.getByRole('button', { name: 'Precision' }).click();
  await host.getByTestId('start').click();
  await closeHost(host);
  await expect(tv.getByTestId('challenge')).toBeVisible({ timeout: 30_000 });
  await playUntilWinner(tv, [{ page: host, kind: 'precise' }]);

  await hostPanel(host);
  await host.getByRole('button', { name: 'New game' }).first().click();
  await host.getByRole('button', { name: 'Party' }).click();
  await host.getByTestId('start').click();
  await closeHost(host);
  await expect(tv.getByTestId('challenge')).toBeVisible({ timeout: 30_000 });
  await playUntilWinner(tv, [{ page: host, kind: 'medium' }]);
});

test('Scenario 4: phone and TV reconnect mid-game', async ({ browser }) => {
  const { tv, code } = await openTv(browser);
  const host = await openPhone(browser, code, 'Rok');
  await calibrateSim(host);
  const p2 = await openPhone(browser, code, 'Eva');
  await hostPanel(host);
  await host.getByTestId('approve').click();
  await useTouch(p2);
  await host.getByRole('button', { name: '3', exact: true }).first().click();
  await host.getByTestId('start').click();
  await closeHost(host);
  await expect(tv.getByTestId('current-player')).toBeVisible({ timeout: 30_000 });

  // Phone refresh: the session token restores the same player.
  await p2.reload();
  await expect(p2.getByTestId('main')).toBeVisible({ timeout: 20_000 });
  // TV refresh: the TV reclaims its room (same code).
  await tv.reload();
  await expect(tv.getByTestId('current-player')).toBeVisible({ timeout: 90_000 });
  // Duplicate tab of the same player takes over the session.
  const dup = await p2.context().newPage();
  await dup.goto(`/j/${code}`);
  await expect(dup.getByTestId('main')).toBeVisible({ timeout: 20_000 });
  await p2.close();
  await playUntilWinner(tv, [{ page: host, kind: 'medium' }, { page: dup, touch: true }]);
});

test('Scenario 5: device without motion sensors falls back to touch', async ({ browser }) => {
  const { tv, code } = await openTv(browser);
  const p = await openPhone(browser, code, 'Tine', { sim: false });
  await p.getByTestId('enable-motion').click();
  // Desktop Chromium exposes DeviceMotionEvent but never fires it: the probe fails and touch is offered.
  await p.getByTestId('use-touch').click({ timeout: 15_000 });
  await expect(p.getByTestId('main')).toBeVisible();
  await expect(tv.getByTestId('player-list')).toContainText('Touch');
  await hostPanel(p);
  await p.getByRole('button', { name: '1', exact: true }).first().click();
  await p.getByTestId('start').click();
  await closeHost(p);
  await playUntilWinner(tv, [{ page: p, touch: true }]);
});

test('Demo mode runs unattended', async ({ browser }) => {
  const { tv } = await openTv(browser, '/demo?q=low');
  await expect(tv.getByTestId('current-player')).toBeVisible({ timeout: 60_000 });
  await expect(tv.getByTestId('score-reveal')).toBeVisible({ timeout: 60_000 });
});

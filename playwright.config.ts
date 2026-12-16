import { defineConfig } from '@playwright/test';

/**
 * End-to-end scenarios against the production build (`pnpm build`).
 * The server runs with GAME_TIMING_SCALE=0.3 so turns are shorter; game logic is unchanged.
 * Phones use simulated motion sensors (`?sim=1`) or the touch fallback — real sensors cannot be
 * exercised in a headless browser.
 */
const PORT = Number(process.env.E2E_PORT ?? 3200);
const chrome = process.env.CHROME_PATH;

export default defineConfig({
  testDir: 'e2e',
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  fullyParallel: false,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
    launchOptions: {
      ...(chrome ? { executablePath: chrome } : {}),
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
    },
  },
  webServer: {
    command: 'node apps/server/dist/index.js',
    port: PORT,
    reuseExistingServer: false,
    env: { PORT: String(PORT), GAME_TIMING_SCALE: '0.3', HOST_GRACE_MS: '4000', LOG_LEVEL: 'warn', JOINS_PER_MINUTE: '10000', ROOMS_PER_MINUTE: '10000' },
  },
});

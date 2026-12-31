import { defineConfig, devices } from '@playwright/test';

const extraWeb = process.env.SIZHI_SNAPSHOT_BROWSERS === 'web';
const home = process.platform === 'darwin' ? process.env.SIZHI_TEST_FIREFOX_HOME : undefined;
const firefoxOptions = home ? {
  env: {
    PATH: process.env.PATH ?? '', LANG: 'en_US.UTF-8', TMPDIR: home + '/', HOME: home, CFFIXED_USER_HOME: home,
    MOZ_HEADLESS: '1', XRE_PROFILE_PATH: home + '/profile', XRE_PROFILE_LOCAL_PATH: home + '/profile',
  },
} : undefined;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: 'http://127.0.0.1:4185',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ...(extraWeb || process.env.SIZHI_SNAPSHOT_BROWSERS === '1' ? [
      { name: 'firefox', use: { ...devices['Desktop Firefox'], launchOptions: firefoxOptions },
        testMatch: extraWeb ? /(?:theme|entry-page|snapshot)\.spec\.ts$/ : /snapshot\.spec\.ts$/ },
      { name: 'webkit', use: { ...devices['Desktop Safari'] },
        testMatch: extraWeb ? /(?:theme|entry-page|narrow|model-picker|snapshot)\.spec\.ts$/ : /snapshot\.spec\.ts$/ },
    ] : []),
  ],
  webServer: {
    command: 'npm run build && node scripts/serve-dist.mjs --host 127.0.0.1 --port 4185',
    url: 'http://127.0.0.1:4185/',
    reuseExistingServer: false,
    timeout: 180_000,
  },
});

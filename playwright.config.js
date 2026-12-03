const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests',
  timeout: 30_000,
  retries: 1,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'tests/playwright-report' }]],
  use: {
    baseURL: 'http://localhost:5501',
    headless: true,
    viewport: { width: 1280, height: 720 },
    ignoreHTTPSErrors: true,
    // Capture screenshot on failure
    screenshot: 'only-on-failure',
    video: 'off',
    // Optional: use a locally installed Chromium instead of the revision pinned by
    // @playwright/test (for offline machines that can't run `playwright install`).
    launchOptions: process.env.PW_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PW_CHROMIUM_EXECUTABLE }
      : {}
  },
  // Start server before tests, on a fresh throwaway DB (never db/lumina.db).
  // reuseExistingServer is off so a running dev server — and its real DB — is
  // never silently reused; stop it before running the suite.
  webServer: {
    command: 'node scripts/test-server.js',
    url: 'http://localhost:5501/html/login.html',
    reuseExistingServer: false,
    timeout: 15_000
  }
});

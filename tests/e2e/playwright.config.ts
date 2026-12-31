import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');

dotenv.config({ path: path.join(rootDir, '.env'), override: false });

const webPort = Number(process.env.WEB_PORT ?? 5173);
const apiPort = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
const webOrigin = `http://localhost:${webPort}`;
const apiHealthUrl = `http://localhost:${apiPort}/api/v1/health`;

export default defineConfig({
  testDir: __dirname,
  outputDir: path.join(__dirname, '.artifacts'),
  globalSetup: path.join(__dirname, 'global-setup.ts'),
  globalTeardown: path.join(__dirname, 'global-teardown.ts'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: path.join(__dirname, '.report'), open: 'never' }],
  ],
  use: {
    baseURL: webOrigin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run dev:api',
      cwd: rootDir,
      url: apiHealthUrl,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        PORT: String(apiPort),
        WEB_ORIGIN: webOrigin,
        RATE_LIMIT_LOGIN_MAX: '200',
        RATE_LIMIT_GENERAL_MAX: '5000',
      },
    },
    {
      command: 'npm run dev:web',
      cwd: rootDir,
      url: `${webOrigin}/api/v1/health`,
      reuseExistingServer: true,
      timeout: 30_000,
      env: {
        ...process.env,
        WEB_PORT: String(webPort),
        API_PORT: String(apiPort),
      },
    },
  ],
});

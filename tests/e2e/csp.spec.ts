import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../../apps/web/dist');

const PHASE8_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

test.describe('Phase 8 reverse-proxy CSP verification', () => {
  if (process.env.E2E_BASE_URL) {
    test.use({ ignoreHTTPSErrors: true });
  }
  test('production build pages load with zero CSP violations under strict Phase 8 CSP headers', async ({
    page,
  }) => {
    const violations: string[] = [];

    page.on('console', (msg) => {
      const text = msg.text();
      if (
        msg.type() === 'error' &&
        (text.includes('Content Security Policy') ||
          text.includes('Content-Security-Policy') ||
          text.includes('Refused to'))
      ) {
        violations.push(text);
      }
    });

    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (e) => {
        console.error(
          `Content Security Policy violation: ${e.violatedDirective} blocked ${e.blockedURI}`,
        );
      });
    });

    const deployedBaseUrl = process.env.E2E_BASE_URL?.replace(/\/+$/, '');
    if (!deployedBaseUrl) {
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (!url.origin.startsWith('http://localhost:')) {
          await route.continue();
          return;
        }
        if (url.pathname.startsWith('/api/')) {
          await route.continue();
          return;
        }

        const relPath = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
        let filePath = path.resolve(DIST_DIR, relPath);
        if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          filePath = path.join(DIST_DIR, 'index.html');
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        const body = fs.readFileSync(filePath);
        await route.fulfill({
          status: 200,
          contentType,
          headers:
            ext === '.html'
              ? { 'content-security-policy': PHASE8_CSP }
              : {},
          body,
        });
      });
    }

    await page.goto(deployedBaseUrl ? `${deployedBaseUrl}/sign-in` : '/sign-in');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    const email = process.env.E2E_ADMIN_EMAIL ?? 'admin@acme.test';
    const password = process.env.E2E_ADMIN_PASSWORD ?? process.env.SEED_USER_PASSWORD ?? 'ReconlyDev123!';
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForURL(/\/orgs\/[0-9a-f-]+\/overview$/);

    const orgUrl = new URL(page.url()).pathname.replace(/\/overview$/, '');
    const routes = [
      `${orgUrl}/overview`,
      `${orgUrl}/imports`,
      `${orgUrl}/reconciliation`,
      `${orgUrl}/exceptions`,
      `${orgUrl}/transactions`,
      `${orgUrl}/exports`,
      `${orgUrl}/rules`,
      `${orgUrl}/audit-log`,
    ];

    for (const r of routes) {
      await page.goto(deployedBaseUrl ? `${deployedBaseUrl}${r}` : r);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('main')).toBeVisible();
    }

    expect(violations, `CSP violations detected: ${violations.join('\n')}`).toEqual([]);
  });
});

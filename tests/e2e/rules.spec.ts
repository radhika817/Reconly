import { DEFAULT_RULE_SET, type RuleSetResponse } from '@reconly/shared';
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signIn } from './support/auth';
import { loadE2eFixtures } from './support/fixtures';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCREENSHOT_DIR = path.resolve(__dirname, '../../docs/screenshots');

test.describe('Rules screen', () => {
  test('analyst sees read-only rules view without write actions', async ({ page }) => {
    const { orgId } = loadE2eFixtures();
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, 'analyst@acme.test');

    await page.goto(`/orgs/${orgId}/rules`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading', { name: 'Rules' })).toBeVisible();
    await expect(page.getByText('Active rule set')).toBeVisible();
    await expect(page.getByText('Rule set versions')).toBeVisible();
    await expect(page.getByRole('button', { name: /New version/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Activate this version/i })).toHaveCount(0);

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'rules-overview.png'),
      fullPage: true,
    });

    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByRole('heading', { name: 'Rules' })).toBeVisible();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'rules-375.png'),
      fullPage: true,
    });
  });

  test('admin can inspect diff, New version dialog, and Activate dialog without mutating DB', async ({
    page,
  }) => {
    const { orgId } = loadE2eFixtures();
    await page.setViewportSize({ width: 1280, height: 800 });
    await signIn(page, 'admin@acme.test');

    // Provide a read-only second version in GET /rule-sets so diff & activate UI can be verified and captured without writing to the dev database.
    const v1: RuleSetResponse = {
      id: '20000000-0000-4000-8000-000000000001',
      version: 1,
      config: DEFAULT_RULE_SET,
      configHash: 'a'.repeat(64),
      note: 'Seeded default rule set',
      createdBy: {
        id: '30000000-0000-4000-8000-000000000001',
        email: 'admin@acme.test',
        displayName: 'Acme Admin',
      },
      createdAt: '2026-03-01T10:00:00.000Z',
      isActive: true,
      activatedAt: '2026-03-01T10:05:00.000Z',
    };
    const v2: RuleSetResponse = {
      id: '20000000-0000-4000-8000-000000000002',
      version: 2,
      config: {
        ...DEFAULT_RULE_SET,
        amountDate: { ...DEFAULT_RULE_SET.amountDate, windowDays: 5 },
        candidates: { ...DEFAULT_RULE_SET.candidates, minScore: 7550 },
      },
      configHash: 'b'.repeat(64),
      note: 'Extended weekend settlement window',
      createdBy: v1.createdBy,
      createdAt: '2026-03-10T10:00:00.000Z',
      isActive: false,
      activatedAt: null,
    };

    await page.route(`**/api/v1/orgs/${orgId}/rule-sets?*`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ items: [v2, v1], nextCursor: null }),
      });
    });
    await page.route(`**/api/v1/orgs/${orgId}/rule-sets/active`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(v1),
      });
    });

    await page.goto(`/orgs/${orgId}/rules?version=2`, { waitUntil: 'networkidle' });
    await expect(page.getByText('Compare versions')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Rule set version comparison' })).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'rules-diff.png'),
      fullPage: true,
    });

    // Open New version dialog (do NOT submit)
    await page.getByRole('button', { name: /New version/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByLabel(/Amount & date window \(days\)/i).fill('7');
    await expect(page.getByText('5 days → 7 days')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'rules-new-version.png'),
    });

    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // Open Activate dialog (do NOT submit)
    await page.getByRole('button', { name: /Activate this version/i }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByText('What activation affects')).toBeVisible();

    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, 'rules-activate-dialog.png'),
    });

    await page.getByRole('button', { name: 'Cancel' }).click();
  });
});


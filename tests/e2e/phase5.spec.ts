/**
 * Needs: Acme org, committed transactions, a succeeded reconciliation run, and open exceptions (mutates state by creating one export).
 * Provided by: tests/e2e/support/seed-fixtures.ts (via globalSetup -> fixtures.json).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { signIn, signOut } from './support/auth';
import { loadE2eFixtures } from './support/fixtures';

const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'docs/screenshots');

async function assertNoBlockingAxe(page: import('@playwright/test').Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  const blocking = axe.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
}

test.describe('Phase 5 Step 5b: Dashboard, Transactions Explorer, and Reports/Exports', () => {
  test('analyst views dashboard, trend table, transactions explorer + drawer, creates & downloads export; auditor sees read-only views + New export button; passes axe and captures screenshots', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const acmeId = fixtures.orgId;
    await signIn(page, 'analyst@acme.test');

    // 1. Overview dashboard
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/orgs/${acmeId}/overview`);
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
    await expect(page.getByText('Outcomes in this run')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Reconciliation trends' })).toBeVisible();

    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'overview-dashboard.png') });

    // Trend table toggle
    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(
      page.getByRole('region', { name: 'Reconciliation trends data table' }),
    ).toBeVisible();
    await page.getByRole('region', { name: 'Reconciliation trends data table' }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'overview-trend-table.png') });

    // Dashboard 375px mobile screenshot
    await page.setViewportSize({ width: 375, height: 812 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'dashboard-375.png') });
    await page.setViewportSize({ width: 1280, height: 800 });

    // 2. Transactions explorer (filter kind=payment, open drawer + raw payload)
    await page.goto(`/orgs/${acmeId}/transactions?kind=payment`);
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    const txRegion = page.getByRole('region', { name: 'Transactions table' });
    await expect(txRegion).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'transactions-explorer.png') });

    // 375px transactions screenshot
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'transactions-375.png') });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Click first row -> drawer opens with Original source row
    await txRegion.locator('tbody tr').first().click();
    const drawer = page.getByRole('dialog');
    await expect(drawer).toBeVisible();
    await expect(drawer.getByText('Transaction detail')).toBeVisible();
    await drawer.getByText('Original source row').click();
    await expect(
      drawer.getByRole('region', { name: 'Original source row fields' }),
    ).toBeVisible();
    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'transaction-detail-drawer.png') });
    await drawer.getByRole('button', { name: 'Close drawer' }).click();

    // 3. Reports / Exports page
    await page.goto(`/orgs/${acmeId}/reports`);
    await expect(page.getByRole('heading', { name: 'Reports' })).toBeVisible();
    await assertNoBlockingAxe(page);

    // Open New export dialog & capture screenshot, then create one exceptions export
    await page.getByRole('button', { name: 'New export' }).click();
    const expDialog = page.getByRole('dialog');
    await expect(expDialog).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'export-dialog.png') });

    const createPromise = page.waitForResponse(
      (res) => res.url().includes(`/orgs/${acmeId}/exports`) && res.request().method() === 'POST',
    );
    await expDialog.getByRole('button', { name: 'Create export' }).click();
    const createRes = await createPromise;
    expect(createRes.status()).toBe(202);
    const createdBody = (await createRes.json()) as { export: { id: string } };
    const createdExportId = createdBody.export.id;

    // Wait for export to succeed (via polling / UI update)
    await expect(
      page.locator(`a[href="/api/v1/orgs/${acmeId}/exports/${createdExportId}/download"]`),
    ).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reports-exports.png') });

    // Verify download responds 200 with Content-Disposition attachment & text/csv
    const dlRes = await page.request.get(
      `/api/v1/orgs/${acmeId}/exports/${createdExportId}/download`,
    );
    expect(dlRes.status()).toBe(200);
    expect(dlRes.headers()['content-disposition']).toMatch(/^attachment; filename=/);
    expect(dlRes.headers()['content-type']).toContain('text/csv');
    const csvText = await dlRes.text();
    expect(csvText.split('\n')[0]).toContain('exception_id,outcome,severity');

    await signOut(page);

    // 4. Auditor sees dashboard, explorer, and New export button (cannot download analyst's export)
    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/overview`);
    await expect(page.getByText('Outcomes in this run')).toBeVisible();
    await page.goto(`/orgs/${acmeId}/transactions`);
    await expect(page.getByRole('region', { name: 'Transactions table' })).toBeVisible();
    await page.goto(`/orgs/${acmeId}/reports`);
    await expect(page.getByRole('button', { name: 'New export' })).toBeVisible();
    const auditorDl = await page.request.get(
      `/api/v1/orgs/${acmeId}/exports/${createdExportId}/download`,
    );
    expect(auditorDl.status()).toBe(404);
  });
});


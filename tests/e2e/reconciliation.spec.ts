import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import path from 'node:path';
import { getMe, signIn, signOut } from './support/auth';

const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'docs/screenshots');

async function assertNoBlockingAxe(page: import('@playwright/test').Page) {
  const axe = await new AxeBuilder({ page }).analyze();
  const blocking = axe.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
}

test.describe('Phase 3 Step 3h: Reconciliation UI', () => {
  test('analyst views run list, new run dialog, run detail, group dialog, passes axe, and captures screenshots; auditor sees no New run button', async ({
    page,
  }) => {
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;

    const runsRes = await page.request.get(`/api/v1/orgs/${acmeId}/recon-runs`);
    expect(runsRes.ok()).toBe(true);
    const runsBody = (await runsRes.json()) as {
      items: Array<{ id: string; status: string; asOf: string }>;
    };
    const succeededRun = runsBody.items.find((r) => r.status === 'succeeded');
    expect(succeededRun, 'Expected a succeeded demo recon run in dev DB').toBeDefined();

    // 1. Run list
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/orgs/${acmeId}/reconciliation`);
    await expect(page.getByRole('heading', { name: 'Reconciliation' })).toBeVisible();
    await expect(page.getByRole('button', { name: /New run/i })).toBeVisible();
    await expect(page.getByText(succeededRun!.asOf).first()).toBeVisible();

    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reconciliation-list.png') });

    // 2. New run dialog (open and close without mutating)
    await page.getByRole('button', { name: /New run/i }).click();
    const newRunDialog = page.getByRole('dialog');
    await expect(newRunDialog).toBeVisible();
    await expect(newRunDialog.getByText(/Rule set/i)).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reconciliation-new-run.png') });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 3. Run detail
    await page.goto(`/orgs/${acmeId}/reconciliation/${succeededRun!.id}`);
    await expect(page.getByRole('heading', { name: `Run as of ${succeededRun!.asOf}` })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Outcome breakdown' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Match groups' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Match groups' })).toBeVisible();

    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reconciliation-run-detail.png') });

    // 4. Filter to REQUIRES_REVIEW (or AMOUNT_MISMATCH) and open group dialog
    const reviewBtn = page.getByRole('button', { name: /Requires review/i });
    if ((await reviewBtn.count()) > 0) {
      await reviewBtn.click();
    } else {
      await page.getByRole('button', { name: /Amount mismatch/i }).click();
    }
    const groupsRegion = page.getByRole('region', { name: 'Match groups' });
    const firstDataRow = groupsRegion.locator('tbody tr').first();
    await expect(firstDataRow).toBeVisible();
    await firstDataRow.click();

    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Explanation' })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reconciliation-group-dialog.png') });
    await page.getByRole('button', { name: 'Close dialog' }).click();

    // 5. Mobile 375px view
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'reconciliation-375.png') });

    await page.setViewportSize({ width: 1280, height: 800 });
    await signOut(page);

    // 6. Auditor sees no New run button
    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/reconciliation`);
    await expect(page.getByRole('heading', { name: 'Reconciliation' })).toBeVisible();
    await expect(page.getByRole('button', { name: /New run/i })).toHaveCount(0);
  });
});

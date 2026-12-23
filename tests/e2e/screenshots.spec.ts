import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { getMe, signIn, signOut } from './support/auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const screenshotsDir = path.resolve(__dirname, '../../docs/screenshots');

test.describe('Phase 1 Step 5 Screenshots', () => {
  test('capture sign-in, error, no-access, audit log, select-org, org-switcher, and 375px views', async ({
    page,
  }) => {
    // 1. Clean sign-in (1280x800) & 375x812
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in to Reconly' })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'signin.png') });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(screenshotsDir, 'signin-375.png') });

    // 2. Sign-in error state (1280x800)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByLabel('Email').fill(`nobody+${Date.now()}@acme.test`);
    await page.getByLabel('Password', { exact: true }).fill('WrongPassword123!');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toContainText('Email or password is incorrect.');
    await page.screenshot({ path: path.join(screenshotsDir, 'signin-error.png') });

    // 3. No-access state as analyst (1280x800)
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;
    await page.goto(`/orgs/${acmeId}/audit`);
    await expect(page.getByText("You don't have access to this page")).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'no-access.png') });
    await signOut(page);

    // 4. Audit log as auditor (1280x800) & 375x812
    await signIn(page, 'auditor@acme.test');
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Audit log' }).click();
    await page.waitForURL(/\/orgs\/[^/]+\/audit$/);
    await expect(page.locator('tbody tr').first()).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'audit-log.png') });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(screenshotsDir, 'audit-log-375.png') });

    await page.setViewportSize({ width: 1280, height: 800 });
    await signOut(page);

    // 5. Select-organization & Org-switcher-open as multi@reconly.test
    await page.evaluate(() => {
      window.localStorage.removeItem('reconly.lastOrg');
    });
    await signIn(page, 'multi@reconly.test');
    await expect(page).toHaveURL(/\/select-organization$/);
    await expect(page.getByRole('heading', { name: 'Choose an organization' })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'select-organization.png') });

    await page.getByRole('button', { name: /Acme Payments Pvt Ltd/i }).click();
    await page.waitForURL(/\/orgs\/[^/]+\/overview$/);
    await page.getByRole('button', { name: /Switch organization/i }).click();
    await expect(page.getByRole('menuitem', { name: /Northwind Retail/i })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'org-switcher-open.png') });
    await page.keyboard.press('Escape');
    await signOut(page);

    // 6. Phase 2 Step 7a: Imports list, upload dialog, and import detail preview (1280x800 & 375x812)
    await signIn(page, 'analyst@acme.test');
    await page.goto(`/orgs/${acmeId}/imports`);
    await expect(page.getByRole('heading', { name: 'Imports' })).toBeVisible();
    await expect(page.locator('tbody tr').first()).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'imports-list.png') });

    await page.getByRole('button', { name: /Upload file/i }).click();
    await expect(page.getByRole('dialog', { name: 'Upload CSV file' })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'imports-upload-dialog.png') });
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Open an existing previewed/mapped batch from the list
    await page.locator('tbody tr').first().click();
    await page.waitForURL(/\/orgs\/[^/]+\/imports\/[^/]+$/);
    await expect(page.getByRole('heading', { name: 'File preview' })).toBeVisible();
    await page.screenshot({ path: path.join(screenshotsDir, 'import-detail-preview.png') });

    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(screenshotsDir, 'import-detail-375.png') });

    // 7. Phase 2 Step 7b: Mapping form & check panel (1280x800 & 375x812)
    await page.setViewportSize({ width: 1280, height: 800 });
    const listRes = await page.request.get(`/api/v1/orgs/${acmeId}/imports`);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: string; status: string; kind: string }>;
    };
    const gatewayBatch =
      listBody.items.find((b) => b.status === 'previewed' && b.kind === 'gateway') ??
      listBody.items.find((b) => b.status === 'previewed') ??
      listBody.items.find(
        (b) =>
          b.kind === 'gateway' &&
          (b.status === 'mapped' || b.status === 'validated'),
      );
    if (gatewayBatch) {
      await page.goto(`/orgs/${acmeId}/imports/${gatewayBatch.id}`);
      await expect(page.getByRole('button', { name: 'Save mapping' })).toBeVisible();
      const mappingHeading = page.getByRole('heading', { name: 'Column mapping' });
      await mappingHeading.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-mapping-gateway.png'),
      });

      const resultsHeading = page.getByRole('heading', {
        name: 'Normalization dry run',
      });
      await expect(resultsHeading).toBeVisible();
      await resultsHeading.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-mapping-results.png'),
      });

      await page.setViewportSize({ width: 375, height: 812 });
      await mappingHeading.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-mapping-375.png'),
      });
    }

    // 8. Phase 2 Step 7c: Mapping flags (previewed batch) & Validation/Commit (validated batch)
    await page.setViewportSize({ width: 1280, height: 800 });
    let previewedBatchId: string | null = null;
    for (const b of listBody.items.filter((x) => x.status === 'previewed')) {
      const mRes = await page.request.get(`/api/v1/orgs/${acmeId}/imports/${b.id}/mapping`);
      if (mRes.ok()) {
        const mBody = (await mRes.json()) as { current: { needsConfirmation: string[] } };
        if (mBody.current.needsConfirmation.length > 0) {
          previewedBatchId = b.id;
          break;
        }
      }
    }
    if (previewedBatchId) {
      await page.goto(`/orgs/${acmeId}/imports/${previewedBatchId}`);
      await expect(page.getByRole('button', { name: 'Save mapping' })).toBeVisible();
      await expect(page.getByText('Needs your confirmation').first()).toBeVisible();
      await page
        .getByRole('heading', { name: 'Column mapping' })
        .scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-mapping-flags.png'),
      });
    }

    const validatedBatch = listBody.items.find((b) => b.status === 'validated');
    if (validatedBatch) {
      await page.goto(`/orgs/${acmeId}/imports/${validatedBatch.id}`);
      const reportHeading = page.getByRole('heading', {
        name: 'Validation report',
      });
      await expect(reportHeading).toBeVisible();
      await reportHeading.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-validation-report.png'),
      });

      await page.getByRole('button', { name: 'Commit import' }).click();
      await expect(
        page.getByRole('dialog', { name: 'Commit import batch?' }),
      ).toBeVisible();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-commit-dialog.png'),
      });
      await page.getByRole('button', { name: 'Cancel' }).click();

      await page.setViewportSize({ width: 375, height: 812 });
      await reportHeading.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(screenshotsDir, 'import-validation-375.png'),
      });
    }
  });
});


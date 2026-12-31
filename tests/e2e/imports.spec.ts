/**
 * Needs: Acme org, one previewed batch (unmapped), and one validated uncommitted batch.
 * Provided by: tests/e2e/support/seed-fixtures.ts (via globalSetup -> fixtures.json).
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { signIn, signOut } from './support/auth';
import { loadE2eFixtures } from './support/fixtures';

test.describe('Phase 2 Step 7a: Imports UI & Permissions', () => {
  test('analyst sees Upload file button and passes axe checks; auditor sees list without Upload file button', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const acmeId = fixtures.orgId;
    await signIn(page, 'analyst@acme.test');

    await page.goto(`/orgs/${acmeId}/imports`);
    await expect(page.getByRole('heading', { name: 'Imports' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Upload file/i })).toBeVisible();

    const axe = await new AxeBuilder({ page }).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);

    await signOut(page);

    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/imports`);
    await expect(page.getByRole('heading', { name: 'Imports' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Upload file/i })).toHaveCount(0);
  });

  test('analyst sees mapping form with check panel and passes axe checks without saving', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const acmeId = fixtures.orgId;
    await signIn(page, 'analyst@acme.test');

    await page.goto(`/orgs/${acmeId}/imports/${fixtures.previewedBatchId}`);
    await expect(page.getByRole('heading', { name: 'Column mapping' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Normalization dry run' })).toBeVisible();

    const confirmBadges = page.getByText('Needs your confirmation');
    await expect(confirmBadges.first()).toBeVisible();

    // Assert normalized preview table renders rows
    await expect(page.getByText(/\d+\/\d+ valid/)).toBeVisible();

    const axe = await new AxeBuilder({ page }).analyze();
    const blocking = axe.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blocking, JSON.stringify(blocking, null, 2)).toEqual([]);
  });

  test('analyst sees validated report and Commit button (without clicking Commit) and previewed confirmation flags; auditor sees no action buttons', async ({
    page,
  }) => {
    const fixtures = loadE2eFixtures();
    const acmeId = fixtures.orgId;
    await signIn(page, 'analyst@acme.test');

    await page.goto(`/orgs/${acmeId}/imports/${fixtures.validatedBatchId}`);
    await expect(page.getByRole('heading', { name: 'Validation report' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Commit import' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible();

    const axeValidated = await new AxeBuilder({ page }).analyze();
    const blockingValidated = axeValidated.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blockingValidated, JSON.stringify(blockingValidated, null, 2)).toEqual([]);

    await page.goto(`/orgs/${acmeId}/imports/${fixtures.previewedBatchId}`);
    await expect(page.getByRole('button', { name: 'Save mapping' })).toBeVisible();
    await expect(page.getByText('Needs your confirmation').first()).toBeVisible();

    const axePreviewed = await new AxeBuilder({ page }).analyze();
    const blockingPreviewed = axePreviewed.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blockingPreviewed, JSON.stringify(blockingPreviewed, null, 2)).toEqual([]);

    await signOut(page);

    // Auditor sees read-only report on the validated batch with no action buttons
    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/imports/${fixtures.validatedBatchId}`);
    await expect(page.getByRole('heading', { name: 'Validation report' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Commit import/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Validate file|Run again/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Save mapping/i })).toHaveCount(0);
  });
});


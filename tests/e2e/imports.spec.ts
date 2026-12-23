import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { getMe, signIn, signOut } from './support/auth';

test.describe('Phase 2 Step 7a: Imports UI & Permissions', () => {
  test('analyst sees Upload file button and passes axe checks; auditor sees list without Upload file button', async ({
    page,
  }) => {
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;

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
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;

    const listRes = await page.request.get(`/api/v1/orgs/${acmeId}/imports`);
    expect(listRes.ok()).toBe(true);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: string; status: string; kind: string }>;
    };
    const batch =
      listBody.items.find((b) => b.status === 'previewed' && b.kind === 'gateway') ??
      listBody.items.find((b) => b.status === 'previewed') ??
      listBody.items.find(
        (b) =>
          b.kind === 'gateway' &&
          (b.status === 'mapped' || b.status === 'validated'),
      );
    expect(batch, 'Expected a previewed or mapped demo batch in dev DB').toBeDefined();

    await page.goto(`/orgs/${acmeId}/imports/${batch!.id}`);
    await expect(page.getByRole('heading', { name: 'Column mapping' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Normalization dry run' })).toBeVisible();

    if (batch!.status === 'previewed') {
      const confirmBadges = page.getByText('Needs your confirmation');
      if ((await confirmBadges.count()) > 0) {
        await expect(confirmBadges.first()).toBeVisible();
      }
    }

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
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;

    const listRes = await page.request.get(`/api/v1/orgs/${acmeId}/imports`);
    expect(listRes.ok()).toBe(true);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: string; status: string; kind: string }>;
    };

    const validatedBatch = listBody.items.find((b) => b.status === 'validated');
    expect(validatedBatch, 'Expected a validated demo batch in dev DB').toBeDefined();

    await page.goto(`/orgs/${acmeId}/imports/${validatedBatch!.id}`);
    await expect(page.getByRole('heading', { name: 'Validation report' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Commit import' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run again' })).toBeVisible();

    const axeValidated = await new AxeBuilder({ page }).analyze();
    const blockingValidated = axeValidated.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(blockingValidated, JSON.stringify(blockingValidated, null, 2)).toEqual([]);

    // Pick a previewed batch that has suggested confirmation flags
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
    expect(previewedBatchId, 'Expected a previewed batch with confirmation flags in dev DB').toBeTruthy();

    await page.goto(`/orgs/${acmeId}/imports/${previewedBatchId!}`);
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
    await page.goto(`/orgs/${acmeId}/imports/${validatedBatch!.id}`);
    await expect(page.getByRole('heading', { name: 'Validation report' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Commit import/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Validate file|Run again/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Save mapping/i })).toHaveCount(0);
  });
});


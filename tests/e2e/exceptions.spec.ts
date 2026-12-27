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

test.describe('Phase 4 Step 4b: Exceptions UI', () => {
  test('renders list, workspace, propose dialog, pending approval views, auditor read-only, passes axe, and captures screenshots', async ({
    page,
  }) => {
    // 1. Analyst views list + in_investigation workspace + propose dialog (no mutations)
    await signIn(page, 'analyst@acme.test');
    const analystMe = await getMe(page);
    const acmeId = analystMe.memberships.find((m) => m.orgName.includes('Acme'))!.orgId;

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/orgs/${acmeId}/exceptions`);
    await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Exceptions table' })).toBeVisible();
    await expect(page.getByText('Open total')).toBeVisible();

    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exceptions-list.png') });

    // Mobile 375px list screenshot
    await page.setViewportSize({ width: 375, height: 812 });
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exceptions-375.png') });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Find an in_investigation exception and a pending_approval exception via read-only GET
    const invRes = await page.request.get(
      `/api/v1/orgs/${acmeId}/exceptions?status=in_investigation&limit=10`,
    );
    expect(invRes.ok()).toBe(true);
    const invBody = (await invRes.json()) as { items: Array<{ id: string }> };
    const invEx = invBody.items[0];
    expect(invEx, 'Expected an in_investigation exception in dev DB').toBeDefined();

    const pendRes = await page.request.get(
      `/api/v1/orgs/${acmeId}/exceptions?pending=approval&limit=10`,
    );
    expect(pendRes.ok()).toBe(true);
    const pendBody = (await pendRes.json()) as { items: Array<{ id: string }> };
    const pendEx = pendBody.items[0];
    expect(pendEx, 'Expected a pending_approval exception in dev DB').toBeDefined();

    // Open in_investigation workspace as analyst
    await page.goto(`/orgs/${acmeId}/exceptions/${invEx!.id}`);
    await expect(page.getByRole('heading', { name: /Exception / })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Expected versus observed' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Related records' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Propose resolution' })).toBeVisible();

    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exception-workspace.png') });

    // Scroll to timeline and capture exception-timeline.png
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(page.getByRole('heading', { name: /Timeline/ })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exception-timeline.png') });

    // Open Propose resolution dialog, verify axe, capture screenshot, then Cancel (no submit!)
    await page.getByRole('button', { name: 'Propose resolution' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Reason')).toBeVisible();
    await assertNoBlockingAxe(page);
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exception-propose-dialog.png') });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // As proposer analyst on pending_approval exception: NO Approve button, four-eyes text visible
    await page.goto(`/orgs/${acmeId}/exceptions/${pendEx!.id}`);
    await expect(page.getByRole('heading', { name: 'Pending decision' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(
      page.getByText('You proposed this resolution, so another reviewer must decide it.'),
    ).toBeVisible();

    await signOut(page);

    // 2. As reviewer on pending_approval exception: Approve & Reject visible (do NOT click!)
    await signIn(page, 'reviewer@acme.test');
    await page.goto(`/orgs/${acmeId}/exceptions/${pendEx!.id}`);
    await expect(page.getByRole('heading', { name: 'Pending decision' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Approve' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reject' })).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOTS_DIR, 'exception-approval-reviewer.png') });

    await signOut(page);

    // 3. As auditor: zero workflow action buttons
    await signIn(page, 'auditor@acme.test');
    await page.goto(`/orgs/${acmeId}/exceptions/${invEx!.id}`);
    await expect(page.getByRole('heading', { name: 'Actions' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add note' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Propose resolution' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Assign' })).toHaveCount(0);
  });
});


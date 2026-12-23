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
});


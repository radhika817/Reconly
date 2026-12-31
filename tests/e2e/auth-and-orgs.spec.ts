import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { getMe, signIn, signOut, submitSignInForm } from './support/auth';

async function checkAccessibility(page: Page, contextLabel: string): Promise<void> {
  const results = await new AxeBuilder({ page }).analyze();
  const moderate = results.violations.filter((v) => v.impact === 'moderate');
  if (moderate.length > 0) {
    console.log(
      `[axe moderate - ${contextLabel}]:`,
      moderate.map((v) => `${v.id} (${v.nodes.length} nodes): ${v.help}`),
    );
  }
  const blocking = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    blocking,
    `Serious/critical axe violations on ${contextLabel}: ${JSON.stringify(
      blocking.map((v) => ({ id: v.id, impact: v.impact, help: v.help })),
      null,
      2,
    )}`,
  ).toEqual([]);
}

test.describe('Phase 1 Step 5: Auth, Org Switcher, Permissions & Audit Log', () => {
  test('a) Analyst: Audit log hidden in nav, direct URL shows no-access without API call', async ({
    page,
  }) => {
    await signIn(page, 'analyst@acme.test');

    const nav = page.getByRole('navigation', { name: 'Primary' });
    await expect(nav.getByRole('link', { name: 'Overview' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Audit log' })).toHaveCount(0);

    const me = await getMe(page);
    const acme = me.memberships.find((m) => m.orgName.includes('Acme'));
    expect(acme).toBeDefined();

    let auditRequestMade = false;
    page.on('request', (req) => {
      if (req.url().includes('/audit-events')) {
        auditRequestMade = true;
      }
    });

    await page.goto(`/orgs/${acme!.orgId}/audit`);
    await expect(page.getByText("You don't have access to this page")).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    expect(auditRequestMade).toBe(false);

    await checkAccessibility(page, 'no-access state');
  });

  test('b) Auditor: Audit log visible, shows real rows, and row detail displays before/after JSON', async ({
    page,
  }) => {
    await signIn(page, 'auditor@acme.test');

    const nav = page.getByRole('navigation', { name: 'Primary' });
    const auditLink = nav.getByRole('link', { name: 'Audit log' });
    await expect(auditLink).toBeVisible();
    await auditLink.click();

    await page.waitForURL(/\/orgs\/[^/]+\/audit$/);
    await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();

    await expect(page.getByRole('columnheader', { name: 'Time' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Actor' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Action' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Entity' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Request ID' })).toBeVisible();

    const rows = page.locator('tbody tr');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThan(0);

    await checkAccessibility(page, 'audit log page');

    await rows.first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Before', { exact: true })).toBeVisible();
    await expect(dialog.getByText('After', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('c) Multi-org: switches between Acme and Northwind, preserves section and updates role label', async ({
    page,
  }) => {
    await signIn(page, 'multi@reconly.test');

    if (page.url().includes('/select-organization')) {
      await checkAccessibility(page, 'select-organization page');
      await page.getByRole('button', { name: /Acme Payments Pvt Ltd/i }).click();
      await page.waitForURL(/\/orgs\/[^/]+\/overview$/);
    }

    const me = await getMe(page);
    const acme = me.memberships.find((m) => m.orgName.includes('Acme'))!;
    const northwind = me.memberships.find((m) => m.orgName.includes('Northwind'))!;
    expect(acme).toBeDefined();
    expect(northwind).toBeDefined();

    await page.goto(`/orgs/${acme.orgId}/transactions`);
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();

    const switcher = page.getByRole('button', { name: /Switch organization/i });
    await expect(switcher).toContainText('Acme Payments Pvt Ltd');
    await expect(switcher).toContainText('Analyst');

    await switcher.click();
    await expect(page.getByRole('menuitem', { name: /Acme Payments Pvt Ltd/i })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Northwind Retail/i })).toBeVisible();
    await page.getByRole('menuitem', { name: /Northwind Retail/i }).click();

    await page.waitForURL(new RegExp(`/orgs/${northwind.orgId}/transactions$`));
    await expect(switcher).toContainText('Northwind Retail');
    await expect(switcher).toContainText('Reviewer');
  });

  test('d) Wrong password: shows generic alert without revealing which field was wrong', async ({
    page,
  }) => {
    await page.goto('/sign-in');
    await checkAccessibility(page, 'sign-in page');

    const uniqueEmail = `nobody+${Date.now()}@acme.test`;
    const responsePromise = page.waitForResponse(
      (res) => res.url().includes('/api/v1/auth/login') && res.request().method() === 'POST',
    );
    await page.getByLabel('Email').fill(uniqueEmail);
    await page.getByLabel('Password', { exact: true }).fill('WrongPassword123!');
    await page.getByRole('button', { name: 'Sign in' }).click();

    const res = await responsePromise;
    expect(res.status()).toBe(401);
    const body = (await res.json()) as { code: string; detail: string; errors?: unknown[] };
    expect(body.code).toBe('invalid_credentials');
    expect(body.errors).toBeUndefined();

    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Email or password is incorrect.');
  });

  test('e) Sign out: redirects to /sign-in and Back button does not expose protected audit data', async ({
    page,
  }) => {
    await signIn(page, 'auditor@acme.test');
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Audit log' }).click();
    await page.waitForURL(/\/orgs\/[^/]+\/audit$/);
    await expect(page.locator('tbody tr').first()).toBeVisible();

    await signOut(page);
    await page.goBack();

    await page.waitForURL(/\/sign-in/);
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await checkAccessibility(page, 'sign-in desktop');
    await page.setViewportSize({ width: 375, height: 812 });
    await checkAccessibility(page, 'sign-in 375px');
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('tbody tr')).toHaveCount(0);
  });

  test('f) Non-member isolation: Northwind admin opening Acme audit URL sees plain Not Found page', async ({
    page,
  }) => {
    const acmeId = '10000000-0000-4000-8000-000000000001';
    await signIn(page, 'admin@northwind.test');

    await page.goto(`/orgs/${acmeId}/audit`);
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await expect(page.getByText("You don't have access to this page")).toHaveCount(0);
    await expect(page.getByText('Acme Payments Pvt Ltd')).toHaveCount(0);
  });

  test('g) Session expiry: clearing cookies and reloading redirects with expired notice and returns after sign-in', async ({
    page,
  }) => {
    await signIn(page, 'analyst@acme.test');
    const me = await getMe(page);
    const orgId = me.memberships[0]!.orgId;
    const targetPath = `/orgs/${orgId}/exceptions`;

    await page.goto(targetPath);
    await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();

    await page.context().clearCookies();
    await page.reload();

    await page.waitForURL(/\/sign-in/);
    await expect(
      page.getByText('Your session expired. Sign in again to continue.'),
    ).toBeVisible();

    const status = await submitSignInForm(
      page,
      'analyst@acme.test',
      process.env.SEED_USER_PASSWORD ?? '',
    );
    expect(status).toBe(200);
    await page.waitForURL(new RegExp(`${targetPath}$`));
    await expect(page.getByRole('heading', { name: 'Exceptions' })).toBeVisible();
  });

  test('h) Unsafe returnTo: query-param returnTo is ignored and post-login stays on app origin', async ({
    page,
  }) => {
    // Note: returnTo is carried in React Router location.state (and unit-tested in auth.test.tsx
    // against https://evil.test and //evil.test). Opening /sign-in with query params also never
    // leaves the app origin after sign-in.
    const expectedOrigin = `http://localhost:${process.env.WEB_PORT ?? '5173'}`;
    await page.goto('/sign-in?returnTo=https://evil.test');
    await signIn(page, 'analyst@acme.test');
    expect(new URL(page.url()).origin).toBe(expectedOrigin);

    await signOut(page);

    await page.goto('/sign-in?returnTo=//evil.test');
    await signIn(page, 'analyst@acme.test');
    expect(new URL(page.url()).origin).toBe(expectedOrigin);
  });
});


import { expect, type Page } from '@playwright/test';

export interface MePayload {
  user: {
    id: string;
    email: string;
    displayName: string;
  };
  memberships: Array<{
    orgId: string;
    orgName: string;
    role: 'admin' | 'analyst' | 'reviewer' | 'auditor';
  }>;
  csrfToken: string;
}

export function getSeedPassword(): string {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) {
    throw new Error(
      'SEED_USER_PASSWORD is not set. Ensure .env exists (copied from .env.example) and contains SEED_USER_PASSWORD.',
    );
  }
  return password;
}

export async function submitSignInForm(
  page: Page,
  email: string,
  password: string,
): Promise<number> {
  if (!page.url().includes('/sign-in')) {
    await page.goto('/sign-in');
  }

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);

  const responsePromise = page.waitForResponse(
    (res) => res.url().includes('/api/v1/auth/login') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Sign in' }).click();
  const response = await responsePromise;
  return response.status();
}

export async function signIn(page: Page, email: string): Promise<void> {
  const password = getSeedPassword();
  const status = await submitSignInForm(page, email, password);

  if (status === 429) {
    throw new Error(
      `Login for ${email} returned 429 too_many_attempts. If an API server was already running without RATE_LIMIT_LOGIN_MAX=200, stop it and re-run npm run test:e2e.`,
    );
  }
  if (status === 401) {
    throw new Error(
      `Login for ${email} returned 401 invalid_credentials. Ensure the dev database is migrated and seeded: npm run db:seed`,
    );
  }
  expect(status).toBe(200);

  await page.waitForURL(/\/(orgs\/[^/]+\/|select-organization)/);
  if (page.url().includes('/select-organization')) {
    await expect(page.getByRole('heading', { name: 'Choose an organization' })).toBeVisible();
  } else {
    await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  }
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Account menu/i }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL(/\/sign-in/);
  await expect(page.getByRole('heading', { name: 'Sign in to Reconly' })).toBeVisible();
}

export async function getMe(page: Page): Promise<MePayload> {
  const res = await page.request.get('/api/v1/me');
  expect(res.status()).toBe(200);
  return (await res.json()) as MePayload;
}


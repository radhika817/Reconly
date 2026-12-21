export const LAST_ORG_STORAGE_KEY = 'reconly.lastOrg';

export function sanitizeReturnTo(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  if (!value.startsWith('/') || value.startsWith('//')) {
    return null;
  }
  if (value === '/sign-in' || value.startsWith('/sign-in?') || value.startsWith('/sign-in#')) {
    return null;
  }
  return value;
}

export function getLastOrgId(): string | null {
  try {
    return window.localStorage.getItem(LAST_ORG_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setLastOrgId(orgId: string): void {
  try {
    window.localStorage.setItem(LAST_ORG_STORAGE_KEY, orgId);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}


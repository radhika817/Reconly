import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import {
  ROUTE_POLICY,
  enumerateExpressRoutesWithStacks,
  normalizeRoutePath,
} from './route-policy.js';

describe('Route policy coverage guard', () => {
  const app = createApp({
    checkDb: async () => true,
    pool: {} as Pool,
    env: {
      NODE_ENV: 'test',
      WEB_ORIGIN: 'http://localhost:5173',
      SESSION_IDLE_MINUTES: 30,
      SESSION_ABSOLUTE_HOURS: 12,
      TRUST_PROXY: false,
      AI_TOKEN_SECRET: 'dummy-secret-32-chars-minimum-length',
    },
    disableIpRateLimit: true,
  });

  it('classifies every registered Express route in ROUTE_POLICY with no unclassified or stale routes', () => {
    const actual = enumerateExpressRoutesWithStacks(app);
    const actualKeys = actual
      .map((r) => `${r.method} ${normalizeRoutePath(r.path)}`)
      .sort();
    const policyKeys = ROUTE_POLICY.map(
      (p) => `${p.method} ${normalizeRoutePath(p.path)}`,
    ).sort();

    expect(actualKeys).toEqual(policyKeys);
  });

  it('verifies every org_scoped route stack includes requireSession, requireOrgMembership, and matching requirePermission', () => {
    const actual = enumerateExpressRoutesWithStacks(app);
    const policyByKey = new Map(
      ROUTE_POLICY.map((p) => [`${p.method} ${normalizeRoutePath(p.path)}`, p]),
    );

    for (const route of actual) {
      const key = `${route.method} ${normalizeRoutePath(route.path)}`;
      const policy = policyByKey.get(key);
      expect(policy, `Missing policy for ${key}`).toBeDefined();
      if (policy?.category !== 'org_scoped') continue;

      const names = route.middlewares.map((m) => m.name);
      expect(names, `${key} missing requireSessionMiddleware`).toContain(
        'requireSessionMiddleware',
      );
      expect(names, `${key} missing requireOrgMembershipMiddleware`).toContain(
        'requireOrgMembershipMiddleware',
      );

      const permMw = route.middlewares.find((m) => m.name === 'requirePermissionMiddleware');
      expect(permMw, `${key} missing requirePermissionMiddleware`).toBeDefined();
      expect(permMw?.requiredPermission, `${key} permission mismatch`).toBe(
        policy.permission,
      );
    }
  });
});


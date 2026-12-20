import { describe, expect, it } from 'vitest';
import { withTenant, withUser } from './tenant.js';
import type { Pool } from 'pg';

const fakePool = {
  connect: async () => {
    throw new Error('Should not connect when validation fails');
  },
} as unknown as Pool;

describe('tenant helpers UUID validation', () => {
  it('rejects non-UUID orgId in withTenant before acquiring a connection', async () => {
    await expect(
      withTenant(
        fakePool,
        {
          userId: '11111111-1111-4111-8111-111111111111',
          orgId: 'not-a-uuid',
          role: 'analyst',
        },
        async () => 'ok',
      ),
    ).rejects.toThrow(/Invalid tenant context/);
  });

  it('rejects non-UUID userId in withTenant before acquiring a connection', async () => {
    await expect(
      withTenant(
        fakePool,
        {
          userId: 'bad-user-id',
          orgId: '22222222-2222-4222-8222-222222222222',
          role: 'analyst',
        },
        async () => 'ok',
      ),
    ).rejects.toThrow(/Invalid tenant context/);
  });

  it('rejects non-UUID userId in withUser before acquiring a connection', async () => {
    await expect(withUser(fakePool, 'bad-user-id', async () => 'ok')).rejects.toThrow(
      /Invalid userId/,
    );
  });
});


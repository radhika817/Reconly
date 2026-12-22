import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { withTenant } from '../apps/api/src/db/tenant.js';
import { createQueueClient } from '../apps/api/src/modules/jobs/jobs.queue.js';
import { createJobRegistry } from '../apps/api/src/modules/jobs/jobs.registry.js';
import { enqueueJob } from '../apps/api/src/modules/jobs/jobs.service.js';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), override: true });

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run dev-enqueue-test-job when NODE_ENV=production');
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const durationMs = Number(process.argv[2] ?? 2500);
  const steps = Number(process.argv[3] ?? 5);

  const pool = new Pool({ connectionString: databaseUrl });
  const boss = createQueueClient(databaseUrl);
  await boss.start();

  try {
    const adminRes = await pool.query<{ id: string }>(
      `SELECT id FROM users WHERE email = 'admin@acme.test' LIMIT 1`,
    );
    const adminId = adminRes.rows[0]?.id;
    if (!adminId) {
      throw new Error('Seeded user admin@acme.test not found. Run npm run db:seed first.');
    }

    const orgId = '10000000-0000-4000-8000-000000000001';
    const ctx = { userId: adminId, orgId, role: 'admin' as const };
    const registry = createJobRegistry({ includeSystemTestJobs: true });

    const job = await withTenant(pool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.echo',
        payload: { durationMs, steps, message: 'dev-demo' },
        requestId: `dev-demo-${Date.now()}`,
        boss,
        registry,
        progressTotal: steps,
      });
    });

    console.log(JSON.stringify({ orgId, jobId: job.id, status: job.status }));
  } finally {
    await boss.stop({ graceful: false });
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});


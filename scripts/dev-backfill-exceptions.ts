import 'dotenv/config';
import { Pool } from 'pg';
import { backfillExceptionsForOrg } from '../apps/api/src/modules/exceptions/exceptions.repo.js';

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run exceptions:backfill in NODE_ENV=production');
    process.exit(1);
  }

  const databaseUrl = process.env.DATABASE_URL;
  const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? databaseUrl;
  if (!databaseUrl || !migrationUrl) {
    throw new Error('DATABASE_URL and MIGRATION_DATABASE_URL are required');
  }

  const ownerPool = new Pool({ connectionString: migrationUrl });
  const appPool = new Pool({ connectionString: databaseUrl });

  try {
    const orgsRes = await ownerPool.query<{
      org_id: string;
      org_name: string;
      user_id: string;
    }>(
      `SELECT DISTINCT ON (o.id)
         o.id AS org_id,
         o.name AS org_name,
         m.user_id
       FROM organizations o
       JOIN memberships m ON m.org_id = o.id
       ORDER BY o.id, m.created_at ASC`,
    );

    for (const org of orgsRes.rows) {
      const results = await backfillExceptionsForOrg(appPool, {
        orgId: org.org_id,
        userId: org.user_id,
        role: 'analyst',
      });
      if (results.length === 0) {
        console.log(`[${org.org_name}] No unsynced succeeded runs`);
      } else {
        for (const r of results) {
          console.log(`[${org.org_name}] run ${r.runId}: ${JSON.stringify(r.counts)}`);
        }
      }
    }
  } finally {
    await appPool.end();
    await ownerPool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});


/**
 * Repeatable Dev Demo Data Loader (`npm run demo:load`)
 *
 * Generates a deterministic synthetic dataset (`seed 2026`, `volume 300`,
 * `gateway-format a`, `as-of 2026-03-31`) into `samples/generated/dev-demo`,
 * uploads the gateway and bank CSVs to Acme's "Demo Gateway" and "Demo Bank"
 * sources over the HTTP API, applies the confirmed fixture mapping profiles,
 * validates, and commits both batches.
 *
 * Idempotent & resumable: re-running continues any incomplete batch from its
 * current status and reports already-committed batches as done.
 *
 * Prerequisites:
 *   1. `docker compose up -d` (PostgreSQL running)
 *   2. `npm run db:migrate && npm run db:seed`
 *   3. API server (`npm run dev:api`) and worker (`npm run dev:worker`) running
 *   4. `SEED_USER_PASSWORD` set in `.env` (never run with `NODE_ENV=production`)
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateDatasetToDir } from '@reconly/synth';
import { mappingProfileSchema, type ImportBatch, type JobResponse } from '@reconly/shared';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

const JOB_POLL_INTERVAL_MS = 1000;
const JOB_TIMEOUT_MS = 5 * 60 * 1000;

interface SummaryRow {
  file: string;
  batchId: string;
  status: string;
  committed: number;
  skippedRejected: number;
  skippedExisting: number;
  note: string;
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run demo:load when NODE_ENV=production.');
  }
}

export async function pollJob(
  apiBase: string,
  orgId: string,
  jobId: string,
  headers: Record<string, string>,
  label: string,
): Promise<JobResponse> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await fetch(`${apiBase}/api/v1/orgs/${orgId}/jobs/${jobId}`, {
      headers,
    });
    if (!res.ok) {
      throw new Error(`Failed to poll job ${jobId}: HTTP ${res.status}`);
    }
    const job = (await res.json()) as JobResponse;
    if (job.status === 'succeeded') {
      console.log(`  [${label}] job ${jobId} succeeded`);
      return job;
    }
    if (job.status === 'failed' || job.status === 'cancelled') {
      const code = job.error?.code ?? job.status;
      throw new Error(`[${label}] job ${jobId} failed (${code}): ${job.error?.summary ?? ''}`);
    }
    const progress =
      job.progress.total !== null
        ? `${job.progress.done}/${job.progress.total}`
        : `${job.progress.done}`;
    console.log(`  [${label}] job ${jobId} ${job.status} (${progress})`);
    await new Promise((r) => setTimeout(r, JOB_POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out after 5 minutes waiting for ${label} job ${jobId}`);
}

export async function getBatch(
  apiBase: string,
  orgId: string,
  batchId: string,
  headers: Record<string, string>,
): Promise<ImportBatch> {
  const res = await fetch(`${apiBase}/api/v1/orgs/${orgId}/imports/${batchId}`, {
    headers,
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch batch ${batchId}: HTTP ${res.status}`);
  }
  return (await res.json()) as ImportBatch;
}

export async function waitForBatchPreviewed(
  apiBase: string,
  orgId: string,
  batchId: string,
  headers: Record<string, string>,
  label: string,
): Promise<ImportBatch> {
  const deadline = Date.now() + JOB_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const batch = await getBatch(apiBase, orgId, batchId, headers);
    if (batch.status === 'failed') {
      throw new Error(
        `[${label}] batch ${batchId} failed (${batch.failure?.code ?? 'unknown'})`,
      );
    }
    if (batch.status !== 'uploaded') {
      return batch;
    }
    console.log(`  [${label}] waiting for preview (status: ${batch.status})...`);
    await new Promise((r) => setTimeout(r, JOB_POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for preview on batch ${batchId}`);
}

export interface LoginSession {
  userId: string;
  csrfToken: string;
  memberships: Array<{ orgId: string; orgName: string; role: string }>;
  authHeaders: Record<string, string>;
}

export async function loginWithPassword(
  apiBase: string,
  webOrigin: string,
  email: string,
  password: string,
): Promise<LoginSession> {
  const loginRes = await fetch(`${apiBase}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: webOrigin,
    },
    body: JSON.stringify({ email, password }),
  });
  if (!loginRes.ok) {
    throw new Error(`Login failed for ${email}: HTTP ${loginRes.status}`);
  }
  const setCookie = loginRes.headers.get('set-cookie');
  const sessionCookie = setCookie ? setCookie.split(';')[0] ?? '' : '';
  const loginBody = (await loginRes.json()) as {
    user: { id: string };
    csrfToken: string;
    memberships: Array<{ orgId: string; orgName: string; role: string }>;
  };
  return {
    userId: loginBody.user.id,
    csrfToken: loginBody.csrfToken,
    memberships: loginBody.memberships,
    authHeaders: {
      Cookie: sessionCookie,
      'X-CSRF-Token': loginBody.csrfToken,
      Origin: webOrigin,
    },
  };
}

export interface ImportTarget {
  label: string;
  sourceId: string;
  fileName: string;
  filePath: string;
  profile: Record<string, unknown>;
}

export async function advanceImportToStatus(
  apiBase: string,
  orgId: string,
  authHeaders: Record<string, string>,
  target: ImportTarget,
  desiredStatus: 'previewed' | 'validated' | 'committed',
): Promise<{ batch: ImportBatch; note: string }> {
  const fileBuf = await readFile(target.filePath);
  const form = new FormData();
  form.append('sourceId', target.sourceId);
  form.append('file', new Blob([fileBuf], { type: 'text/csv' }), target.fileName);

  const uploadRes = await fetch(`${apiBase}/api/v1/orgs/${orgId}/imports`, {
    method: 'POST',
    headers: authHeaders,
    body: form,
  });
  if (!uploadRes.ok) {
    throw new Error(`Upload failed for ${target.fileName}: HTTP ${uploadRes.status}`);
  }
  const uploadBody = (await uploadRes.json()) as {
    batch: ImportBatch;
    duplicate: boolean;
    jobId: string | null;
  };

  let batch = uploadBody.batch;
  let note = uploadBody.duplicate ? `resumed from ${batch.status}` : 'uploaded';

  if (batch.status === 'failed') {
    throw new Error(
      `Batch ${batch.id} (${target.fileName}) is in failed state: ${batch.failure?.code ?? 'unknown'}`,
    );
  }

  if (batch.status === 'uploaded') {
    if (uploadBody.jobId) {
      await pollJob(apiBase, orgId, uploadBody.jobId, authHeaders, `${target.label} preview`);
    }
    batch = await waitForBatchPreviewed(apiBase, orgId, batch.id, authHeaders, target.label);
  }

  if (desiredStatus === 'previewed') {
    return { batch, note };
  }

  if (batch.status === 'previewed') {
    console.log(`  [${target.label}] applying mapping profile...`);
    const mapRes = await fetch(`${apiBase}/api/v1/orgs/${orgId}/imports/${batch.id}/mapping`, {
      method: 'PUT',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'If-Match': String(batch.version),
      },
      body: JSON.stringify({
        profile: target.profile,
        saveAsProfile: true,
      }),
    });
    if (!mapRes.ok) {
      throw new Error(`PUT mapping failed for ${batch.id}: HTTP ${mapRes.status}`);
    }
    batch = await getBatch(apiBase, orgId, batch.id, authHeaders);
  }

  if (batch.status === 'mapped') {
    console.log(`  [${target.label}] starting validation...`);
    const valRes = await fetch(`${apiBase}/api/v1/orgs/${orgId}/imports/${batch.id}/validate`, {
      method: 'POST',
      headers: authHeaders,
    });
    if (!valRes.ok) {
      throw new Error(`POST validate failed for ${batch.id}: HTTP ${valRes.status}`);
    }
    const valBody = (await valRes.json()) as { jobId: string };
    await pollJob(apiBase, orgId, valBody.jobId, authHeaders, `${target.label} validate`);
    batch = await getBatch(apiBase, orgId, batch.id, authHeaders);
  }

  if (desiredStatus === 'validated') {
    return { batch, note };
  }

  if (batch.status === 'committed') {
    console.log(`  [${target.label}] already committed (batch ${batch.id})`);
    return { batch, note: 'already done' };
  }

  if (batch.status === 'validated') {
    console.log(`  [${target.label}] starting commit...`);
    const commitRes = await fetch(`${apiBase}/api/v1/orgs/${orgId}/imports/${batch.id}/commit`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        'If-Match': String(batch.version),
      },
    });
    if (!commitRes.ok) {
      throw new Error(`POST commit failed for ${batch.id}: HTTP ${commitRes.status}`);
    }
    const commitBody = (await commitRes.json()) as { jobId: string };
    await pollJob(apiBase, orgId, commitBody.jobId, authHeaders, `${target.label} commit`);
    batch = await getBatch(apiBase, orgId, batch.id, authHeaders);
    note = 'committed';
  }

  if (batch.status === 'failed') {
    throw new Error(`Batch ${batch.id} (${target.fileName}) failed: ${batch.failure?.code ?? 'unknown'}`);
  }

  return { batch, note };
}

async function main(): Promise<void> {
  assertNotProduction();

  const apiBase = (process.env.API_BASE_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
  const webOrigin = process.env.WEB_ORIGIN ?? 'http://localhost:5173';
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) {
    throw new Error('SEED_USER_PASSWORD must be set in .env');
  }

  const outDir = path.resolve(REPO_ROOT, 'samples/generated/dev-demo');
  console.log('Generating deterministic demo dataset (seed 2026, volume 300, format a)...');
  await generateDatasetToDir({
    seed: 2026,
    volume: 300,
    gatewayFormat: 'a',
    asOf: '2026-03-31',
    outDir,
  });
  const groundTruthPath = path.join(outDir, 'ground-truth.json');

  // Authenticate as analyst@acme.test
  const session = await loginWithPassword(apiBase, webOrigin, 'analyst@acme.test', password);
  const acme = session.memberships.find((m) => m.orgName.includes('Acme'));
  if (!acme) {
    throw new Error('Acme organization membership not found for analyst@acme.test');
  }
  const { authHeaders } = session;

  // Load sources
  const sourcesRes = await fetch(`${apiBase}/api/v1/orgs/${acme.orgId}/sources`, {
    headers: authHeaders,
  });
  if (!sourcesRes.ok) {
    throw new Error(`Failed to list sources: HTTP ${sourcesRes.status}`);
  }
  const sourcesBody = (await sourcesRes.json()) as {
    items: Array<{ id: string; name: string; kind: string }>;
  };

  const demoGateway = sourcesBody.items.find((s) => s.name === 'Demo Gateway');
  const demoBank = sourcesBody.items.find((s) => s.name === 'Demo Bank');
  if (!demoGateway || !demoBank) {
    throw new Error('Expected "Demo Gateway" and "Demo Bank" sources in Acme. Run npm run db:seed.');
  }

  const gatewayProfile = mappingProfileSchema.parse(
    JSON.parse(
      await readFile(
        path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles/gateway-a.json'),
        'utf8',
      ),
    ),
  );
  const bankProfile = mappingProfileSchema.parse(
    JSON.parse(
      await readFile(
        path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles/bank.json'),
        'utf8',
      ),
    ),
  );

  const targets = [
    {
      label: 'Demo Gateway',
      sourceId: demoGateway.id,
      fileName: 'gateway-transactions.csv',
      filePath: path.join(outDir, 'gateway-transactions.csv'),
      profile: gatewayProfile,
    },
    {
      label: 'Demo Bank',
      sourceId: demoBank.id,
      fileName: 'bank-statement.csv',
      filePath: path.join(outDir, 'bank-statement.csv'),
      profile: bankProfile,
    },
  ];

  const summary: SummaryRow[] = [];

  for (const target of targets) {
    console.log(`\nProcessing ${target.fileName} -> ${target.label}...`);
    const { batch, note } = await advanceImportToStatus(
      apiBase,
      acme.orgId,
      authHeaders,
      target,
      'committed',
    );
    summary.push({
      file: target.fileName,
      batchId: batch.id,
      status: batch.status,
      committed: batch.committedRowCount ?? 0,
      skippedRejected: batch.skippedRejectedCount ?? 0,
      skippedExisting: batch.skippedExistingCount ?? 0,
      note,
    });
  }

  console.log('\nDemo load summary:');
  console.table(summary);
  console.log(`Ground truth: ${groundTruthPath}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}


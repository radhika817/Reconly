import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDatasetToDir } from '@reconly/synth';
import {
  mappingProfileSchema,
  type RuleSetResponse,
} from '@reconly/shared';
import {
  REPO_ROOT,
  advanceImportToStatus,
  loginWithPassword,
  pollJob,
} from '../../../scripts/dev-load-demo-data.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const E2E_FIXTURES_PATH = path.resolve(__dirname, '../.artifacts/fixtures.json');

export interface E2eFixtures {
  orgId: string;
  previewedBatchId: string;
  validatedBatchId: string;
  committedGatewayBatchId: string;
  committedBankBatchId: string;
  runId: string;
  runAsOf: string;
  inInvestigationExceptionId: string;
  pendingApprovalExceptionId: string;
  previousRuleSetId: string | null;
  summary: {
    sourcesCreated: string[];
    batches: Record<string, string>;
    runStatus: string;
    ruleSetSwitched: boolean;
  };
}

interface ExceptionSummaryItem {
  id: string;
  status: string;
  basisMinor: string;
}

interface ExceptionDetailPayload {
  exception: {
    id: string;
    status: string;
    version: number;
    basisMinor: string;
  };
  pendingDecision?: {
    decidedBy?: string;
    proposedBy?: string;
    actorId?: string;
  } | null;
}

async function apiJson<T>(
  url: string,
  init: RequestInit & { headers: Record<string, string> },
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, init);
  const text = await res.text();
  const data = (text ? JSON.parse(text) : null) as T;
  return { status: res.status, data };
}

async function ensureSource(
  apiBase: string,
  orgId: string,
  authHeaders: Record<string, string>,
  name: string,
  kind: 'gateway' | 'bank',
  sourcesCreated: string[],
): Promise<string> {
  const list = await apiJson<{ items: Array<{ id: string; name: string; kind: string }> }>(
    `${apiBase}/api/v1/orgs/${orgId}/sources`,
    { headers: authHeaders },
  );
  if (list.status !== 200) {
    throw new Error(`Failed to list sources: HTTP ${list.status}`);
  }
  const existing = list.data.items.find((s) => s.name === name);
  if (existing) {
    return existing.id;
  }

  const created = await apiJson<{ id: string }>(
    `${apiBase}/api/v1/orgs/${orgId}/sources`,
    {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name, kind }),
    },
  );
  if (created.status !== 201 && created.status !== 200) {
    throw new Error(`Failed to create source ${name}: HTTP ${created.status}`);
  }
  sourcesCreated.push(name);
  return created.data.id;
}

export async function seedE2eFixtures(
  apiBase: string,
  webOrigin: string,
): Promise<E2eFixtures> {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) {
    throw new Error('SEED_USER_PASSWORD is required for E2E fixture seeding.');
  }

  const analyst = await loginWithPassword(apiBase, webOrigin, 'analyst@acme.test', password);
  const acme = analyst.memberships.find((m) => m.orgName.includes('Acme'));
  if (!acme) {
    throw new Error('Acme organization membership not found for analyst@acme.test');
  }
  const orgId = acme.orgId;
  const authHeaders = analyst.authHeaders;
  const sourcesCreated: string[] = [];

  // 1. Dedicated E2E sources (never touch Demo Gateway / Demo Bank)
  const e2eGatewayId = await ensureSource(
    apiBase,
    orgId,
    authHeaders,
    'E2E Gateway',
    'gateway',
    sourcesCreated,
  );
  const e2eBankId = await ensureSource(
    apiBase,
    orgId,
    authHeaders,
    'E2E Bank',
    'bank',
    sourcesCreated,
  );
  const e2eStagingGatewayId = await ensureSource(
    apiBase,
    orgId,
    authHeaders,
    'E2E Staging Gateway',
    'gateway',
    sourcesCreated,
  );
  const e2eValidatedGatewayId = await ensureSource(
    apiBase,
    orgId,
    authHeaders,
    'E2E Validated Gateway',
    'gateway',
    sourcesCreated,
  );

  // 2. Generate deterministic E2E datasets (seeds 4242, 4243, 4244 — distinct from dev seeds 42, 99, 2026)
  const reconDir = path.resolve(REPO_ROOT, 'samples/generated/e2e-recon');
  const stagingDir = path.resolve(REPO_ROOT, 'samples/generated/e2e-staging');
  const validatedDir = path.resolve(REPO_ROOT, 'samples/generated/e2e-validated');

  await generateDatasetToDir({
    seed: 4242,
    volume: 300,
    gatewayFormat: 'a',
    asOf: '2026-03-31',
    outDir: reconDir,
  });
  await generateDatasetToDir({
    seed: 4243,
    volume: 100,
    gatewayFormat: 'a',
    asOf: '2026-03-31',
    outDir: stagingDir,
  });
  await generateDatasetToDir({
    seed: 4244,
    volume: 100,
    gatewayFormat: 'b',
    asOf: '2026-03-31',
    outDir: validatedDir,
  });

  const gatewayAProfile = mappingProfileSchema.parse(
    JSON.parse(
      await readFile(
        path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles/gateway-a.json'),
        'utf8',
      ),
    ),
  );
  const gatewayBProfile = mappingProfileSchema.parse(
    JSON.parse(
      await readFile(
        path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles/gateway-b.json'),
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

  // 3. Advance E2E batches sequentially (respects rate limits)
  const { batch: committedGwBatch } = await advanceImportToStatus(
    apiBase,
    orgId,
    authHeaders,
    {
      label: 'E2E Gateway',
      sourceId: e2eGatewayId,
      fileName: 'gateway-transactions.csv',
      filePath: path.join(reconDir, 'gateway-transactions.csv'),
      profile: gatewayAProfile,
    },
    'committed',
  );

  const { batch: committedBkBatch } = await advanceImportToStatus(
    apiBase,
    orgId,
    authHeaders,
    {
      label: 'E2E Bank',
      sourceId: e2eBankId,
      fileName: 'bank-statement.csv',
      filePath: path.join(reconDir, 'bank-statement.csv'),
      profile: bankProfile,
    },
    'committed',
  );

  const { batch: previewedBatch } = await advanceImportToStatus(
    apiBase,
    orgId,
    authHeaders,
    {
      label: 'E2E Staging Gateway',
      sourceId: e2eStagingGatewayId,
      fileName: 'gateway-transactions.csv',
      filePath: path.join(stagingDir, 'gateway-transactions.csv'),
      profile: gatewayAProfile,
    },
    'previewed',
  );

  const { batch: validatedBatch } = await advanceImportToStatus(
    apiBase,
    orgId,
    authHeaders,
    {
      label: 'E2E Validated Gateway',
      sourceId: e2eValidatedGatewayId,
      fileName: 'gateway-transactions.csv',
      filePath: path.join(validatedDir, 'gateway-transactions.csv'),
      profile: gatewayBProfile,
    },
    'validated',
  );

  // 4. Ensure a succeeded reconciliation run exists
  const runAsOf = '2026-03-31';
  let runId: string | null = null;
  const createRun = await apiJson<{ run?: { id: string }; id?: string; jobId?: string }>(
    `${apiBase}/api/v1/orgs/${orgId}/recon-runs`,
    {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
        'Idempotency-Key': `e2e-recon-${committedGwBatch.id}-${committedBkBatch.id}`,
      },
      body: JSON.stringify({ asOf: runAsOf }),
    },
  );

  if (createRun.status === 202 || createRun.status === 201 || createRun.status === 200) {
    if (createRun.data.jobId) {
      await pollJob(apiBase, orgId, createRun.data.jobId, authHeaders, 'E2E recon run');
    }
    runId = createRun.data.run?.id ?? createRun.data.id ?? null;
  }

  if (!runId) {
    const runsList = await apiJson<{ items: Array<{ id: string; status: string; asOf: string }> }>(
      `${apiBase}/api/v1/orgs/${orgId}/recon-runs?status=succeeded&limit=10`,
      { headers: authHeaders },
    );
    const existingRun = runsList.data.items.find((r) => r.status === 'succeeded');
    if (!existingRun) {
      throw new Error(`Failed to ensure succeeded recon run (POST status ${createRun.status})`);
    }
    runId = existingRun.id;
  }

  // 5. Ensure at least one in_investigation exception
  const invList = await apiJson<{ items: ExceptionSummaryItem[] }>(
    `${apiBase}/api/v1/orgs/${orgId}/exceptions?status=in_investigation&limit=10`,
    { headers: authHeaders },
  );
  let inInvestigationExceptionId = invList.data.items[0]?.id ?? '';

  const openList = await apiJson<{ items: ExceptionSummaryItem[] }>(
    `${apiBase}/api/v1/orgs/${orgId}/exceptions?status=open&limit=25`,
    { headers: authHeaders },
  );

  if (!inInvestigationExceptionId) {
    const openTarget = openList.data.items[0];
    if (!openTarget) {
      throw new Error('No open or in_investigation exceptions found after recon run');
    }
    const detailRes = await apiJson<ExceptionDetailPayload>(
      `${apiBase}/api/v1/orgs/${orgId}/exceptions/${openTarget.id}`,
      { headers: authHeaders },
    );
    if (detailRes.status !== 200) {
      throw new Error(`Failed to read exception ${openTarget.id}: HTTP ${detailRes.status}`);
    }
    const started = await apiJson<{ exception?: { id: string }; id?: string }>(
      `${apiBase}/api/v1/orgs/${orgId}/exceptions/${openTarget.id}/start`,
      {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'If-Match': String(detailRes.data.exception.version),
          'Idempotency-Key': `e2e-start-${openTarget.id}`,
        },
        body: JSON.stringify({}),
      },
    );
    if (started.status !== 200) {
      throw new Error(
        `Failed to start investigation on ${openTarget.id}: HTTP ${started.status} ${JSON.stringify(started.data)}`,
      );
    }
    inInvestigationExceptionId = started.data.exception?.id ?? started.data.id ?? openTarget.id;
  }

  // 6. Ensure at least one pending_approval exception proposed by analyst@acme.test
  const pendList = await apiJson<{ items: ExceptionSummaryItem[] }>(
    `${apiBase}/api/v1/orgs/${orgId}/exceptions?pending=approval&limit=20`,
    { headers: authHeaders },
  );
  let pendingApprovalExceptionId = '';
  for (const item of pendList.data.items) {
    const det = await apiJson<ExceptionDetailPayload>(
      `${apiBase}/api/v1/orgs/${orgId}/exceptions/${item.id}`,
      { headers: authHeaders },
    );
    if (det.status === 200) {
      const proposer =
        det.data.pendingDecision?.proposedBy ??
        det.data.pendingDecision?.decidedBy ??
        det.data.pendingDecision?.actorId;
      if (proposer === analyst.userId) {
        pendingApprovalExceptionId = item.id;
        break;
      }
    }
  }
  let previousRuleSetId: string | null = null;

  if (!pendingApprovalExceptionId) {
    const candidates = openList.data.items.filter((e) => e.id !== inInvestigationExceptionId);
    const candidate =
      candidates.sort((a, b) => {
        const ba = BigInt(a.basisMinor);
        const bb = BigInt(b.basisMinor);
        const absA = ba < 0n ? -ba : ba;
        const absB = bb < 0n ? -bb : bb;
        return absB > absA ? 1 : absB < absA ? -1 : 0;
      })[0] ?? openList.data.items[0];

    if (!candidate) {
      throw new Error('No open exception available to create pending_approval fixture');
    }

    const admin = await loginWithPassword(apiBase, webOrigin, 'admin@acme.test', password);
    const activeRes = await apiJson<RuleSetResponse>(
      `${apiBase}/api/v1/orgs/${orgId}/rule-sets/active`,
      { headers: admin.authHeaders },
    );
    if (activeRes.status !== 200) {
      throw new Error(`Failed to read active rule set: HTTP ${activeRes.status}`);
    }

    const basis = BigInt(candidate.basisMinor);
    const absBasis = basis < 0n ? -basis : basis;
    const threshold = BigInt(activeRes.data.config.approval.reviewerRequiredAboveMinor);

    if (absBasis <= threshold) {
      previousRuleSetId = activeRes.data.id;
      const { version: _v, ...restConfig } = activeRes.data.config;
      const lowerConfig = {
        ...restConfig,
        approval: {
          reviewerRequiredAboveMinor: '0',
        },
      };
      const createdRs = await apiJson<{ ruleSet: RuleSetResponse }>(
        `${apiBase}/api/v1/orgs/${orgId}/rule-sets`,
        {
          method: 'POST',
          headers: {
            ...admin.authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            config: lowerConfig,
            note: 'E2E temporary lower threshold for pending_approval fixture',
          }),
        },
      );
      if (createdRs.status !== 201 && createdRs.status !== 200) {
        throw new Error(`Failed to create e2e rule set: HTTP ${createdRs.status}`);
      }
      const activated = await apiJson<RuleSetResponse>(
        `${apiBase}/api/v1/orgs/${orgId}/rule-sets/${createdRs.data.ruleSet.id}/activate`,
        {
          method: 'POST',
          headers: {
            ...admin.authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reason: 'E2E fixture setup' }),
        },
      );
      if (activated.status !== 200) {
        throw new Error(`Failed to activate e2e rule set: HTTP ${activated.status}`);
      }
    }

    const candidateDetail = await apiJson<ExceptionDetailPayload>(
      `${apiBase}/api/v1/orgs/${orgId}/exceptions/${candidate.id}`,
      { headers: authHeaders },
    );
    if (candidateDetail.status !== 200) {
      throw new Error(`Failed to read candidate exception ${candidate.id}: HTTP ${candidateDetail.status}`);
    }

    const proposed = await apiJson<{ exception?: { id: string; status: string } }>(
      `${apiBase}/api/v1/orgs/${orgId}/exceptions/${candidate.id}/propose`,
      {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
          'If-Match': String(candidateDetail.data.exception.version),
          'Idempotency-Key': `e2e-propose-${candidate.id}`,
        },
        body: JSON.stringify({
          action: 'resolve',
          reasonCode: 'fee_explained',
          note: 'E2E fixture proposal awaiting reviewer',
        }),
      },
    );
    if (proposed.status !== 200) {
      throw new Error(
        `Failed to propose on ${candidate.id}: HTTP ${proposed.status} ${JSON.stringify(proposed.data)}`,
      );
    }
    if (proposed.data.exception?.status !== 'pending_approval') {
      throw new Error(
        `Expected pending_approval after propose, got ${String(proposed.data.exception?.status)}`,
      );
    }
    pendingApprovalExceptionId = proposed.data.exception.id;
  }

  const fixtures: E2eFixtures = {
    orgId,
    previewedBatchId: previewedBatch.id,
    validatedBatchId: validatedBatch.id,
    committedGatewayBatchId: committedGwBatch.id,
    committedBankBatchId: committedBkBatch.id,
    runId,
    runAsOf,
    inInvestigationExceptionId,
    pendingApprovalExceptionId,
    previousRuleSetId,
    summary: {
      sourcesCreated,
      batches: {
        previewed: previewedBatch.status,
        validated: validatedBatch.status,
        committedGateway: committedGwBatch.status,
        committedBank: committedBkBatch.status,
      },
      runStatus: 'succeeded',
      ruleSetSwitched: previousRuleSetId !== null,
    },
  };

  await mkdir(path.dirname(E2E_FIXTURES_PATH), { recursive: true });
  await writeFile(E2E_FIXTURES_PATH, `${JSON.stringify(fixtures, null, 2)}\n`, 'utf8');
  return fixtures;
}

export async function restoreRuleSetIfChanged(
  apiBase: string,
  webOrigin: string,
): Promise<void> {
  let raw: string;
  try {
    raw = await readFile(E2E_FIXTURES_PATH, 'utf8');
  } catch {
    return;
  }
  const fixtures = JSON.parse(raw) as E2eFixtures;
  if (!fixtures.previousRuleSetId) {
    return;
  }
  const password = process.env.SEED_USER_PASSWORD;
  if (!password) {
    return;
  }
  const admin = await loginWithPassword(apiBase, webOrigin, 'admin@acme.test', password);
  const res = await fetch(
    `${apiBase}/api/v1/orgs/${fixtures.orgId}/rule-sets/${fixtures.previousRuleSetId}/activate`,
    {
      method: 'POST',
      headers: {
        ...admin.authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ reason: 'E2E teardown restore previous active rule set' }),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to restore previous rule set ${fixtures.previousRuleSetId}: HTTP ${res.status}`);
  }
}


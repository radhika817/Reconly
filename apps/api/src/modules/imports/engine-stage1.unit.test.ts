import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEngine, type EngineTransaction } from '@reconly/engine';
import {
  DEFAULT_RULE_SET,
  mappingProfileSchema,
  type MappingProfile,
} from '@reconly/shared';
import { parse as parseCsvSync } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import { normalizeRow, type OrgDefaults } from './normalize/row.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const ORG_DEFAULTS: OrgDefaults = {
  defaultCurrency: 'INR',
  timezone: 'Asia/Kolkata',
};

function loadProfile(filename: string): MappingProfile {
  const raw = readFileSync(
    path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', filename),
    'utf8',
  );
  return mappingProfileSchema.parse(JSON.parse(raw));
}

async function csvToEngineTransactions(
  csvPath: string,
  profile: MappingProfile,
  sourceKind: 'gateway' | 'bank',
): Promise<EngineTransaction[]> {
  const text = await readFile(csvPath, 'utf8');
  const records = parseCsvSync(text, {
    relax_column_count: true,
    skip_empty_lines: true,
    bom: true,
  }) as string[][];
  const headers = records[0]!;
  const out: EngineTransaction[] = [];

  for (let i = 1; i < records.length; i++) {
    const res = normalizeRow(profile, headers, records[i]!, i + 1, ORG_DEFAULTS);
    if (!res.normalized) continue;
    const n = res.normalized;
    out.push({
      id: n.externalId ?? `${sourceKind}-row-${n.recordNumber}`,
      sourceKind,
      kind: n.kind,
      direction: n.direction,
      reference: n.reference,
      referenceAlt: n.referenceAlt,
      settlementId: n.settlementId,
      currency: n.currency,
      amountMinor: BigInt(n.amountMinor),
      grossMinor: n.grossMinor !== null ? BigInt(n.grossMinor) : null,
      feeMinor: n.feeMinor !== null ? BigInt(n.feeMinor) : null,
      taxMinor: n.taxMinor !== null ? BigInt(n.taxMinor) : null,
      netMinor: n.netMinor !== null ? BigInt(n.netMinor) : null,
      occurredAt: n.occurredAt ?? `${n.valueDate}T00:00:00.000Z`,
      valueDate: n.valueDate,
    });
  }
  return out;
}

interface GroundTruthEntry {
  caseId: string;
  scenario: string;
  expectedOutcome: string;
  expectedStage: number | null;
  gatewayRowIds: string[];
  bankRowIds: string[];
  expectedMinor: { expected: string; observed: string; diff: string };
  ageDays: number | null;
  expectedValidation?: 'valid' | 'rejected';
}

describe('Full 5-Stage Engine vs sample ground truth', () => {
  it('reproduces every valid ground-truth case identically for Format A and Format B with complete partition', async () => {
    const profileA = loadProfile('gateway-a.json');
    const profileB = loadProfile('gateway-b.json');
    const profileBank = loadProfile('bank.json');

    const [gwA, gwB, bank, gtRaw, manifestRaw] = await Promise.all([
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'), profileA, 'gateway'),
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'), profileB, 'gateway'),
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/bank-statement.csv'), profileBank, 'bank'),
      readFile(path.resolve(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
      readFile(path.resolve(REPO_ROOT, 'samples/manifest.json'), 'utf8'),
    ]);

    const manifest = JSON.parse(manifestRaw) as { asOf: string };
    const groundTruth = JSON.parse(gtRaw) as GroundTruthEntry[];

    const resA = runEngine([...gwA, ...bank], DEFAULT_RULE_SET, manifest.asOf);
    const resB = runEngine([...gwB, ...bank], DEFAULT_RULE_SET, manifest.asOf);

    // Complete partition
    expect(resA.unclaimed).toHaveLength(0);
    expect(resA.ownedBy.size).toBe(gwA.length + bank.length);
    expect(resB.unclaimed).toHaveLength(0);
    expect(resB.ownedBy.size).toBe(gwB.length + bank.length);

    // Format A and Format B must produce identical groups
    const canonicalize = (groups: typeof resA.groups) =>
      groups
        .map((g) => ({
          stage: g.stage,
          outcome: g.outcome,
          members: g.members.map((m) => m.transactionId).sort(),
          expected: g.expectedMinor.toString(),
          observed: g.observedMinor.toString(),
          diff: g.diffMinor.toString(),
        }))
        .sort((x, y) => x.members[0]!.localeCompare(y.members[0]!));

    expect(canonicalize(resA.groups)).toEqual(canonicalize(resB.groups));

    const validCases = groundTruth.filter(
      (c) => c.expectedValidation === undefined || c.expectedValidation === 'valid',
    );
    expect(validCases.length).toBeGreaterThan(0);

    for (const gt of validCases) {
      const expectedMembers = [...gt.gatewayRowIds, ...gt.bankRowIds].sort();
      const firstId = expectedMembers[0]!;
      const groupIdx = resA.ownedBy.get(firstId);
      expect(groupIdx, `Missing owning group for ${gt.caseId} (${firstId})`).toBeDefined();
      const group = resA.groups[groupIdx!]!;

      expect(
        group.outcome,
        `${gt.caseId} (${gt.scenario}): expected ${gt.expectedOutcome}, got ${group.outcome} (evidence: ${JSON.stringify(group.evidence)})`,
      ).toBe(gt.expectedOutcome);
      expect(group.members.map((m) => m.transactionId).sort(), gt.caseId).toEqual(expectedMembers);

      if (gt.scenario === 'pending_or_delayed' && gt.ageDays !== null) {
        expect(group.evidence.ageDays, gt.caseId).toBe(gt.ageDays);
      }
      if (gt.scenario === 'candidate_suggestion' && gt.expectedMinor) {
        expect(group.expectedMinor.toString(), gt.caseId).toBe(gt.expectedMinor.expected);
        expect(group.observedMinor.toString(), gt.caseId).toBe(gt.expectedMinor.observed);
        expect(group.diffMinor.toString(), gt.caseId).toBe(gt.expectedMinor.diff);
      }
    }
  });
});

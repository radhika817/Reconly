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
  expectedValidation: 'valid' | 'rejected';
}

describe('Engine Stages 1, 2 & 3 vs sample ground truth', () => {
  it('reproduces all expectedStage 1, 2 & 3 and ambiguous_pair ground-truth cases identically for Format A and Format B', async () => {
    const profileA = loadProfile('gateway-a.json');
    const profileB = loadProfile('gateway-b.json');
    const profileBank = loadProfile('bank.json');

    const [gwA, gwB, bank, gtRaw] = await Promise.all([
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'), profileA, 'gateway'),
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'), profileB, 'gateway'),
      csvToEngineTransactions(path.resolve(REPO_ROOT, 'samples/bank-statement.csv'), profileBank, 'bank'),
      readFile(path.resolve(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
    ]);

    const groundTruth = JSON.parse(gtRaw) as GroundTruthEntry[];

    const resA = runEngine([...gwA, ...bank], DEFAULT_RULE_SET, '2026-03-31');
    const resB = runEngine([...gwB, ...bank], DEFAULT_RULE_SET, '2026-03-31');

    // Format A and Format B must produce identical Stage 1 groups
    const canonicalize = (groups: typeof resA.groups) =>
      groups
        .map((g) => ({
          outcome: g.outcome,
          members: g.members.map((m) => m.transactionId).sort(),
          expected: g.expectedMinor.toString(),
          observed: g.observedMinor.toString(),
          diff: g.diffMinor.toString(),
        }))
        .sort((x, y) => x.members[0]!.localeCompare(y.members[0]!));

    expect(canonicalize(resA.groups)).toEqual(canonicalize(resB.groups));

    const groupByGatewayId = new Map<string, (typeof resA.groups)[number]>();
    for (const g of resA.groups) {
      for (const m of g.members) {
        if (m.role === 'gateway') {
          groupByGatewayId.set(m.transactionId, g);
        }
      }
    }

    // Stage 1 cases
    const stage1Cases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.expectedStage === 1,
    );
    expect(stage1Cases.length).toBeGreaterThan(0);

    for (const gt of stage1Cases) {
      expect(gt.gatewayRowIds).toHaveLength(1);
      expect(gt.bankRowIds).toHaveLength(1);
      const gwId = gt.gatewayRowIds[0]!;
      const bkId = gt.bankRowIds[0]!;
      const group = groupByGatewayId.get(gwId);
      expect(group, `Missing stage 1 group for ${gt.caseId}`).toBeDefined();
      expect(group!.stage).toBe(1);
      expect(group!.outcome).toBe(gt.expectedOutcome);
      expect(group!.members.map((m) => m.transactionId).sort()).toEqual([gwId, bkId].sort());
      expect(group!.expectedMinor.toString()).toBe(gt.expectedMinor.expected);
      expect(group!.observedMinor.toString()).toBe(gt.expectedMinor.observed);
      expect(group!.diffMinor).toBe(group!.observedMinor - group!.expectedMinor);
      const absDiff = group!.diffMinor < 0n ? -group!.diffMinor : group!.diffMinor;
      expect(absDiff.toString()).toBe(gt.expectedMinor.diff);
    }

    // Stage 2 amount_date_match cases
    const stage2MatchCases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.scenario === 'amount_date_match',
    );
    expect(stage2MatchCases.length).toBeGreaterThan(0);

    for (const gt of stage2MatchCases) {
      expect(gt.gatewayRowIds).toHaveLength(1);
      expect(gt.bankRowIds).toHaveLength(1);
      const gwId = gt.gatewayRowIds[0]!;
      const bkId = gt.bankRowIds[0]!;
      const group = groupByGatewayId.get(gwId);
      expect(group, `Missing stage 2 group for ${gt.caseId}`).toBeDefined();
      expect(group!.stage).toBe(2);
      expect(group!.outcome).toBe('MATCHED');
      expect(group!.members.map((m) => m.transactionId).sort()).toEqual([gwId, bkId].sort());
    }

    // ambiguous_pair cases
    const ambiguousCases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.scenario === 'ambiguous_pair',
    );
    expect(ambiguousCases.length).toBeGreaterThan(0);

    const ambiguousGroups = resA.groups.filter((g) => g.outcome === 'AMBIGUOUS');
    for (const gt of ambiguousCases) {
      const expectedMembers = [...gt.gatewayRowIds, ...gt.bankRowIds].sort();
      const matchingGroup = ambiguousGroups.find(
        (g) =>
          JSON.stringify(g.members.map((m) => m.transactionId).sort()) ===
          JSON.stringify(expectedMembers),
      );
      expect(matchingGroup, `Missing AMBIGUOUS group for ${gt.caseId}`).toBeDefined();
    }

    // Stage 3 fee_tax_single & batch_settlement cases
    const feeTaxSingleCases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.scenario === 'fee_tax_single',
    );
    expect(feeTaxSingleCases.length).toBeGreaterThan(0);

    for (const gt of feeTaxSingleCases) {
      expect(gt.gatewayRowIds).toHaveLength(1);
      expect(gt.bankRowIds).toHaveLength(1);
      const gwId = gt.gatewayRowIds[0]!;
      const bkId = gt.bankRowIds[0]!;
      const group = groupByGatewayId.get(gwId);
      expect(group, `Missing stage 3 fee_tax_single group for ${gt.caseId}`).toBeDefined();
      expect(group!.stage).toBe(3);
      expect(group!.ruleId).toBe('stage3.fee_aware_single');
      expect(group!.outcome).toBe('MATCHED');
      expect(group!.members.map((m) => m.transactionId).sort()).toEqual([gwId, bkId].sort());
      expect(group!.expectedMinor.toString()).toBe(gt.expectedMinor.expected);
      expect(group!.observedMinor.toString()).toBe(gt.expectedMinor.observed);
    }

    const batchSettlementCases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.scenario === 'batch_settlement',
    );
    expect(batchSettlementCases.length).toBeGreaterThan(0);

    for (const gt of batchSettlementCases) {
      const gwId = gt.gatewayRowIds[0]!;
      const group = groupByGatewayId.get(gwId);
      expect(group, `Missing stage 3 batch_settlement group for ${gt.caseId}`).toBeDefined();
      expect(group!.stage).toBe(3);
      expect(group!.ruleId).toBe('stage3.settlement_batch');
      expect(group!.outcome).toBe('MATCHED');
      const expectedMembers = [...gt.gatewayRowIds, ...gt.bankRowIds].sort();
      expect(group!.members.map((m) => m.transactionId).sort()).toEqual(expectedMembers);
      expect(group!.expectedMinor.toString()).toBe(gt.expectedMinor.expected);
      expect(group!.observedMinor.toString()).toBe(gt.expectedMinor.observed);
    }

    // Complete claimedIds and ambiguousIds sets must equal the union of expected Stage 1, 2, and 3 ones
    const expectedClaimedIds = new Set<string>();
    for (const gt of [
      ...stage1Cases,
      ...stage2MatchCases,
      ...feeTaxSingleCases,
      ...batchSettlementCases,
    ]) {
      for (const id of [...gt.gatewayRowIds, ...gt.bankRowIds]) {
        expectedClaimedIds.add(id);
      }
    }
    const expectedAmbiguousIds = new Set<string>();
    for (const gt of ambiguousCases) {
      for (const id of [...gt.gatewayRowIds, ...gt.bankRowIds]) {
        expectedAmbiguousIds.add(id);
      }
    }
    // Note: duplicate_gateway (expectedStage 5) has 2 gateway rows + 1 bank row on the same reference,
    // so Stage 1's >1-candidate rule withholds them as AMBIGUOUS until Stage 4 (DUPLICATE) is implemented.
    const duplicateGatewayCases = groundTruth.filter(
      (c) => c.expectedValidation === 'valid' && c.scenario === 'duplicate_gateway',
    );
    for (const gt of duplicateGatewayCases) {
      for (const id of [...gt.gatewayRowIds, ...gt.bankRowIds]) {
        expectedAmbiguousIds.add(id);
      }
    }

    expect(Array.from(resA.claimedIds).sort()).toEqual(Array.from(expectedClaimedIds).sort());
    expect(Array.from(resA.ambiguousIds).sort()).toEqual(Array.from(expectedAmbiguousIds).sort());
  });
});

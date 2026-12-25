import { createHash } from 'node:crypto';
import { canonicalJson, type MatchGroupResponse } from '@reconly/shared';

export interface CanonicalGoldenMember {
  externalId: string;
  role: string;
  kind: string;
  direction: string;
  reference: string | null;
  amountMinor: string;
  currency: string;
  valueDate: string;
}

export interface CanonicalGoldenGroup {
  outcome: string;
  ruleId: string;
  stage: number;
  confidenceClass: string;
  expectedMinor: string;
  observedMinor: string;
  diffMinor: string;
  evidence: unknown;
  members: CanonicalGoldenMember[];
}

function replaceTxIdsInValue(value: unknown, extIdByTxId: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') {
    return extIdByTxId.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => replaceTxIdsInValue(item, extIdByTxId));
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      let mapped = replaceTxIdsInValue(v, extIdByTxId);
      if (k === 'duplicateIds' && Array.isArray(mapped)) {
        mapped = [...mapped].map(String).sort();
      } else if (k === 'pairs' && Array.isArray(mapped)) {
        mapped = [...mapped].sort((a, b) => {
          const pa = a as Record<string, unknown>;
          const pb = b as Record<string, unknown>;
          const ga = String(pa.gatewayId ?? '');
          const gb = String(pb.gatewayId ?? '');
          if (ga !== gb) return ga < gb ? -1 : 1;
          const ba = String(pa.bankId ?? '');
          const bb = String(pb.bankId ?? '');
          return ba < bb ? -1 : ba > bb ? 1 : 0;
        });
      }
      out[k] = mapped;
    }
    return out;
  }
  return value;
}

export function canonicalizeRunGroups(
  groups: readonly MatchGroupResponse[],
  extIdByTxId: ReadonlyMap<string, string>,
): CanonicalGoldenGroup[] {
  const mapped: CanonicalGoldenGroup[] = groups.map((g) => {
    const members: CanonicalGoldenMember[] = g.members
      .map((m) => ({
        externalId: extIdByTxId.get(m.transactionId) ?? m.transactionId,
        role: m.role,
        kind: m.kind,
        direction: m.direction,
        reference: m.reference,
        amountMinor: m.amountMinor,
        currency: m.currency,
        valueDate: m.valueDate,
      }))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role < b.role ? -1 : 1;
        return a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0;
      });

    return {
      outcome: g.outcome,
      ruleId: g.ruleId,
      stage: g.stage,
      confidenceClass: g.confidenceClass,
      expectedMinor: g.expectedMinor,
      observedMinor: g.observedMinor,
      diffMinor: g.diffMinor,
      evidence: replaceTxIdsInValue(g.evidence, extIdByTxId),
      members,
    };
  });

  return mapped.sort((a, b) => {
    if (a.stage !== b.stage) return a.stage - b.stage;
    if (a.outcome !== b.outcome) return a.outcome < b.outcome ? -1 : 1;
    if (a.ruleId !== b.ruleId) return a.ruleId < b.ruleId ? -1 : 1;
    const am = a.members.map((m) => `${m.role}:${m.externalId}`).join('|');
    const bm = b.members.map((m) => `${m.role}:${m.externalId}`).join('|');
    if (am !== bm) return am < bm ? -1 : 1;
    if (a.expectedMinor !== b.expectedMinor) return a.expectedMinor < b.expectedMinor ? -1 : 1;
    return a.observedMinor < b.observedMinor ? -1 : a.observedMinor > b.observedMinor ? 1 : 0;
  });
}

export function serializeCanonicalGolden(groups: readonly CanonicalGoldenGroup[]): string {
  return `${canonicalJson(groups)}\n`;
}

export function hashCanonicalGolden(serialized: string): string {
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

export function unifiedLineDiff(expectedText: string, actualText: string, maxLines = 40): string {
  const expLines = expectedText.split('\n');
  const actLines = actualText.split('\n');
  const out: string[] = ['--- expected (golden)', '+++ actual'];
  const len = Math.max(expLines.length, actLines.length);
  let shown = 0;
  for (let i = 0; i < len && shown < maxLines; i++) {
    const e = expLines[i];
    const a = actLines[i];
    if (e !== a) {
      if (e !== undefined) {
        out.push(`-${i + 1}: ${e}`);
        shown += 1;
      }
      if (a !== undefined && shown < maxLines) {
        out.push(`+${i + 1}: ${a}`);
        shown += 1;
      }
    }
  }
  return out.join('\n');
}


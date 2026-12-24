import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'csv-parse';
import {
  parseBankValueDateToEpochDay,
  parseGatewayCreatedToEpochDay,
  parseIsoDate,
} from './dates.js';
import { decimalStringToMinor } from './money.js';
import {
  SCENARIO_NAMES,
  type GatewayFormat,
  type GroundTruthEntry,
  type Manifest,
  type ScenarioName,
  type VerifyResult,
} from './types.js';

interface ParsedGatewayRow {
  txnId: string;
  kind: string;
  reference: string;
  settlementId: string;
  currency: string;
  grossRaw: string;
  feeRaw: string;
  taxRaw: string;
  netRaw: string;
  createdRaw: string;
  description: string;
  epochDay: number | null;
}

interface ParsedBankRow {
  utr: string;
  reference: string;
  direction: 'debit' | 'credit';
  amountMinor: bigint;
  epochDay: number | null;
}

const FLOAT_ARTEFACT_REGEX = /(?:0000000|9999999|e[+-]?\d+)/i;

function levenshteinAscii(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n]!;
}

interface AmountEntry {
  caseId: string;
  id: string;
  amount: bigint;
}

function checkAmountSeparation(
  sideA: AmountEntry[],
  sideB: AmountEntry[],
  label: string,
  errors: string[],
): void {
  if (sideA.length === 0 || sideB.length === 0) return;
  sideA.sort((x, y) => (x.amount < y.amount ? -1 : x.amount > y.amount ? 1 : 0));
  sideB.sort((x, y) => (x.amount < y.amount ? -1 : x.amount > y.amount ? 1 : 0));

  let lo = 0;
  let reported = 0;
  for (const a of sideA) {
    while (lo < sideB.length && sideB[lo]!.amount * 5n < a.amount * 4n) {
      lo++;
    }
    for (let j = lo; j < sideB.length && sideB[j]!.amount * 4n <= a.amount * 5n; j++) {
      const b = sideB[j]!;
      errors.push(
        `Separation violation (${label}): ${a.caseId} (${a.id}=${a.amount}) and ${b.caseId} (${b.id}=${b.amount}) are within 20%`,
      );
      reported++;
      if (reported >= 10) return;
    }
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return hash.digest('hex');
}

function parseGatewayAmount(raw: string, format: GatewayFormat): bigint {
  if (format === 'b') {
    if (!/^-?\d+$/.test(raw.trim())) {
      throw new Error(`Invalid format-b integer minor amount: "${raw}"`);
    }
    return BigInt(raw.trim());
  }
  return decimalStringToMinor(raw, 2);
}

async function readGatewayRows(
  filePath: string,
  format: GatewayFormat,
  errors: string[],
): Promise<Map<string, ParsedGatewayRow>> {
  const map = new Map<string, ParsedGatewayRow>();
  const parser = createReadStream(filePath, { encoding: 'utf8' }).pipe(
    parse({ columns: true, bom: true, relax_column_count: false }),
  );

  for await (const record of parser as AsyncIterable<Record<string, string>>) {
    const txnId = format === 'a' ? record.txn_id : record['Transaction Id'];
    const kind = format === 'a' ? record.kind : record.Type;
    const reference = format === 'a' ? record.reference : record['Payment Ref'];
    const settlementId = format === 'a' ? record.settlement_id : record['Settlement Batch'];
    const currency = format === 'a' ? record.currency : record['Currency Code'];
    const grossRaw = format === 'a' ? record.gross_amount : record.Amount;
    const feeRaw = format === 'a' ? record.fee : record.Fee;
    const taxRaw = format === 'a' ? record.tax : record.GST;
    const netRaw = format === 'a' ? record.net_amount : record.Net;
    const createdRaw = format === 'a' ? record.created_at : record.Created;
    const description = format === 'a' ? record.description : record.Notes;

    if (!txnId) {
      errors.push('Gateway row missing txn_id / Transaction Id');
      continue;
    }
    if (map.has(txnId)) {
      errors.push(`Duplicate gateway txn_id: ${txnId}`);
      continue;
    }

    for (const amt of [grossRaw, feeRaw, taxRaw, netRaw]) {
      if (amt && FLOAT_ARTEFACT_REGEX.test(amt)) {
        errors.push(`Float artefact detected in gateway row ${txnId}: "${amt}"`);
      }
    }

    map.set(txnId, {
      txnId,
      kind: kind ?? '',
      reference: reference ?? '',
      settlementId: settlementId ?? '',
      currency: currency ?? '',
      grossRaw: grossRaw ?? '',
      feeRaw: feeRaw ?? '',
      taxRaw: taxRaw ?? '',
      netRaw: netRaw ?? '',
      createdRaw: createdRaw ?? '',
      description: description ?? '',
      epochDay: parseGatewayCreatedToEpochDay(createdRaw ?? '', format),
    });
  }
  return map;
}

async function readBankRows(
  filePath: string,
  errors: string[],
): Promise<Map<string, ParsedBankRow>> {
  const map = new Map<string, ParsedBankRow>();
  const parser = createReadStream(filePath, { encoding: 'utf8' }).pipe(
    parse({ columns: true, bom: true, relax_column_count: false }),
  );

  for await (const record of parser as AsyncIterable<Record<string, string>>) {
    const utr = record.utr ?? '';
    const debit = (record.debit ?? '').trim();
    const credit = (record.credit ?? '').trim();
    const valueDate = record.value_date ?? '';

    if (!utr) {
      errors.push('Bank row missing utr');
      continue;
    }
    if (map.has(utr)) {
      errors.push(`Duplicate bank utr: ${utr}`);
      continue;
    }
    if ((debit !== '' && credit !== '') || (debit === '' && credit === '')) {
      errors.push(`Bank row ${utr} must have exactly one of debit or credit filled`);
      continue;
    }

    const rawAmount = debit !== '' ? debit : credit;
    if (FLOAT_ARTEFACT_REGEX.test(rawAmount)) {
      errors.push(`Float artefact detected in bank row ${utr}: "${rawAmount}"`);
    }

    let amountMinor: bigint;
    try {
      amountMinor = decimalStringToMinor(rawAmount, 2);
    } catch (err) {
      errors.push(`Bank row ${utr} invalid amount "${rawAmount}": ${(err as Error).message}`);
      continue;
    }

    map.set(utr, {
      utr,
      reference: record.reference ?? '',
      direction: debit !== '' ? 'debit' : 'credit',
      amountMinor,
      epochDay: parseBankValueDateToEpochDay(valueDate),
    });
  }
  return map;
}

export async function verifyDatasetDir(dir: string): Promise<VerifyResult> {
  const errors: string[] = [];

  const manifestRaw = await readFile(path.join(dir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw) as Manifest;

  const gatewayPath = path.join(dir, 'gateway-transactions.csv');
  const bankPath = path.join(dir, 'bank-statement.csv');
  const gtPath = path.join(dir, 'ground-truth.json');

  const [gwSha, bkSha, gtSha] = await Promise.all([
    sha256File(gatewayPath),
    sha256File(bankPath),
    sha256File(gtPath),
  ]);

  if (gwSha !== manifest.sha256.gatewayCsv) {
    errors.push(`SHA-256 mismatch for gateway-transactions.csv: expected ${manifest.sha256.gatewayCsv}, got ${gwSha}`);
  }
  if (bkSha !== manifest.sha256.bankCsv) {
    errors.push(`SHA-256 mismatch for bank-statement.csv: expected ${manifest.sha256.bankCsv}, got ${bkSha}`);
  }
  if (gtSha !== manifest.sha256.groundTruthJson) {
    errors.push(`SHA-256 mismatch for ground-truth.json: expected ${manifest.sha256.groundTruthJson}, got ${gtSha}`);
  }

  const [gatewayRows, bankRows, gtRaw] = await Promise.all([
    readGatewayRows(gatewayPath, manifest.gatewayFormat, errors),
    readBankRows(bankPath, errors),
    readFile(gtPath, 'utf8'),
  ]);

  const groundTruth = JSON.parse(gtRaw) as GroundTruthEntry[];
  const asOfEpochDay = parseIsoDate(manifest.asOf).epochDay;

  if (gatewayRows.size !== manifest.rowCounts.gateway) {
    errors.push(`Gateway row count mismatch: manifest=${manifest.rowCounts.gateway}, actual=${gatewayRows.size}`);
  }
  if (bankRows.size !== manifest.rowCounts.bank) {
    errors.push(`Bank row count mismatch: manifest=${manifest.rowCounts.bank}, actual=${bankRows.size}`);
  }
  if (groundTruth.length !== manifest.rowCounts.groundTruth) {
    errors.push(`Ground truth count mismatch: manifest=${manifest.rowCounts.groundTruth}, actual=${groundTruth.length}`);
  }

  const seenGatewayIds = new Set<string>();
  const seenBankIds = new Set<string>();

  // Track all bank credit/debit amounts for amount_date_match uniqueness check
  const allBankAmountDays = new Map<bigint, number>();
  for (const bk of bankRows.values()) {
    allBankAmountDays.set(bk.amountMinor, (allBankAmountDays.get(bk.amountMinor) ?? 0) + 1);
  }

  for (const entry of groundTruth) {
    for (const id of entry.gatewayRowIds) {
      if (!gatewayRows.has(id)) {
        errors.push(`Ground truth ${entry.caseId} references missing gateway row ${id}`);
      } else if (seenGatewayIds.has(id)) {
        errors.push(`Gateway row ${id} referenced by multiple ground-truth entries`);
      } else {
        seenGatewayIds.add(id);
      }
    }

    for (const id of entry.bankRowIds) {
      if (!bankRows.has(id)) {
        errors.push(`Ground truth ${entry.caseId} references missing bank row ${id}`);
      } else if (seenBankIds.has(id)) {
        errors.push(`Bank row ${id} referenced by multiple ground-truth entries`);
      } else {
        seenBankIds.add(id);
      }
    }

    if (entry.expectedValidation && entry.expectedValidation !== 'valid') {
      continue;
    }

    // Scenario-specific invariants
    if (entry.scenario === 'batch_settlement') {
      const gwItems = entry.gatewayRowIds.map((id) => gatewayRows.get(id)!).filter(Boolean);
      const payments = gwItems.filter((r) => r.kind === 'payment');
      const settlements = gwItems.filter((r) => r.kind === 'settlement');
      if (settlements.length !== 1 || payments.length < 3 || payments.length > 12) {
        errors.push(`Batch ${entry.caseId} must have 1 settlement and 3..12 payments`);
      } else {
        const sumMemberNet = payments.reduce(
          (acc, p) => acc + parseGatewayAmount(p.netRaw, manifest.gatewayFormat),
          0n,
        );
        const settlementNet = parseGatewayAmount(settlements[0]!.netRaw, manifest.gatewayFormat);
        if (sumMemberNet !== settlementNet) {
          errors.push(`Batch ${entry.caseId} settlement net ${settlementNet} != sum of member nets ${sumMemberNet}`);
        }
        const bk = bankRows.get(entry.bankRowIds[0]!);
        if (!bk || bk.amountMinor !== settlementNet) {
          errors.push(`Batch ${entry.caseId} bank credit != settlement net ${settlementNet}`);
        }
      }
    }

    if (entry.scenario === 'fee_tax_single') {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      const bk = bankRows.get(entry.bankRowIds[0]!);
      if (gw && bk) {
        const gross = parseGatewayAmount(gw.grossRaw, manifest.gatewayFormat);
        const fee = parseGatewayAmount(gw.feeRaw, manifest.gatewayFormat);
        const tax = parseGatewayAmount(gw.taxRaw, manifest.gatewayFormat);
        const net = parseGatewayAmount(gw.netRaw, manifest.gatewayFormat);
        if (net !== gross - fee - tax) {
          errors.push(`fee_tax_single ${entry.caseId}: net ${net} != gross - fee - tax`);
        }
        if (bk.amountMinor !== net) {
          errors.push(`fee_tax_single ${entry.caseId}: bank ${bk.amountMinor} != net ${net}`);
        }
      }
    }

    if (entry.scenario === 'amount_date_match') {
      const bk = bankRows.get(entry.bankRowIds[0]!);
      if (bk && (allBankAmountDays.get(bk.amountMinor) ?? 0) !== 1) {
        errors.push(`amount_date_match ${entry.caseId}: amount ${bk.amountMinor} is not unique across dataset`);
      }
    }

    if (entry.scenario === 'ambiguous_pair') {
      const gwItems = entry.gatewayRowIds.map((id) => gatewayRows.get(id)!).filter(Boolean);
      const bkItems = entry.bankRowIds.map((id) => bankRows.get(id)!).filter(Boolean);
      if (gwItems.length !== 2 || bkItems.length !== 2) {
        errors.push(`ambiguous_pair ${entry.caseId}: expected 2 gateway and 2 bank rows`);
      } else {
        const amt0 = parseGatewayAmount(gwItems[0]!.netRaw, manifest.gatewayFormat);
        const amt1 = parseGatewayAmount(gwItems[1]!.netRaw, manifest.gatewayFormat);
        if (amt0 !== amt1 || bkItems[0]!.amountMinor !== amt0 || bkItems[1]!.amountMinor !== amt0) {
          errors.push(`ambiguous_pair ${entry.caseId}: amounts do not match across all 4 candidates`);
        }
      }
    }

    if (entry.scenario === 'missing_in_bank') {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      if (gw && gw.epochDay !== null) {
        const age = asOfEpochDay - gw.epochDay;
        if (age <= 7) {
          errors.push(`missing_in_bank ${entry.caseId}: age ${age} must exceed 7 days`);
        }
      }
    }

    if (entry.scenario === 'pending_or_delayed') {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      if (gw && gw.epochDay !== null) {
        const age = asOfEpochDay - gw.epochDay;
        if (age < 0 || age > 7) {
          errors.push(`pending_or_delayed ${entry.caseId}: age ${age} out of [0, 7] bounds`);
        }
      }
    }

    if (entry.scenario === 'candidate_suggestion') {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      const bk = bankRows.get(entry.bankRowIds[0]!);
      if (gw && bk) {
        const gwAmt = parseGatewayAmount(gw.grossRaw, manifest.gatewayFormat);
        const maxAmt = gwAmt > bk.amountMinor ? gwAmt : bk.amountMinor;
        const absDiff = gwAmt > bk.amountMinor ? gwAmt - bk.amountMinor : bk.amountMinor - gwAmt;
        const diffBps = (absDiff * 10000n) / maxAmt;
        if (diffBps < 30n || diffBps > 200n) {
          errors.push(
            `candidate_suggestion ${entry.caseId}: amount diff ${diffBps} bps out of [30, 200]`,
          );
        }
        if (gw.epochDay !== null && bk.epochDay !== null) {
          const dayDiff = Math.abs(bk.epochDay - gw.epochDay);
          if (dayDiff < 1 || dayDiff > 3) {
            errors.push(
              `candidate_suggestion ${entry.caseId}: date diff ${dayDiff} out of [1, 3]`,
            );
          }
        }
        const editDist = levenshteinAscii(gw.reference, bk.reference);
        if (editDist < 1 || editDist > 2) {
          errors.push(
            `candidate_suggestion ${entry.caseId}: reference edit distance ${editDist} not in [1, 2]`,
          );
        }
      }
    }
  }

  // Separation guarantee: Stage 5 and Stage 4 opposite-side amounts must differ by > 20%
  const stage5Gw: AmountEntry[] = [];
  const stage5Bk: AmountEntry[] = [];
  const stage4Gw: AmountEntry[] = [];
  const stage4Bk: AmountEntry[] = [];

  for (const entry of groundTruth) {
    if (
      entry.scenario === 'missing_in_bank' ||
      entry.scenario === 'pending_or_delayed' ||
      entry.scenario === 'refund_missing'
    ) {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      if (gw) {
        stage5Gw.push({
          caseId: entry.caseId,
          id: gw.txnId,
          amount: parseGatewayAmount(gw.grossRaw, manifest.gatewayFormat),
        });
      }
    } else if (entry.scenario === 'missing_in_gateway') {
      const bk = bankRows.get(entry.bankRowIds[0]!);
      if (bk) {
        stage5Bk.push({ caseId: entry.caseId, id: bk.utr, amount: bk.amountMinor });
      }
    } else if (entry.scenario === 'candidate_suggestion') {
      const gw = gatewayRows.get(entry.gatewayRowIds[0]!);
      const bk = bankRows.get(entry.bankRowIds[0]!);
      if (gw && bk) {
        stage4Gw.push({
          caseId: entry.caseId,
          id: gw.txnId,
          amount: parseGatewayAmount(gw.grossRaw, manifest.gatewayFormat),
        });
        stage4Bk.push({ caseId: entry.caseId, id: bk.utr, amount: bk.amountMinor });
      }
    }
  }

  checkAmountSeparation(stage5Gw, [...stage5Bk, ...stage4Bk], 'stage5-gw vs stage5/4-bk', errors);
  checkAmountSeparation(stage5Bk, stage4Gw, 'stage5-bk vs stage4-gw', errors);

  if (stage4Gw.length <= 40) {
    for (let i = 0; i < stage4Gw.length; i++) {
      for (let j = 0; j < stage4Bk.length; j++) {
        if (i === j) continue;
        const g = stage4Gw[i]!;
        const b = stage4Bk[j]!;
        if (g.amount * 4n <= b.amount * 5n && b.amount * 4n <= g.amount * 5n) {
          errors.push(
            `candidate_suggestion isolation failed: ${g.caseId} (${g.amount}) within 20% of ${b.caseId} (${b.amount})`,
          );
        }
      }
    }
  }

  for (const id of gatewayRows.keys()) {
    if (!seenGatewayIds.has(id)) {
      errors.push(`Gateway row ${id} is not referenced by any ground-truth entry`);
    }
  }
  for (const id of bankRows.keys()) {
    if (!seenBankIds.has(id)) {
      errors.push(`Bank row ${id} is not referenced by any ground-truth entry`);
    }
  }

  if (manifest.volume >= 100) {
    const seenScenarios = new Set<ScenarioName>();
    const seenInvalidKinds = new Set<string>();
    const seenFormulaPrefixes = new Set<string>();

    for (const entry of groundTruth) {
      seenScenarios.add(entry.scenario);
      if (entry.scenario === 'malformed_rows') {
        if (entry.expectedValidation && entry.expectedValidation !== 'valid') {
          seenInvalidKinds.add(entry.expectedValidation);
        } else if (entry.expectedValidation === 'valid') {
          const gw = gatewayRows.get(entry.gatewayRowIds[0] ?? '');
          if (gw) {
            if (gw.description.startsWith('=HYPERLINK')) seenFormulaPrefixes.add('=HYPERLINK');
            if (gw.description === '+1+1') seenFormulaPrefixes.add('+1+1');
            if (gw.description === '-2+3') seenFormulaPrefixes.add('-2+3');
            if (gw.description === '@SUM(1)') seenFormulaPrefixes.add('@SUM(1)');
          }
        }
      }
    }

    for (const name of SCENARIO_NAMES) {
      if (!seenScenarios.has(name)) {
        errors.push(`Minimum coverage failed (volume >= 100): missing scenario ${name}`);
      }
    }

    const requiredInvalidKinds = [
      'invalid_amount',
      'excess_decimal_precision',
      'unsupported_currency',
      'invalid_date',
      'missing_required_reference',
    ];
    for (const kind of requiredInvalidKinds) {
      if (!seenInvalidKinds.has(kind)) {
        errors.push(`Minimum coverage failed (volume >= 100): missing malformed kind ${kind}`);
      }
    }

    for (const prefix of ['=HYPERLINK', '+1+1', '-2+3', '@SUM(1)']) {
      if (!seenFormulaPrefixes.has(prefix)) {
        errors.push(`Minimum coverage failed (volume >= 100): missing formula variant ${prefix}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedRows: {
      gateway: gatewayRows.size,
      bank: bankRows.size,
      groundTruth: groundTruth.length,
    },
  };
}


import { PREVIEW_DELIMITERS, type PreviewDelimiter } from '@reconly/shared';
import { parse } from 'csv-parse/sync';

export const MAX_PREVIEW_COLUMNS = 200;
export const MAX_CELL_LENGTH = 200;
export const MAX_RECORD_SIZE_BYTES = 262_144;

const DELIMITER_CHAR: Record<PreviewDelimiter, string> = {
  comma: ',',
  semicolon: ';',
  tab: '\t',
  pipe: '|',
};

export type DelimiterConfidence = 'high' | 'medium' | 'low';

export interface DelimiterDetectionResult {
  name: PreviewDelimiter;
  confidence: DelimiterConfidence;
  singleColumn: boolean;
}

export class PreviewParseError extends Error {
  readonly code: string;
  readonly recordNumber?: number;

  constructor(code: string, message: string, recordNumber?: number) {
    super(message);
    this.name = 'PreviewParseError';
    this.code = code;
    this.recordNumber = recordNumber;
  }
}

function parseWithDelimiter(
  text: string,
  delimiterChar: string,
  maxRecords: number,
): string[][] {
  return parse(text, {
    delimiter: delimiterChar,
    relax_column_count: true,
    skip_empty_lines: true,
    bom: true,
    max_record_size: MAX_RECORD_SIZE_BYTES,
    to: maxRecords,
  }) as string[][];
}

function computeModalFieldCount(records: string[][]): {
  modalCount: number;
  fraction: number;
} {
  if (records.length === 0) {
    return { modalCount: 0, fraction: 0 };
  }

  const counts = new Map<number, number>();
  for (const row of records) {
    const len = row.length;
    counts.set(len, (counts.get(len) ?? 0) + 1);
  }

  let modalCount = 0;
  let modalFreq = 0;
  for (const [len, freq] of counts.entries()) {
    if (freq > modalFreq || (freq === modalFreq && len > modalCount)) {
      modalFreq = freq;
      modalCount = len;
    }
  }

  return {
    modalCount,
    fraction: modalFreq / records.length,
  };
}

export function detectDelimiter(
  text: string,
  sampleRecords = 51,
): DelimiterDetectionResult {
  let bestMultiCol: {
    name: PreviewDelimiter;
    fraction: number;
    modalCount: number;
  } | null = null;

  for (const candidate of PREVIEW_DELIMITERS) {
    try {
      const records = parseWithDelimiter(
        text,
        DELIMITER_CHAR[candidate],
        sampleRecords,
      );
      const { modalCount, fraction } = computeModalFieldCount(records);
      if (modalCount >= 2) {
        if (!bestMultiCol || fraction > bestMultiCol.fraction) {
          bestMultiCol = { name: candidate, fraction, modalCount };
        }
      }
    } catch {
      // Candidate delimiter failed quote-aware parsing; skip it
    }
  }

  if (!bestMultiCol) {
    return {
      name: 'comma',
      confidence: 'low',
      singleColumn: true,
    };
  }

  let confidence: DelimiterConfidence = 'low';
  if (bestMultiCol.fraction >= 0.95 && bestMultiCol.modalCount >= 2) {
    confidence = 'high';
  } else if (bestMultiCol.fraction >= 0.8) {
    confidence = 'medium';
  }

  return {
    name: bestMultiCol.name,
    confidence,
    singleColumn: false,
  };
}

export interface ParsedSample {
  headers: string[];
  rows: string[][];
  hasMoreRecords: boolean;
  raggedRecords: number[];
  truncatedCellColumns: Set<number>;
}

export function parseSample(
  text: string,
  delimiter: PreviewDelimiter,
  maxDataRows = 50,
): ParsedSample {
  let rawRecords: string[][];
  try {
    // Parse one extra data record so we can tell whether the file was truncated at 50 rows
    rawRecords = parseWithDelimiter(
      text,
      DELIMITER_CHAR[delimiter],
      maxDataRows + 2,
    );
  } catch (err) {
    const maybeRecord =
      err && typeof err === 'object' && 'record' in err && typeof err.record === 'number'
        ? err.record
        : undefined;
    throw new PreviewParseError(
      'csv_parse_error',
      maybeRecord !== undefined
        ? `Malformed CSV near record ${maybeRecord}`
        : 'Malformed CSV syntax in sample',
      maybeRecord,
    );
  }

  if (rawRecords.length === 0) {
    throw new PreviewParseError(
      'empty_or_no_header',
      'File contains no header record',
    );
  }

  const rawHeader = rawRecords[0]!;
  if (rawHeader.length === 0) {
    throw new PreviewParseError(
      'empty_or_no_header',
      'File contains no header columns',
    );
  }

  if (rawHeader.length > MAX_PREVIEW_COLUMNS) {
    throw new PreviewParseError(
      'too_many_columns',
      `CSV exceeds maximum of ${MAX_PREVIEW_COLUMNS} columns`,
    );
  }

  const headers = rawHeader.map((h) => h.trim());
  const allData = rawRecords.slice(1);
  const hasMoreRecords = allData.length > maxDataRows;
  const boundedData = hasMoreRecords ? allData.slice(0, maxDataRows) : allData;

  const raggedRecords: number[] = [];
  const truncatedCellColumns = new Set<number>();

  const rows = boundedData.map((row, rowIdx) => {
    if (row.length !== headers.length) {
      raggedRecords.push(rowIdx + 2);
    }
    return row.map((cell, colIdx) => {
      if (cell.length > MAX_CELL_LENGTH) {
        truncatedCellColumns.add(colIdx);
        return cell.slice(0, MAX_CELL_LENGTH);
      }
      return cell;
    });
  });

  return {
    headers,
    rows,
    hasMoreRecords,
    raggedRecords,
    truncatedCellColumns,
  };
}


import {
  computeHeaderFingerprint,
  importPreviewSchema,
  type ImportPreview,
  type ImportPreviewWarning,
} from '@reconly/shared';
import { detectDelimiter, parseSample } from './delimiter.js';
import { detectEncoding, detectLineEnding } from './encoding.js';
import { detectColumnTypes } from './type-detector.js';

export const MAX_PREVIEW_ROWS = 50;
export const MAX_PREVIEW_JSON_BYTES = 512 * 1024;

export interface BuildPreviewOptions {
  wasByteTruncated?: boolean;
  maxDataRows?: number;
  maxJsonBytes?: number;
}

export function buildPreview(
  input: Buffer | string,
  options: BuildPreviewOptions = {},
): ImportPreview {
  const maxDataRows = options.maxDataRows ?? MAX_PREVIEW_ROWS;
  const maxJsonBytes = options.maxJsonBytes ?? MAX_PREVIEW_JSON_BYTES;

  const encodingResult = Buffer.isBuffer(input)
    ? detectEncoding(input, { wasByteTruncated: options.wasByteTruncated })
    : {
        name: 'utf-8' as const,
        hasBom: input.startsWith('\uFEFF'),
        assumed: false,
        text: input,
      };

  const lineEnding = detectLineEnding(encodingResult.text);
  const delimiterResult = detectDelimiter(encodingResult.text, maxDataRows + 1);
  const sample = parseSample(encodingResult.text, delimiterResult.name, maxDataRows);

  const columns = detectColumnTypes(sample.headers, sample.rows);
  const headerFingerprint = computeHeaderFingerprint(sample.headers);

  const warnings: ImportPreviewWarning[] = [];

  if (encodingResult.assumed) {
    warnings.push({
      code: 'encoding_assumed',
      message: 'Sample bytes were not valid UTF-8; decoded using Windows-1252',
    });
  }

  if (lineEnding === 'mixed') {
    warnings.push({
      code: 'mixed_line_endings',
      message: 'Sample contains mixed line endings',
    });
  }

  if (delimiterResult.singleColumn) {
    warnings.push({
      code: 'single_column',
      message: 'Detected only one column; defaulted delimiter to comma',
    });
  } else if (delimiterResult.confidence === 'low') {
    warnings.push({
      code: 'delimiter_low_confidence',
      message: 'Delimiter confidence is low due to inconsistent column counts',
    });
  }

  const seenNormalizedHeaders = new Set<string>();
  let emittedEmptyHeader = false;
  let emittedDuplicateHeader = false;

  for (const col of columns) {
    if (col.normalizedName === '') {
      if (!emittedEmptyHeader) {
        emittedEmptyHeader = true;
        warnings.push({
          code: 'empty_header',
          message: 'One or more header columns are empty',
        });
      }
    } else if (seenNormalizedHeaders.has(col.normalizedName)) {
      if (!emittedDuplicateHeader) {
        emittedDuplicateHeader = true;
        warnings.push({
          code: 'duplicate_header',
          message: 'One or more header names are duplicated after normalization',
        });
      }
    } else {
      seenNormalizedHeaders.add(col.normalizedName);
    }
  }

  for (const record of sample.raggedRecords) {
    warnings.push({
      code: 'ragged_row',
      message: `Row field count differs from header count at record ${record}`,
      record,
    });
  }

  for (const colIdx of Array.from(sample.truncatedCellColumns).sort((a, b) => a - b)) {
    warnings.push({
      code: 'cell_truncated',
      message: `Column ${colIdx + 1} had cell values truncated to 200 characters`,
    });
  }

  if (columns.some((c) => c.formulaLikeCount > 0)) {
    warnings.push({
      code: 'formula_like_cells',
      message: 'One or more cells start with formula characters and are preserved as text',
    });
  }

  if (sample.rows.length === 0) {
    warnings.push({
      code: 'no_data_rows',
      message: 'File contains a header row with no data rows',
    });
  }

  const truncated = Boolean(options.wasByteTruncated || sample.hasMoreRecords);

  const preview: ImportPreview = {
    encoding: {
      name: encodingResult.name,
      hasBom: encodingResult.hasBom,
      assumed: encodingResult.assumed,
    },
    delimiter: {
      name: delimiterResult.name,
      confidence: delimiterResult.confidence,
    },
    lineEnding,
    headerFingerprint,
    columns,
    rows: sample.rows,
    previewRowCount: sample.rows.length,
    truncated,
    warnings,
  };

  if (truncated) {
    warnings.push({
      code: 'preview_truncated',
      message: 'Preview output was truncated to fit sample limits',
    });
  }

  while (
    Buffer.byteLength(JSON.stringify(preview), 'utf8') > maxJsonBytes &&
    preview.rows.length > 0
  ) {
    preview.rows.pop();
    preview.previewRowCount = preview.rows.length;
    if (!preview.truncated) {
      preview.truncated = true;
      warnings.push({
        code: 'preview_truncated',
        message: 'Preview output was truncated to fit sample limits',
      });
    }
  }

  return importPreviewSchema.parse(preview);
}

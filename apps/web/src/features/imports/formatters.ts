import type {
  ImportBatchFailure,
  ImportBatchStatus,
  ImportPreviewWarning,
} from '@reconly/shared';
import type { BadgeVariant } from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';

export const MAX_CLIENT_UPLOAD_BYTES = 52_428_800; // 50 MiB

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTimestamp(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function statusBadgeVariant(status: ImportBatchStatus): BadgeVariant {
  switch (status) {
    case 'uploaded':
      return 'neutral';
    case 'previewed':
    case 'mapped':
    case 'validated':
      return 'info';
    case 'committed':
      return 'success';
    case 'failed':
      return 'danger';
    case 'cancelled':
      return 'neutral';
  }
}

export function formatImportStatusLabel(status: ImportBatchStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function mapUploadError(err: unknown): { message: string; requestId?: string } {
  if (err instanceof NetworkError) {
    return { message: err.message };
  }
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'payload_too_large':
        return {
          message: 'File exceeds the 50 MB upload limit.',
          requestId: err.requestId,
        };
      case 'unsupported_file_type':
        return {
          message: 'Unsupported file type. Upload a valid CSV or plain text file.',
          requestId: err.requestId,
        };
      case 'empty_file':
        return {
          message: 'The selected file is empty.',
          requestId: err.requestId,
        };
      case 'too_many_lines':
        return {
          message: 'File exceeds the maximum allowed line count.',
          requestId: err.requestId,
        };
      case 'too_many_attempts': {
        const mins = err.retryAfterSeconds ? Math.max(1, Math.ceil(err.retryAfterSeconds / 60)) : null;
        return {
          message: mins
            ? `Upload rate limit reached. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`
            : 'Upload rate limit reached. Try again later.',
          requestId: err.requestId,
        };
      }
      default:
        return {
          message: err.detail || err.title || 'Upload failed.',
          requestId: err.requestId,
        };
    }
  }
  return { message: 'Upload failed. Please try again.' };
}

export function mapWarningMessage(warning: ImportPreviewWarning): string {
  switch (warning.code) {
    case 'encoding_assumed':
      return 'File is not valid UTF-8; decoded using Windows-1252.';
    case 'delimiter_low_confidence':
      return 'Delimiter detection had low confidence across sample rows.';
    case 'single_column':
      return 'Only one column was detected; defaulted delimiter to comma.';
    case 'duplicate_header':
      return 'One or more header names are duplicated.';
    case 'empty_header':
      return 'One or more header columns are empty.';
    case 'ragged_row':
      return warning.record
        ? `Row ${warning.record} has a different number of columns than the header.`
        : 'One or more rows have a different number of columns than the header.';
    case 'formula_like_cells':
      return 'Cells starting with =, +, -, or @ were detected and preserved as plain text.';
    case 'no_data_rows':
      return 'File contains a header row with no data rows.';
    case 'preview_truncated':
      return 'Preview rows were truncated to fit the 512 KB preview size limit.';
    case 'cell_truncated':
      return 'Long cell values were truncated to 200 characters in preview.';
    case 'mixed_line_endings':
      return 'File contains mixed line endings (LF and CRLF).';
  }
}

export function mapFailureMessage(failure: ImportBatchFailure): string {
  switch (failure.code) {
    case 'storage_file_missing':
      return 'The uploaded file is no longer available in storage.';
    case 'empty_or_no_header':
      return 'The file does not contain a readable header row.';
    case 'too_many_columns':
      return 'The file exceeds the maximum of 200 columns.';
    case 'csv_parse_error':
      return 'The file contains malformed CSV syntax that could not be parsed.';
    case 'too_many_rows':
      return 'The file exceeds the maximum allowed row count.';
    default:
      return failure.message || 'Import processing failed.';
  }
}


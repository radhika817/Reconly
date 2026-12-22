export class NonRetryableError extends Error {
  readonly code: string;
  readonly summary: string;

  constructor(code: string, summary: string) {
    super(summary);
    this.name = 'NonRetryableError';
    this.code = code;
    this.summary = sanitizeSummaryText(summary);
  }
}

export function sanitizeSummaryText(raw: string): string {
  // Take only the first non-empty line, collapse whitespace, and cap at 500 chars.
  // Never persist stack frames or file paths in user-facing error summaries.
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? 'Job execution failed';
  const cleaned = firstLine.replace(/\s+/g, ' ');
  return cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned;
}

export function sanitizeJobError(err: unknown): {
  code: string;
  summary: string;
  retryable: boolean;
} {
  if (err instanceof NonRetryableError) {
    return {
      code: err.code,
      summary: err.summary,
      retryable: false,
    };
  }
  if (err instanceof Error) {
    return {
      code: 'job_execution_error',
      summary: sanitizeSummaryText(err.message || err.name),
      retryable: true,
    };
  }
  return {
    code: 'job_execution_error',
    summary: 'Job execution failed',
    retryable: true,
  };
}


import { createHash, type Hash } from 'node:crypto';
import path from 'node:path';
import { AppError } from '../../http/errors.js';

export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'application/vnd.ms-excel',
  'text/plain',
]);

export const ALLOWED_UPLOAD_EXTENSIONS = new Set(['.csv', '.txt', '']);

export const SNIFF_BYTES = 4096;

/**
 * Sanitizes an uploaded filename for display-only metadata.
 * Strips directory components, path separators, and control characters;
 * never used to construct storage paths.
 */
export function sanitizeDisplayFilename(raw: string | undefined): string {
  if (!raw) {
    return 'upload.csv';
  }
  const normalized = raw.replaceAll('\\', '/');
  const base = normalized.split('/').pop() ?? '';
  // Remove ASCII control characters (0x00-0x1F, 0x7F)
  let cleaned = '';
  for (const ch of base) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += ch;
    }
  }
  cleaned = cleaned.trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return 'upload.csv';
  }
  return cleaned.slice(0, 255);
}

export function validateDeclaredFileType(mimeType: string, filename: string): void {
  const normalizedMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(normalizedMime)) {
    throw new AppError({
      status: 415,
      code: 'unsupported_file_type',
      title: 'Unsupported Media Type',
      detail: 'Only CSV or plain text files are supported',
    });
  }

  const ext = path.extname(filename).toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
    throw new AppError({
      status: 415,
      code: 'unsupported_file_type',
      title: 'Unsupported Media Type',
      detail: 'Only .csv or .txt file extensions are supported',
    });
  }
}

const BINARY_SIGNATURES: ReadonlyArray<{ name: string; bytes: readonly number[] }> = [
  { name: 'PDF', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // %PDF-
  { name: 'ZIP', bytes: [0x50, 0x4b, 0x03, 0x04] }, // PK..
  { name: 'ZIP_EMPTY', bytes: [0x50, 0x4b, 0x05, 0x06] },
  { name: 'PNG', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { name: 'JPEG', bytes: [0xff, 0xd8, 0xff] },
  { name: 'GZIP', bytes: [0x1f, 0x8b, 0x08] },
];

function startsWithBytes(buf: Buffer, sig: readonly number[]): boolean {
  if (buf.length < sig.length) {
    return false;
  }
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Inspects the first <= 4 KiB of an upload for NUL bytes or binary magic numbers.
 * Allows UTF-8 BOM (EF BB BF).
 */
export function sniffUploadHeader(header: Buffer): void {
  const slice = header.subarray(0, SNIFF_BYTES);
  if (slice.includes(0x00)) {
    throw new AppError({
      status: 415,
      code: 'unsupported_file_type',
      title: 'Unsupported Media Type',
      detail: 'Binary content (NUL bytes) is not allowed in CSV uploads',
    });
  }
  for (const sig of BINARY_SIGNATURES) {
    if (startsWithBytes(slice, sig.bytes)) {
      throw new AppError({
        status: 415,
        code: 'unsupported_file_type',
        title: 'Unsupported Media Type',
        detail: 'Binary file signature detected; expected CSV text',
      });
    }
  }
}

export interface IncrementalUploadMetrics {
  update(chunk: Buffer): void;
  digestHex(): string;
  readonly byteCount: number;
  readonly lineCount: number;
}

export function createIncrementalHasher(): IncrementalUploadMetrics {
  const hash: Hash = createHash('sha256');
  let byteCount = 0;
  let lineCount = 0;

  return {
    update(chunk: Buffer): void {
      hash.update(chunk);
      byteCount += chunk.length;
      for (let i = 0; i < chunk.length; i++) {
        if (chunk[i] === 0x0a) {
          lineCount += 1;
        }
      }
    },
    digestHex(): string {
      return hash.digest('hex');
    },
    get byteCount(): number {
      return byteCount;
    },
    get lineCount(): number {
      return lineCount;
    },
  };
}


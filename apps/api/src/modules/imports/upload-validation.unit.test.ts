import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createIncrementalHasher,
  sanitizeDisplayFilename,
  sniffUploadHeader,
  validateDeclaredFileType,
} from './upload-validation.js';

describe('upload-validation unit tests', () => {
  it('sanitizes filenames by stripping directories, separators, control chars, and truncating to 255', () => {
    expect(sanitizeDisplayFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeDisplayFilename('a/b\\c.csv')).toBe('c.csv');
    expect(sanitizeDisplayFilename('bad\x00name\x1f.csv')).toBe('badname.csv');
    expect(sanitizeDisplayFilename('')).toBe('upload.csv');
    expect(sanitizeDisplayFilename('..')).toBe('upload.csv');
    expect(sanitizeDisplayFilename(`${'a'.repeat(300)}.csv`).length).toBe(255);
  });

  it('validates declared MIME types and extensions', () => {
    expect(() => validateDeclaredFileType('text/csv; charset=utf-8', 'data.csv')).not.toThrow();
    expect(() => validateDeclaredFileType('text/plain', 'data.txt')).not.toThrow();
    expect(() => validateDeclaredFileType('application/vnd.ms-excel', 'data.csv')).not.toThrow();

    expect(() => validateDeclaredFileType('image/png', 'data.csv')).toThrow(/CSV/i);
    expect(() => validateDeclaredFileType('text/csv', 'malware.exe')).toThrow(/extension/i);
  });

  it('rejects binary signatures and NUL bytes while allowing UTF-8 BOM CSV', () => {
    expect(() => sniffUploadHeader(Buffer.from('a,b,c\n1,2,3\n'))).not.toThrow();
    expect(() =>
      sniffUploadHeader(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a,b\n1,2\n')])),
    ).not.toThrow();

    expect(() => sniffUploadHeader(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toThrow();
    expect(() => sniffUploadHeader(Buffer.from('%PDF-1.7\n'))).toThrow();
    expect(() => sniffUploadHeader(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]))).toThrow();
    expect(() => sniffUploadHeader(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toThrow();
    expect(() => sniffUploadHeader(Buffer.from([0x1f, 0x8b, 0x08, 0x00]))).toThrow();
    expect(() => sniffUploadHeader(Buffer.from('a,b\x00c,d\n'))).toThrow();
  });

  it('computes incremental sha256, byte count, and line count matching whole-buffer hash', () => {
    const payload = Buffer.from('h1,h2\n1,2\n3,4\n=HYPERLINK("http://x","y")\n', 'utf8');
    const expectedSha = createHash('sha256').update(payload).digest('hex');

    for (const splitSize of [1, 3, 7, 16, payload.length]) {
      const hasher = createIncrementalHasher();
      for (let i = 0; i < payload.length; i += splitSize) {
        hasher.update(payload.subarray(i, i + splitSize));
      }
      expect(hasher.digestHex()).toBe(expectedSha);
      expect(hasher.byteCount).toBe(payload.length);
      expect(hasher.lineCount).toBe(4);
    }
  });
});


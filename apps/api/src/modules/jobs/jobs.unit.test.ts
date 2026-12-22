import { describe, expect, it, vi } from 'vitest';
import { canonicalJson, hashRequestBody } from '../../http/middleware/idempotency.js';
import { decodeJobCursor, encodeJobCursor } from './jobs.cursor.js';
import { NonRetryableError, sanitizeJobError } from './jobs.errors.js';
import { createProgressTracker } from './jobs.progress.js';

describe('jobs unit tests', () => {
  it('encodes and decodes job cursors round-trip and rejects malformed cursors', () => {
    const date = new Date('2026-03-31T10:00:00.000Z');
    const id = '10000000-0000-4000-8000-000000000001';
    const encoded = encodeJobCursor(date, id);

    expect(decodeJobCursor(encoded)).toEqual({
      createdAt: '2026-03-31T10:00:00.000Z',
      id,
    });
    expect(decodeJobCursor('')).toBeNull();
    expect(decodeJobCursor('not-base64-json')).toBeNull();
    expect(decodeJobCursor(undefined)).toBeNull();
  });

  it('rate-limits progress writes to at most once per interval plus final flush', async () => {
    let clock = 1000;
    const writes: Array<{ done: number; total: number | null }> = [];
    const tracker = createProgressTracker({
      intervalMs: 1000,
      now: () => clock,
      write: async (done, total) => {
        writes.push({ done, total });
      },
    });

    await tracker.setProgress(1, 10); // writes immediately (first write)
    clock = 1200;
    await tracker.setProgress(2, 10); // throttled
    clock = 1500;
    await tracker.setProgress(3, 10); // throttled
    clock = 2100;
    await tracker.setProgress(4, 10); // >= 1000ms elapsed -> writes
    await tracker.setProgress(5, 10); // throttled
    await tracker.flush(); // writes pending 5

    expect(writes).toEqual([
      { done: 1, total: 10 },
      { done: 4, total: 10 },
      { done: 5, total: 10 },
    ]);
  });

  it('hashes canonical JSON independently of object key order', () => {
    const a = { b: 2, a: 1, nested: { z: true, a: [1, { y: 'y', x: 'x' }] } };
    const b = { nested: { a: [1, { x: 'x', y: 'y' }], z: true }, a: 1, b: 2 };

    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(hashRequestBody(a)).toBe(hashRequestBody(b));
    expect(hashRequestBody({ a: 1 })).not.toBe(hashRequestBody({ a: 2 }));
  });

  it('sanitizes errors to a single-line <=500-char summary without stack traces', () => {
    const err = new Error('Something broke\n    at Object.<anonymous> (/app/secret.ts:42:5)');
    const sanitized = sanitizeJobError(err);
    expect(sanitized.retryable).toBe(true);
    expect(sanitized.summary).toBe('Something broke');
    expect(sanitized.summary).not.toContain('/app/secret.ts');

    const nonRetryable = sanitizeJobError(
      new NonRetryableError('bad_input', 'x'.repeat(600)),
    );
    expect(nonRetryable.retryable).toBe(false);
    expect(nonRetryable.code).toBe('bad_input');
    expect(nonRetryable.summary.length).toBe(500);
    vi.restoreAllMocks();
  });
});


import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  computeHeaderFingerprint,
  normalizeHeaderName,
  sha256HexUtf8,
} from './header-fingerprint.js';

describe('header-fingerprint SHA-256 and normalization', () => {
  it('matches node:crypto sha256 across block boundary byte lengths', () => {
    const lengths = [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000];
    for (const len of lengths) {
      const input = 'a'.repeat(len);
      const expected = createHash('sha256').update(input, 'utf8').digest('hex');
      expect(sha256HexUtf8(input), `length=${len}`).toBe(expected);
    }
  });

  it('matches node:crypto sha256 for multi-byte Unicode strings', () => {
    const samples = [
      '₹',
      'é',
      '🚀',
      'Amount (₹) · café · 🚀',
      '₹'.repeat(22), // 66 UTF-8 bytes
    ];
    for (const input of samples) {
      const expected = createHash('sha256').update(input, 'utf8').digest('hex');
      expect(sha256HexUtf8(input), `input=${input}`).toBe(expected);
    }
  });

  it('normalizes headers and computes order-sensitive fingerprints', () => {
    expect(normalizeHeaderName('\uFEFF  Gross\t Amount ')).toBe('gross amount');
    const a = computeHeaderFingerprint(['Txn ID', 'Gross Amount']);
    const b = computeHeaderFingerprint(['\uFEFF txn   id ', 'gross\tamount']);
    const c = computeHeaderFingerprint(['Gross Amount', 'Txn ID']);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});


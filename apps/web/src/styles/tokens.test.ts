import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  return (Math.max(lumA, lumB) + 0.05) / (Math.min(lumA, lumB) + 0.05);
}

function readToken(css: string, name: string): string {
  const match = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!match) {
    throw new Error(`Missing token ${name}`);
  }
  return match[1]!;
}

describe('Design tokens WCAG AA contrast', () => {
  it('ensures --color-text-tertiary meets >= 4.5:1 on white, page background, and subtle surface', () => {
    const css = readFileSync(path.join(__dirname, 'tokens.css'), 'utf8');
    const tertiary = readToken(css, '--color-text-tertiary');
    const white = readToken(css, '--color-surface');
    const pageBg = readToken(css, '--color-bg-page');
    const subtleBg = readToken(css, '--color-surface-subtle');

    expect(contrastRatio(tertiary, white)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tertiary, pageBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(tertiary, subtleBg)).toBeGreaterThanOrEqual(4.5);
  });
});


export interface Prng {
  /** Returns a deterministic unsigned 32-bit integer. */
  nextUint32(): number;
  /** Returns a deterministic integer in [minInclusive, maxInclusive]. */
  nextInt(minInclusive: number, maxInclusive: number): number;
  /** Picks one element from a non-empty array. */
  pick<T>(items: readonly T[]): T;
  /** Generates a deterministic alphanumeric string of the given length. */
  nextAlphaNum(length: number): string;
}

const ALPHANUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Mulberry32 deterministic 32-bit PRNG.
 * Pure integer arithmetic; never calls Math.random or wall-clock time.
 */
export function createPrng(seed: number): Prng {
  let state = seed >>> 0;

  function nextUint32(): number {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  function nextInt(minInclusive: number, maxInclusive: number): number {
    if (!Number.isInteger(minInclusive) || !Number.isInteger(maxInclusive)) {
      throw new Error('nextInt bounds must be integers');
    }
    if (maxInclusive < minInclusive) {
      throw new Error(`Invalid nextInt bounds: [${minInclusive}, ${maxInclusive}]`);
    }
    const span = maxInclusive - minInclusive + 1;
    // Rejection sampling avoids modulo bias across 32-bit space
    const limit = Math.floor(0x1_0000_0000 / span) * span;
    let r = nextUint32();
    while (r >= limit) {
      r = nextUint32();
    }
    return minInclusive + (r % span);
  }

  function pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error('Cannot pick from empty array');
    }
    return items[nextInt(0, items.length - 1)]!;
  }

  function nextAlphaNum(length: number): string {
    let out = '';
    for (let i = 0; i < length; i++) {
      out += ALPHANUM[nextInt(0, ALPHANUM.length - 1)]!;
    }
    return out;
  }

  return {
    nextUint32,
    nextInt,
    pick,
    nextAlphaNum,
  };
}


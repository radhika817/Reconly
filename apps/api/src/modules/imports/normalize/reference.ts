export interface ReferenceNormalizeOptions {
  trim: boolean;
  uppercase: boolean;
  stripPrefixes: readonly string[];
}

/**
 * Normalizes a payment/settlement reference using NFKC normalization, optional
 * trim, locale-independent uppercase, and longest-first prefix stripping.
 */
export function normalizeReference(
  raw: string | undefined | null,
  options: ReferenceNormalizeOptions,
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }

  let s = raw.normalize('NFKC');
  if (options.trim) {
    s = s.trim();
  }
  if (options.uppercase) {
    s = s.toUpperCase();
  }

  if (options.stripPrefixes.length > 0) {
    const sorted = [...options.stripPrefixes]
      .filter((p) => p.length > 0)
      .map((p) => (options.uppercase ? p.normalize('NFKC').toUpperCase() : p.normalize('NFKC')))
      .sort((a, b) => b.length - a.length);

    for (const prefix of sorted) {
      if (s.startsWith(prefix)) {
        s = s.slice(prefix.length);
        if (options.trim) {
          s = s.trim();
        }
        break;
      }
    }
  }

  return s.length === 0 ? null : s;
}


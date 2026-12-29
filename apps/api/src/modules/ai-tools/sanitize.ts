import { AI_TOOL_MAX_STRING_LENGTH } from '@reconly/shared';

/**
 * Central list of field names whose string values should be masked with maskAccountLike.
 * Intentionally empty for now (Decision 6: current datasets have no bank account fields;
 * transaction narration/description are never masked).
 */
export const MASKED_FIELDS: readonly string[] = [];

// Strip ASCII C0 (0x00-0x1F), DEL (0x7F), C1 (0x80-0x9F), and Unicode bidi/directionality controls.
const CONTROL_AND_BIDI_RE =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export function stripControlChars(value: string): string {
  return value.replace(CONTROL_AND_BIDI_RE, '');
}

export function maskAccountLike(value: string): string {
  const cleaned = stripControlChars(value).trim();
  if (cleaned.length <= 4) {
    return '****';
  }
  const maskedPrefix = cleaned.slice(0, -4).replace(/[A-Za-z0-9]/g, '*');
  return `${maskedPrefix}${cleaned.slice(-4)}`;
}

export function sanitizeToolData<T>(
  value: T,
  maxLen: number = AI_TOOL_MAX_STRING_LENGTH,
): { data: T; truncated: boolean } {
  let truncated = false;
  const maskedSet = new Set(MASKED_FIELDS);

  function walk(node: unknown, fieldName?: string): unknown {
    if (typeof node === 'string') {
      let clean = stripControlChars(node);
      if (fieldName && maskedSet.has(fieldName)) {
        clean = maskAccountLike(clean);
      }
      if (clean.length > maxLen) {
        truncated = true;
        return clean.slice(0, maxLen);
      }
      return clean;
    }

    if (Array.isArray(node)) {
      return node.map((item) => walk(item));
    }

    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v, k);
      }
      return out;
    }

    return node;
  }

  return {
    data: walk(value) as T,
    truncated,
  };
}


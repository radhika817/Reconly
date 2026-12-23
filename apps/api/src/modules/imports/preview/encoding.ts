import iconv from 'iconv-lite';

export type DetectedEncodingName = 'utf-8' | 'windows-1252';
export type DetectedLineEnding = 'lf' | 'crlf' | 'cr' | 'mixed';

export interface EncodingDetectionResult {
  name: DetectedEncodingName;
  hasBom: boolean;
  assumed: boolean;
  text: string;
}

/**
 * If a valid UTF-8 stream is sliced at PREVIEW_MAX_BYTES, the final 1..3 bytes may
 * be an incomplete multi-byte UTF-8 sequence. Trim only that incomplete trailing
 * sequence when wasByteTruncated is true so valid UTF-8 isn't misdetected as 1252.
 */
function trimIncompleteTrailingUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) {
    return buf;
  }
  const lookback = Math.min(4, buf.length);
  for (let i = 1; i <= lookback; i++) {
    const byte = buf[buf.length - i]!;
    if ((byte & 0x80) === 0) {
      // ASCII byte ends any sequence cleanly
      return buf;
    }
    if ((byte & 0xc0) === 0xc0) {
      // Found lead byte of a multi-byte sequence
      let expectedLen = 2;
      if ((byte & 0xf8) === 0xf0) expectedLen = 4;
      else if ((byte & 0xf0) === 0xe0) expectedLen = 3;
      if (i < expectedLen) {
        return buf.subarray(0, buf.length - i);
      }
      return buf;
    }
  }
  return buf;
}

export function detectEncoding(
  buffer: Buffer,
  options?: { wasByteTruncated?: boolean },
): EncodingDetectionResult {
  const hasBom =
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf;

  const payload = hasBom ? buffer.subarray(3) : buffer;
  const utf8Candidate = options?.wasByteTruncated
    ? trimIncompleteTrailingUtf8(payload)
    : payload;

  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(utf8Candidate);
    return {
      name: 'utf-8',
      hasBom,
      assumed: false,
      text,
    };
  } catch {
    const text = iconv.decode(payload, 'win1252');
    return {
      name: 'windows-1252',
      hasBom: false,
      assumed: true,
      text,
    };
  }
}

export function detectLineEnding(text: string): DetectedLineEnding {
  let hasCrlf = false;
  let hasLf = false;
  let hasCr = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 13) {
      if (i + 1 < text.length && text.charCodeAt(i + 1) === 10) {
        hasCrlf = true;
        i += 1;
      } else {
        hasCr = true;
      }
    } else if (ch === 10) {
      hasLf = true;
    }
  }

  const kinds = (hasCrlf ? 1 : 0) + (hasLf ? 1 : 0) + (hasCr ? 1 : 0);
  if (kinds > 1) {
    return 'mixed';
  }
  if (hasCrlf) return 'crlf';
  if (hasCr) return 'cr';
  return 'lf';
}


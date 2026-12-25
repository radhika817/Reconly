const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * SQL projection for a PostgreSQL timestamptz column formatted at full microsecond
 * precision in UTC so keyset cursors never lose sub-millisecond ordering.
 */
export function cursorTimestampSql(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at`;
}

export function encodeCursorPayload<T extends Record<string, unknown>>(payload: T): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeCursorPayload<T>(
  raw: unknown,
  guard: (val: unknown) => val is T,
): T | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return guard(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export interface TimestampCursor {
  createdAt: string;
  id: string;
}

export function encodeTimestampCursor(createdAt: Date | string, id: string): string {
  const ts = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  return encodeCursorPayload({ createdAt: ts, id });
}

export function decodeTimestampCursor(raw: unknown): TimestampCursor | null {
  return decodeCursorPayload(raw, (val): val is TimestampCursor => {
    if (!val || typeof val !== 'object') return false;
    const obj = val as { createdAt?: unknown; id?: unknown };
    return (
      typeof obj.createdAt === 'string' &&
      typeof obj.id === 'string' &&
      !Number.isNaN(Date.parse(obj.createdAt)) &&
      UUID_REGEX.test(obj.id)
    );
  });
}


import {
  decodeTimestampCursor,
  encodeTimestampCursor,
  type TimestampCursor,
} from '../../http/cursor.js';

export type JobCursor = TimestampCursor;

export function encodeJobCursor(createdAt: Date | string, id: string): string {
  return encodeTimestampCursor(createdAt, id);
}

export function decodeJobCursor(raw: unknown): JobCursor | null {
  return decodeTimestampCursor(raw);
}

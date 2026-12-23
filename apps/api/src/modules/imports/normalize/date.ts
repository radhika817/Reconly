import type { DateFormatOption, RowIssue } from '@reconly/shared';

const YYYY_MM_DD = /^(\d{4})-(\d{2})-(\d{2})$/;
const DD_MM_YYYY_SLASH = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const DD_MM_YYYY_DASH = /^(\d{2})-(\d{2})-(\d{4})$/;
const MM_DD_YYYY_SLASH = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const ISO8601_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?(Z|([+-])(\d{2}):(\d{2}))$/;
const DMY_DASH_HM = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const DMY_SLASH_HM = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1]!;
}

function isValidTime(hour: number, minute: number, second: number): boolean {
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

function formatYmd(year: number, month: number, day: number): string {
  return `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
}

function getZoneLocalParts(utcMs: number, timezone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const parts = formatter.formatToParts(new Date(utcMs));
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number.parseInt(part.value, 10);
    }
  }
  return {
    year: map.year!,
    month: map.month!,
    day: map.day!,
    hour: map.hour === 24 ? 0 : map.hour!,
    minute: map.minute!,
    second: map.second!,
  };
}

function localWallClockUtcMs(utcMs: number, timezone: string, ms: number): number {
  const p = getZoneLocalParts(utcMs, timezone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, ms);
}

function convertLocalToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timezone: string,
):
  | { ok: true; utcMs: number; ambiguous: boolean }
  | { ok: false; code: 'nonexistent_local_time'; message: string } {
  const targetWallMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const offset1 = localWallClockUtcMs(targetWallMs, timezone, ms) - targetWallMs;
  let candidate = targetWallMs - offset1;

  if (localWallClockUtcMs(candidate, timezone, ms) !== targetWallMs) {
    const offset2 = localWallClockUtcMs(candidate, timezone, ms) - candidate;
    candidate = targetWallMs - offset2;
    if (localWallClockUtcMs(candidate, timezone, ms) !== targetWallMs) {
      return {
        ok: false,
        code: 'nonexistent_local_time',
        message: 'Local date and time do not exist in the configured timezone',
      };
    }
  }

  // Check for DST overlap (1 hour or 30 minutes)
  let ambiguous = false;
  for (const delta of [3_600_000, 1_800_000]) {
    if (localWallClockUtcMs(candidate - delta, timezone, ms) === targetWallMs) {
      candidate -= delta;
      ambiguous = true;
      break;
    }
    if (localWallClockUtcMs(candidate + delta, timezone, ms) === targetWallMs) {
      ambiguous = true;
      break;
    }
  }

  return { ok: true, utcMs: candidate, ambiguous };
}

export type ParseDateResult =
  | { ok: true; date: string }
  | { ok: false; code: 'invalid_date'; message: string };

export function parseDate(rawText: string, format: DateFormatOption): ParseDateResult {
  const text = rawText.trim();
  let y = 0;
  let m = 0;
  let d = 0;

  if (format === 'YYYY-MM-DD') {
    const match = YYYY_MM_DD.exec(text);
    if (!match) return { ok: false, code: 'invalid_date', message: 'Date does not match YYYY-MM-DD' };
    y = Number.parseInt(match[1]!, 10);
    m = Number.parseInt(match[2]!, 10);
    d = Number.parseInt(match[3]!, 10);
  } else if (format === 'DD/MM/YYYY') {
    const match = DD_MM_YYYY_SLASH.exec(text);
    if (!match) return { ok: false, code: 'invalid_date', message: 'Date does not match DD/MM/YYYY' };
    d = Number.parseInt(match[1]!, 10);
    m = Number.parseInt(match[2]!, 10);
    y = Number.parseInt(match[3]!, 10);
  } else if (format === 'DD-MM-YYYY') {
    const match = DD_MM_YYYY_DASH.exec(text);
    if (!match) return { ok: false, code: 'invalid_date', message: 'Date does not match DD-MM-YYYY' };
    d = Number.parseInt(match[1]!, 10);
    m = Number.parseInt(match[2]!, 10);
    y = Number.parseInt(match[3]!, 10);
  } else if (format === 'MM/DD/YYYY') {
    const match = MM_DD_YYYY_SLASH.exec(text);
    if (!match) return { ok: false, code: 'invalid_date', message: 'Date does not match MM/DD/YYYY' };
    m = Number.parseInt(match[1]!, 10);
    d = Number.parseInt(match[2]!, 10);
    y = Number.parseInt(match[3]!, 10);
  } else {
    return { ok: false, code: 'invalid_date', message: 'Expected a date-only format' };
  }

  if (!isValidCalendarDate(y, m, d)) {
    return { ok: false, code: 'invalid_date', message: 'Calendar date is invalid' };
  }

  return { ok: true, date: formatYmd(y, m, d) };
}

export type ParseDateTimeResult =
  | {
      ok: true;
      occurredAt: string;
      occurredAtPrecision: 'datetime' | 'date';
      valueDate: string;
      warnings: RowIssue[];
    }
  | { ok: false; code: 'invalid_date' | 'nonexistent_local_time'; message: string };

export function parseDateTime(
  rawText: string,
  format: DateFormatOption,
  timezone: string,
): ParseDateTimeResult {
  const text = rawText.trim();

  if (
    format === 'YYYY-MM-DD' ||
    format === 'DD/MM/YYYY' ||
    format === 'DD-MM-YYYY' ||
    format === 'MM/DD/YYYY'
  ) {
    const dRes = parseDate(text, format);
    if (!dRes.ok) return dRes;
    const parts = YYYY_MM_DD.exec(dRes.date)!;
    const y = Number.parseInt(parts[1]!, 10);
    const m = Number.parseInt(parts[2]!, 10);
    const d = Number.parseInt(parts[3]!, 10);
    const utcRes = convertLocalToUtc(y, m, d, 0, 0, 0, 0, timezone);
    if (!utcRes.ok) return utcRes;
    const warnings: RowIssue[] = utcRes.ambiguous
      ? [
          {
            code: 'ambiguous_local_time',
            severity: 'warning',
            message: 'Local midnight fell during a DST overlap; earlier instant selected',
          },
        ]
      : [];
    return {
      ok: true,
      occurredAt: new Date(utcRes.utcMs).toISOString(),
      occurredAtPrecision: 'date',
      valueDate: dRes.date,
      warnings,
    };
  }

  if (format === 'ISO8601') {
    const match = ISO8601_WITH_OFFSET.exec(text);
    if (!match) {
      return { ok: false, code: 'invalid_date', message: 'Datetime does not match ISO-8601' };
    }
    const y = Number.parseInt(match[1]!, 10);
    const m = Number.parseInt(match[2]!, 10);
    const d = Number.parseInt(match[3]!, 10);
    const hh = Number.parseInt(match[4]!, 10);
    const mm = Number.parseInt(match[5]!, 10);
    const ss = match[6] ? Number.parseInt(match[6], 10) : 0;
    const ms = match[7] ? Number.parseInt(match[7].padEnd(3, '0'), 10) : 0;
    if (!isValidCalendarDate(y, m, d) || !isValidTime(hh, mm, ss)) {
      return { ok: false, code: 'invalid_date', message: 'Datetime calendar or time value is invalid' };
    }

    let offsetMinutes = 0;
    if (match[8] !== 'Z') {
      const sign = match[9] === '-' ? -1 : 1;
      const offH = Number.parseInt(match[10]!, 10);
      const offM = Number.parseInt(match[11]!, 10);
      if (offH > 23 || offM > 59) {
        return { ok: false, code: 'invalid_date', message: 'Timezone offset is out of range' };
      }
      offsetMinutes = sign * (offH * 60 + offM);
    }

    const utcMs = Date.UTC(y, m - 1, d, hh, mm, ss, ms) - offsetMinutes * 60_000;
    const localInOrg = getZoneLocalParts(utcMs, timezone);
    return {
      ok: true,
      occurredAt: new Date(utcMs).toISOString(),
      occurredAtPrecision: 'datetime',
      valueDate: formatYmd(localInOrg.year, localInOrg.month, localInOrg.day),
      warnings: [],
    };
  }

  const dmyMatch =
    format === 'DD-MM-YYYY HH:mm' ? DMY_DASH_HM.exec(text) : DMY_SLASH_HM.exec(text);
  if (!dmyMatch) {
    return { ok: false, code: 'invalid_date', message: `Datetime does not match ${format}` };
  }

  const d = Number.parseInt(dmyMatch[1]!, 10);
  const m = Number.parseInt(dmyMatch[2]!, 10);
  const y = Number.parseInt(dmyMatch[3]!, 10);
  const hh = Number.parseInt(dmyMatch[4]!, 10);
  const mm = Number.parseInt(dmyMatch[5]!, 10);
  const ss = dmyMatch[6] ? Number.parseInt(dmyMatch[6], 10) : 0;

  if (!isValidCalendarDate(y, m, d) || !isValidTime(hh, mm, ss)) {
    return { ok: false, code: 'invalid_date', message: 'Datetime calendar or time value is invalid' };
  }

  const utcRes = convertLocalToUtc(y, m, d, hh, mm, ss, 0, timezone);
  if (!utcRes.ok) return utcRes;

  const warnings: RowIssue[] = utcRes.ambiguous
    ? [
        {
          code: 'ambiguous_local_time',
          severity: 'warning',
          message: 'Local time fell during a DST overlap; earlier instant selected',
        },
      ]
    : [];

  return {
    ok: true,
    occurredAt: new Date(utcRes.utcMs).toISOString(),
    occurredAtPrecision: 'datetime',
    valueDate: formatYmd(y, m, d),
    warnings,
  };
}


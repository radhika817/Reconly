import type { ImportPreviewColumn, PreviewDetectedType } from '@reconly/shared';
import { normalizeHeaderName } from '@reconly/shared';

const INTEGER_REGEX = /^-?\d+$/;
const PLAIN_DECIMAL_REGEX = /^-?\d+\.\d+$/;
const WESTERN_GROUPING_REGEX = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;
const INDIAN_GROUPING_STRICT_REGEX = /^-?\d{1,2}(,\d{2})+,\d{3}(\.\d+)?$/;

const YYYY_MM_DD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const SLASH_DATE_REGEX = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const DASH_DMY_REGEX = /^(\d{2})-(\d{2})-(\d{4})$/;

const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const DMY_DASH_DATETIME_REGEX =
  /^(\d{2})-(\d{2})-(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;
const DMY_SLASH_DATETIME_REGEX =
  /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})(?::(\d{2}))?$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) {
    return false;
  }
  const daysInMonth = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  return day <= daysInMonth[month - 1]!;
}

function isValidTime(hour: number, minute: number, second = 0): boolean {
  return (
    hour >= 0 &&
    hour <= 23 &&
    minute >= 0 &&
    minute <= 59 &&
    second >= 0 &&
    second <= 59
  );
}

type NumberFormatStyle = 'plain' | 'western_grouping' | 'indian_grouping';

function classifyDecimal(value: string): NumberFormatStyle | null {
  if (PLAIN_DECIMAL_REGEX.test(value)) {
    return 'plain';
  }
  if (INDIAN_GROUPING_STRICT_REGEX.test(value)) {
    return 'indian_grouping';
  }
  if (WESTERN_GROUPING_REGEX.test(value)) {
    return 'western_grouping';
  }
  return null;
}

const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'DD-MM-YYYY', 'MM/DD/YYYY'] as const;
const DATETIME_FORMATS = [
  'ISO-8601',
  'DD-MM-YYYY HH:mm',
  'DD/MM/YYYY HH:mm',
] as const;

function matchingDateFormats(value: string): string[] {
  const matches: string[] = [];

  const ymd = YYYY_MM_DD_REGEX.exec(value);
  if (ymd) {
    const y = Number.parseInt(ymd[1]!, 10);
    const m = Number.parseInt(ymd[2]!, 10);
    const d = Number.parseInt(ymd[3]!, 10);
    if (isValidCalendarDate(y, m, d)) {
      matches.push('YYYY-MM-DD');
    }
  }

  const slash = SLASH_DATE_REGEX.exec(value);
  if (slash) {
    const p1 = Number.parseInt(slash[1]!, 10);
    const p2 = Number.parseInt(slash[2]!, 10);
    const y = Number.parseInt(slash[3]!, 10);
    if (isValidCalendarDate(y, p2, p1)) {
      matches.push('DD/MM/YYYY');
    }
    if (isValidCalendarDate(y, p1, p2)) {
      matches.push('MM/DD/YYYY');
    }
  }

  const dmyDash = DASH_DMY_REGEX.exec(value);
  if (dmyDash) {
    const d = Number.parseInt(dmyDash[1]!, 10);
    const m = Number.parseInt(dmyDash[2]!, 10);
    const y = Number.parseInt(dmyDash[3]!, 10);
    if (isValidCalendarDate(y, m, d)) {
      matches.push('DD-MM-YYYY');
    }
  }

  return matches;
}

function matchingDatetimeFormats(value: string): string[] {
  const matches: string[] = [];

  const iso = ISO_DATETIME_REGEX.exec(value);
  if (iso) {
    const y = Number.parseInt(iso[1]!, 10);
    const m = Number.parseInt(iso[2]!, 10);
    const d = Number.parseInt(iso[3]!, 10);
    const hh = Number.parseInt(iso[4]!, 10);
    const mm = Number.parseInt(iso[5]!, 10);
    const ss = iso[6] ? Number.parseInt(iso[6], 10) : 0;
    if (isValidCalendarDate(y, m, d) && isValidTime(hh, mm, ss)) {
      matches.push('ISO-8601');
    }
  }

  const dmyDash = DMY_DASH_DATETIME_REGEX.exec(value);
  if (dmyDash) {
    const d = Number.parseInt(dmyDash[1]!, 10);
    const m = Number.parseInt(dmyDash[2]!, 10);
    const y = Number.parseInt(dmyDash[3]!, 10);
    const hh = Number.parseInt(dmyDash[4]!, 10);
    const mm = Number.parseInt(dmyDash[5]!, 10);
    const ss = dmyDash[6] ? Number.parseInt(dmyDash[6], 10) : 0;
    if (isValidCalendarDate(y, m, d) && isValidTime(hh, mm, ss)) {
      matches.push('DD-MM-YYYY HH:mm');
    }
  }

  const dmySlash = DMY_SLASH_DATETIME_REGEX.exec(value);
  if (dmySlash) {
    const d = Number.parseInt(dmySlash[1]!, 10);
    const m = Number.parseInt(dmySlash[2]!, 10);
    const y = Number.parseInt(dmySlash[3]!, 10);
    const hh = Number.parseInt(dmySlash[4]!, 10);
    const mm = Number.parseInt(dmySlash[5]!, 10);
    const ss = dmySlash[6] ? Number.parseInt(dmySlash[6], 10) : 0;
    if (isValidCalendarDate(y, m, d) && isValidTime(hh, mm, ss)) {
      matches.push('DD/MM/YYYY HH:mm');
    }
  }

  return matches;
}

function isFormulaLike(trimmed: string): boolean {
  if (trimmed.length === 0) {
    return false;
  }
  const first = trimmed[0]!;
  if (first !== '=' && first !== '+' && first !== '-' && first !== '@') {
    return false;
  }
  if (INTEGER_REGEX.test(trimmed) || classifyDecimal(trimmed) !== null) {
    return false;
  }
  return true;
}

export function detectColumnTypes(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): ImportPreviewColumn[] {
  return headers.map((name, index) => {
    let nonEmptyCount = 0;
    let emptyCount = 0;
    let formulaLikeCount = 0;

    let integerCount = 0;
    let decimalCount = 0;
    const numberFormatsSeen = new Set<NumberFormatStyle>();

    const dateFormatCounts = new Map<string, number>();
    for (const fmt of DATE_FORMATS) {
      dateFormatCounts.set(fmt, 0);
    }
    let anyDateCount = 0;

    const datetimeFormatCounts = new Map<string, number>();
    for (const fmt of DATETIME_FORMATS) {
      datetimeFormatCounts.set(fmt, 0);
    }
    let anyDatetimeCount = 0;

    for (const row of rows) {
      const raw = row[index] ?? '';
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        emptyCount += 1;
        continue;
      }

      nonEmptyCount += 1;

      if (isFormulaLike(trimmed)) {
        formulaLikeCount += 1;
      }

      if (INTEGER_REGEX.test(trimmed)) {
        integerCount += 1;
      }
      const decStyle = classifyDecimal(trimmed);
      if (decStyle !== null) {
        decimalCount += 1;
        numberFormatsSeen.add(decStyle);
      }

      const dMatches = matchingDateFormats(trimmed);
      if (dMatches.length > 0) {
        anyDateCount += 1;
        for (const fmt of dMatches) {
          dateFormatCounts.set(fmt, (dateFormatCounts.get(fmt) ?? 0) + 1);
        }
      }

      const dtMatches = matchingDatetimeFormats(trimmed);
      if (dtMatches.length > 0) {
        anyDatetimeCount += 1;
        for (const fmt of dtMatches) {
          datetimeFormatCounts.set(fmt, (datetimeFormatCounts.get(fmt) ?? 0) + 1);
        }
      }
    }

    let detectedType: PreviewDetectedType = 'text';
    let numberFormat: ImportPreviewColumn['numberFormat'];
    let dateFormatCandidates: string[] | undefined;

    if (nonEmptyCount === 0) {
      detectedType = 'empty';
    } else if (integerCount === nonEmptyCount) {
      detectedType = 'integer';
    } else if (decimalCount === nonEmptyCount) {
      detectedType = 'decimal';
      numberFormat =
        numberFormatsSeen.size > 1
          ? 'mixed'
          : Array.from(numberFormatsSeen)[0];
    } else if (anyDateCount === nonEmptyCount) {
      const fullFormats = DATE_FORMATS.filter(
        (fmt) => dateFormatCounts.get(fmt) === nonEmptyCount,
      );
      if (fullFormats.length > 0) {
        detectedType = 'date';
        dateFormatCandidates = [...fullFormats];
      }
    } else if (anyDatetimeCount === nonEmptyCount) {
      const fullFormats = DATETIME_FORMATS.filter(
        (fmt) => datetimeFormatCounts.get(fmt) === nonEmptyCount,
      );
      if (fullFormats.length > 0) {
        detectedType = 'datetime';
        dateFormatCandidates = [...fullFormats];
      }
    }

    if (
      nonEmptyCount > 0 &&
      detectedType === 'text' &&
      (integerCount * 10 >= nonEmptyCount * 8 ||
        decimalCount * 10 >= nonEmptyCount * 8 ||
        anyDateCount * 10 >= nonEmptyCount * 8 ||
        anyDatetimeCount * 10 >= nonEmptyCount * 8)
    ) {
      detectedType = 'mixed';
      if (decimalCount * 10 >= nonEmptyCount * 8 && numberFormatsSeen.size > 0) {
        numberFormat =
          numberFormatsSeen.size > 1
            ? 'mixed'
            : Array.from(numberFormatsSeen)[0];
      }
    }

    const col: ImportPreviewColumn = {
      index,
      name,
      normalizedName: normalizeHeaderName(name),
      detectedType,
      nonEmptyCount,
      emptyCount,
      formulaLikeCount,
    };

    if (numberFormat !== undefined) {
      col.numberFormat = numberFormat;
    }
    if (dateFormatCandidates !== undefined) {
      col.dateFormatCandidates = dateFormatCandidates;
    }

    return col;
  });
}


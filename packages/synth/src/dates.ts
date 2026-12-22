const MS_PER_DAY = 86_400_000;

export interface UtcDay {
  /** Days since Unix epoch (1970-01-01). */
  epochDay: number;
  year: number;
  month: number;
  day: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad4(n: number): string {
  return String(n).padStart(4, '0');
}

export function parseIsoDate(isoDate: string): UtcDay {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${isoDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  ) {
    throw new Error(`Calendar date does not exist: ${isoDate}`);
  }
  return {
    epochDay: Math.floor(ms / MS_PER_DAY),
    year,
    month,
    day,
  };
}

export function addDays(base: UtcDay, deltaDays: number): UtcDay {
  const epochDay = base.epochDay + deltaDays;
  const d = new Date(epochDay * MS_PER_DAY);
  return {
    epochDay,
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

export function formatGatewayACreatedAt(day: UtcDay, minuteOfDay: number): string {
  const hh = Math.floor(minuteOfDay / 60);
  const mm = minuteOfDay % 60;
  return `${pad4(day.year)}-${pad2(day.month)}-${pad2(day.day)}T${pad2(hh)}:${pad2(mm)}:00+05:30`;
}

export function formatGatewayBCreated(day: UtcDay, minuteOfDay: number): string {
  const hh = Math.floor(minuteOfDay / 60);
  const mm = minuteOfDay % 60;
  return `${pad2(day.day)}-${pad2(day.month)}-${pad4(day.year)} ${pad2(hh)}:${pad2(mm)}`;
}

export function formatBankValueDate(day: UtcDay): string {
  return `${pad2(day.day)}/${pad2(day.month)}/${pad4(day.year)}`;
}

export function parseGatewayCreatedToEpochDay(value: string, format: 'a' | 'b'): number | null {
  if (format === 'a') {
    const match = /^(\d{4})-(\d{2})-(\d{2})T/.exec(value);
    if (!match) return null;
    try {
      return parseIsoDate(`${match[1]}-${match[2]}-${match[3]}`).epochDay;
    } catch {
      return null;
    }
  }
  const match = /^(\d{2})-(\d{2})-(\d{4})\s+\d{2}:\d{2}$/.exec(value);
  if (!match) return null;
  try {
    return parseIsoDate(`${match[3]}-${match[2]}-${match[1]}`).epochDay;
  } catch {
    return null;
  }
}

export function parseBankValueDateToEpochDay(value: string): number | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return null;
  try {
    return parseIsoDate(`${match[3]}-${match[2]}-${match[1]}`).epochDay;
  } catch {
    return null;
  }
}


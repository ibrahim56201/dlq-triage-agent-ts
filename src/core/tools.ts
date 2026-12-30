import type { Evidence } from './models';

export const REQUIRED_FIELDS = ['programmeId', 'channel', 'title', 'startTime', 'endTime'] as const;
export const MAX_MESSAGE_BYTES = 256 * 1024; // SQS hard limit

export function validateAgainstSchema(body: string): NonNullable<Evidence['schema']> {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch (err) {
    return { valid: false, errors: [`invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`] };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { valid: false, errors: ['body must be a JSON object'] };
  }
  const record = data as Record<string, unknown>;
  const errors = REQUIRED_FIELDS.filter((f) => !record[f]).map((f) => `missing field: ${f}`);
  return { valid: errors.length === 0, errors };
}

export function checkDuplicate(programmeId: string, startTime: string, ingestedKeys: readonly string[]) {
  return { duplicate: ingestedKeys.includes(`${programmeId}|${startTime}`) };
}

const HOUR = 3_600_000;

/** UTC instant of the last Sunday of `month` (0-based) at 01:00 UTC, when UK clock changes happen. */
function lastSundayAt0100Utc(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0));
  return Date.UTC(year, month, lastDay.getUTCDate() - lastDay.getUTCDay(), 1);
}

/**
 * Convert a naive Europe/London local ISO time to UTC, flagging clock-change problems.
 * 'nonexistent' (spring-forward gap) is read with the pre-change GMT offset; 'ambiguous'
 * (autumn overlap) picks the first occurrence (BST).
 */
export function convertLondonToUtc(localTime: string): NonNullable<Evidence['timezone']> {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(localTime);
  if (!m) throw new Error(`expected YYYY-MM-DDTHH:MM:SS, got "${localTime}"`);
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  const local = Date.UTC(y, mo - 1, d, h, mi, s); // wall-clock reading, treated as if it were UTC
  // Both transitions expressed as wall-clock readings of the GMT-side clock.
  const springForward = lastSundayAt0100Utc(y, 2);
  const fallBack = lastSundayAt0100Utc(y, 9);

  let status: 'ok' | 'nonexistent' | 'ambiguous' = 'ok';
  let offset = 0; // GMT
  if (local >= springForward && local < springForward + HOUR) {
    status = 'nonexistent';
  } else if (local >= springForward + HOUR && local < fallBack + HOUR) {
    offset = HOUR; // BST
    if (local >= fallBack) status = 'ambiguous';
  }
  const utc = new Date(local - offset).toISOString().replace('.000Z', 'Z');
  return { status, utc };
}

export function inspectPayloadSize(sizeBytes: number): NonNullable<Evidence['size']> {
  return { sizeBytes, limitBytes: MAX_MESSAGE_BYTES, tooLarge: sizeBytes > MAX_MESSAGE_BYTES };
}

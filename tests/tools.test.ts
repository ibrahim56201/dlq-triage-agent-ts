import { describe, expect, it } from 'vitest';
import { fixture } from '../src/core/fixture';
import { checkDuplicate, convertLondonToUtc, inspectPayloadSize, validateAgainstSchema } from '../src/core/tools';

describe('checkDuplicate', () => {
  it('matches on programme id + start time only', () => {
    const keys = fixture.ingested_keys;
    expect(checkDuplicate('P-1009', '2026-06-03T21:00:00', keys).duplicate).toBe(true);
    expect(checkDuplicate('P-1010', '2026-06-03T22:00:00', keys).duplicate).toBe(false);
    expect(checkDuplicate('P-1009', '2026-06-03T22:00:00', keys).duplicate).toBe(false);
  });
});

describe('convertLondonToUtc', () => {
  it('handles summer (BST) and winter (GMT)', () => {
    expect(convertLondonToUtc('2026-06-01T20:00:00')).toEqual({ status: 'ok', utc: '2026-06-01T19:00:00Z' });
    expect(convertLondonToUtc('2026-01-15T20:00:00')).toEqual({ status: 'ok', utc: '2026-01-15T20:00:00Z' });
  });

  it('flags the spring-forward gap as nonexistent and reads it with the GMT offset', () => {
    expect(convertLondonToUtc('2026-03-29T01:30:00')).toEqual({ status: 'nonexistent', utc: '2026-03-29T01:30:00Z' });
    expect(convertLondonToUtc('2026-03-29T00:59:59')).toEqual({ status: 'ok', utc: '2026-03-29T00:59:59Z' });
    expect(convertLondonToUtc('2026-03-29T02:00:00')).toEqual({ status: 'ok', utc: '2026-03-29T01:00:00Z' });
  });

  it('flags the autumn overlap as ambiguous and picks the first (BST) occurrence', () => {
    expect(convertLondonToUtc('2026-10-25T01:30:00')).toEqual({ status: 'ambiguous', utc: '2026-10-25T00:30:00Z' });
    expect(convertLondonToUtc('2026-10-25T00:59:59')).toEqual({ status: 'ok', utc: '2026-10-24T23:59:59Z' });
    expect(convertLondonToUtc('2026-10-25T02:00:00')).toEqual({ status: 'ok', utc: '2026-10-25T02:00:00Z' });
  });

  it('rejects input that is not a naive ISO local time', () => {
    expect(() => convertLondonToUtc('tomorrow')).toThrow();
  });
});

describe('inspectPayloadSize', () => {
  it('compares against the 256 KB limit', () => {
    expect(inspectPayloadSize(412_000)).toEqual({ sizeBytes: 412_000, limitBytes: 262_144, tooLarge: true });
    expect(inspectPayloadSize(262_144).tooLarge).toBe(false);
  });
});

describe('validateAgainstSchema', () => {
  it('reports parse errors, missing fields and valid bodies', () => {
    const body = (id: string) => fixture.messages.find((m) => m.messageId === id)!.body;
    expect(validateAgainstSchema(body('msg-001')).valid).toBe(false);
    expect(validateAgainstSchema(body('msg-003')).errors).toEqual(['missing field: channel']);
    expect(validateAgainstSchema(body('msg-007'))).toEqual({ valid: true, errors: [] });
    expect(validateAgainstSchema('[1]').valid).toBe(false);
  });
});

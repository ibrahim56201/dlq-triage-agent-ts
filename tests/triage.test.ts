import { describe, expect, it } from 'vitest';
import { HeuristicClassifier } from '../src/core/classifiers';
import { fixture } from '../src/core/fixture';
import { apply, InputError, triage } from '../src/core/service';

const ids = fixture.messages.map((m) => m.messageId);
const byId = (id: string) => fixture.messages.find((m) => m.messageId === id)!;

describe('offline classifier', () => {
  it.each([
    ['msg-001', 'malformed_json', 'escalate'],
    ['msg-002', 'malformed_json', 'escalate'],
    ['msg-003', 'schema_violation', 'escalate'],
    ['msg-004', 'schema_violation', 'escalate'],
    ['msg-005', 'timezone_dst', 'fix_and_redrive'],
    ['msg-006', 'timezone_dst', 'fix_and_redrive'],
    ['msg-007', 'transient_downstream', 'redrive'],
    ['msg-008', 'transient_downstream', 'redrive'],
    ['msg-009', 'duplicate', 'discard'],
    ['msg-011', 'poison_payload', 'discard'],
    ['msg-012', 'unknown', 'escalate'],
  ])('%s -> %s / %s', async (id, category, suggestedAction) => {
    const c = await new HeuristicClassifier().classify(byId(id));
    expect([c.category, c.suggestedAction]).toEqual([category, suggestedAction]);
  });
});

describe('triage graph', () => {
  it('proposes an action for all 12 messages and flags only state changes for approval', async () => {
    const proposals = await triage('offline');
    expect(proposals.map((p) => p.messageId)).toEqual(ids);
    for (const p of proposals) expect(p.requiresApproval).toBe(p.suggestedAction !== 'escalate');
  });

  it('lets tool evidence overrule a claimed duplicate', async () => {
    const p = (await triage('offline')).find((x) => x.messageId === 'msg-010')!;
    expect(p.category).toBe('duplicate');
    expect(p.suggestedAction).toBe('escalate');
    expect(p.evidence.duplicate).toEqual({ duplicate: false });
  });

  it('proposes a UTC-normalised payload for clock-change messages', async () => {
    const p = (await triage('offline')).find((x) => x.messageId === 'msg-005')!;
    expect(JSON.parse(p.fixedBody!)).toMatchObject({ startTime: '2026-03-29T01:30:00Z', timezone: 'UTC' });
  });
});

describe('approval gate (apply)', () => {
  it('executes nothing when nothing is approved', async () => {
    const out = await apply('offline', [], ids);
    expect(out.summary).toMatchObject({ redriven: 0, discarded: 0, remainingInDlq: 12 });
    const risky = out.results.filter((r) => r.approved !== null);
    expect(risky.length).toBeGreaterThan(0);
    expect(risky.every((r) => r.approved === false && r.outcome.startsWith('not approved'))).toBe(true);
  });

  it('executes only the approved ones; escalations never need approval', async () => {
    const out = await apply('offline', ['msg-007', 'msg-009'], ids);
    expect(out.summary).toMatchObject({ redriven: 1, discarded: 1, remainingInDlq: 10 });
    expect(out.results.find((r) => r.messageId === 'msg-007')!.outcome).toBe('redriven to main queue');
    expect(out.results.find((r) => r.messageId === 'msg-005')!.outcome).toMatch(/^not approved/);
    expect(out.results.find((r) => r.messageId === 'msg-001')).toMatchObject({ approved: null, outcome: 'escalated to a human' });
  });

  it('executes everything when every risky action is approved', async () => {
    const risky = (await triage('offline')).filter((p) => p.requiresApproval).map((p) => p.messageId);
    const out = await apply('offline', risky, ids);
    expect(out.summary).toMatchObject({ redriven: 4, discarded: 2, escalated: 6, remainingInDlq: 6 });
    expect(out.results.find((r) => r.messageId === 'msg-005')!.outcome).toContain('corrected payload');
    expect(out.report).toContain('# DLQ Triage Report');
    expect(out.report).toContain('msg-012');
  });

  it('rejects forged, unseen and non-approvable ids', async () => {
    await expect(apply('offline', ['msg-999'], ids)).rejects.toThrow(InputError);
    await expect(apply('offline', [], [...ids, 'msg-999'])).rejects.toThrow(/Unknown message id/);
    await expect(apply('offline', ['msg-007'], ['msg-009'])).rejects.toThrow(/not among the proposal ids/);
    await expect(apply('offline', ['msg-001'], ids)).rejects.toThrow(/no action that can be approved/);
  });
});

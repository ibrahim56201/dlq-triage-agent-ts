import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@langchain/anthropic', () => ({
  ChatAnthropic: class {
    withStructuredOutput() {
      return {
        invoke: async () => ({ category: 'unknown', confidence: 0.2, rootCause: 'Mocked.', suggestedAction: 'escalate' }),
      };
    }
  },
}));

import { handleApply, handleCapabilities, handleTriage, MAX_BODY_BYTES } from '../src/core/api';
import { GLOBAL_RUNS_PER_DAY, IP_RUNS_PER_HOUR, resetLimits, SlidingWindowLimiter, takeClaudeRun } from '../src/core/limits';
import { fixture } from '../src/core/fixture';

const ids = fixture.messages.map((m) => m.messageId);
const post = (body: unknown, raw = false) =>
  new Request('http://localhost/api/x', { method: 'POST', body: raw ? (body as string) : JSON.stringify(body) });

beforeEach(() => {
  resetLimits();
  delete process.env.ANTHROPIC_API_KEY;
});
afterEach(() => vi.unstubAllEnvs());

describe('GET /api/capabilities', () => {
  it('reports availability and never leaks the key', async () => {
    expect(await handleCapabilities().json()).toEqual({ claudeAvailable: false });
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-super-secret');
    const res = handleCapabilities();
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ claudeAvailable: true });
    expect(text).not.toContain('sk-ant');
  });
});

describe('POST /api/triage', () => {
  it('defaults to offline mode and returns proposals', async () => {
    const res = await handleTriage(post({}), '1.1.1.1');
    const data = (await res.json()) as { mode: string; proposals: unknown[] };
    expect(res.status).toBe(200);
    expect(data.mode).toBe('offline');
    expect(data.proposals).toHaveLength(12);
  });

  it('accepts an empty body', async () => {
    expect((await handleTriage(post('', true), 'ip')).status).toBe(200);
  });

  it('returns 400 for claude mode without a server key', async () => {
    const res = await handleTriage(post({ mode: 'claude' }), 'ip');
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/no API key/);
  });

  it('validates input strictly', async () => {
    expect((await handleTriage(post({ mode: 'gpt' }), 'ip')).status).toBe(400);
    expect((await handleTriage(post({ mode: 'offline', prompt: 'free text' }), 'ip')).status).toBe(400);
    expect((await handleTriage(post('{not json', true), 'ip')).status).toBe(400);
    const get = await handleTriage(new Request('http://localhost/api/triage'), 'ip');
    expect(get.status).toBe(405);
  });

  it('rejects oversized bodies', async () => {
    const big = JSON.stringify({ mode: 'offline', pad: 'x'.repeat(MAX_BODY_BYTES) });
    expect((await handleTriage(post(big, true), 'ip')).status).toBe(413);
  });

  it('rate limits claude mode per IP with Retry-After', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    for (let i = 0; i < IP_RUNS_PER_HOUR; i++) {
      expect((await handleTriage(post({ mode: 'claude' }), '9.9.9.9')).status).toBe(200);
    }
    const limited = await handleTriage(post({ mode: 'claude' }), '9.9.9.9');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await handleTriage(post({ mode: 'claude' }), '8.8.8.8')).status).toBe(200);
  });

  it('does not rate limit offline mode', async () => {
    for (let i = 0; i < IP_RUNS_PER_HOUR + 3; i++) {
      expect((await handleTriage(post({}), 'ip')).status).toBe(200);
    }
  });
});

describe('limiters', () => {
  it('slides the window', () => {
    let now = 0;
    const limiter = new SlidingWindowLimiter(2, 1000, () => now);
    limiter.record('a');
    limiter.record('a');
    expect(limiter.retryAfter('a')).toBe(1);
    now = 1001;
    expect(limiter.retryAfter('a')).toBe(0);
  });

  it('enforces the global daily cap across IPs', () => {
    for (let i = 0; i < GLOBAL_RUNS_PER_DAY; i++) expect(takeClaudeRun(`ip-${i}`)).toBe(0);
    expect(takeClaudeRun('fresh-ip')).toBeGreaterThan(0);
  });
});

describe('POST /api/apply', () => {
  it('recomputes server-side and executes only approved risky actions', async () => {
    const res = await handleApply(post({ approvedIds: ['msg-007'], proposalIds: ids }), 'ip');
    const data = (await res.json()) as { summary: { redriven: number; discarded: number }; report: string };
    expect(res.status).toBe(200);
    expect(data.summary).toMatchObject({ redriven: 1, discarded: 0 });
    expect(data.report).toContain('# DLQ Triage Report');
  });

  it('ignores client-sent actions: unknown fields are rejected', async () => {
    const res = await handleApply(post({ approvedIds: ['msg-001'], proposalIds: ids, actions: { 'msg-001': 'discard' } }), 'ip');
    expect(res.status).toBe(400);
  });

  it('rejects unknown and forged ids', async () => {
    expect((await handleApply(post({ approvedIds: ['msg-999'], proposalIds: ids }), 'ip')).status).toBe(400);
    expect((await handleApply(post({ approvedIds: ['msg-001'], proposalIds: ids }), 'ip')).status).toBe(400);
    expect((await handleApply(post({ approvedIds: [], proposalIds: 'all' }), 'ip')).status).toBe(400);
  });

  it('returns 400 for claude mode without a key', async () => {
    expect((await handleApply(post({ mode: 'claude', approvedIds: [], proposalIds: ids }), 'ip')).status).toBe(400);
  });
});

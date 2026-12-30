import type { ApplyResult, Proposal } from './models';

export interface QueueCounts {
  dlq: number;
  redriven: number;
  discarded: number;
}

export function buildReport(proposals: Proposal[], results: ApplyResult[], counts: QueueCounts): string {
  const byCategory = new Map<string, number>();
  for (const r of results) byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + 1);
  const proposalById = new Map(proposals.map((p) => [p.messageId, p]));
  const approvedText = (a: boolean | null) => (a === null ? 'n/a' : a ? 'yes' : 'no');

  const lines = [
    '# DLQ Triage Report',
    '',
    `Triaged **${results.length}** messages. Remaining in DLQ: **${counts.dlq}**, ` +
      `redriven: **${counts.redriven}**, discarded: **${counts.discarded}**.`,
    '',
    '## By category',
    '',
    '| Category | Count |',
    '|---|---|',
    ...[...byCategory].sort().map(([c, n]) => `| ${c} | ${n} |`),
    '',
    '## Decisions',
    '',
    '| Message | Category | Confidence | Action | Approved | Outcome |',
    '|---|---|---|---|---|---|',
    ...results.map((r) => {
      const p = proposalById.get(r.messageId);
      return `| ${r.messageId} | ${r.category} | ${p ? p.confidence.toFixed(2) : 'n/a'} | ${r.action} | ${approvedText(r.approved)} | ${r.outcome} |`;
    }),
    '',
    '## Details',
    '',
  ];
  for (const r of results) {
    const p = proposalById.get(r.messageId);
    if (p) lines.push(`### ${p.messageId}`, `- Error: \`${p.error}\``, `- Root cause: ${p.rootCause}`, `- Evidence: ${p.note}`, '');
  }
  return lines.join('\n');
}

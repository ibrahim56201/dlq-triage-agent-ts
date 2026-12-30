import { ClaudeClassifier, HeuristicClassifier, type Classifier } from './classifiers';
import { fixture } from './fixture';
import { buildApplyGraph, buildTriageGraph } from './graph';
import type { ApplyResult, Mode, Proposal } from './models';
import { FakeQueue } from './queue';

/** Raised for caller mistakes (forged ids etc.); mapped to HTTP 400. */
export class InputError extends Error {}

export const claudeAvailable = () => Boolean(process.env.ANTHROPIC_API_KEY);

function classifierFor(mode: Mode): Classifier {
  const key = process.env.ANTHROPIC_API_KEY;
  if (mode === 'offline') return new HeuristicClassifier();
  if (!key) throw new InputError('Claude mode is not available: no API key is configured on the server.');
  return new ClaudeClassifier(key);
}

export async function triage(mode: Mode): Promise<Proposal[]> {
  const state = await buildTriageGraph(classifierFor(mode)).invoke({});
  return state.proposals;
}

export interface ApplyOutcome {
  results: ApplyResult[];
  summary: { redriven: number; discarded: number; escalated: number; remainingInDlq: number };
  report: string;
}

/**
 * Stateless apply: proposals are recomputed server-side, so client-sent actions are never trusted.
 * The client only says which ids it saw and which of them a human approved.
 */
export async function apply(mode: Mode, approvedIds: string[], proposalIds: string[]): Promise<ApplyOutcome> {
  const known = new Set(fixture.messages.map((m) => m.messageId));
  const unknown = [...proposalIds, ...approvedIds].filter((id) => !known.has(id));
  if (unknown.length > 0) throw new InputError(`Unknown message id: ${unknown[0]}`);
  const seen = new Set(proposalIds);
  const notSeen = approvedIds.find((id) => !seen.has(id));
  if (notSeen) throw new InputError(`Approved id ${notSeen} is not among the proposal ids.`);

  const proposals = (await triage(mode)).filter((p) => seen.has(p.messageId));
  const approvable = new Set(proposals.filter((p) => p.requiresApproval).map((p) => p.messageId));
  const notApprovable = approvedIds.find((id) => !approvable.has(id));
  if (notApprovable) throw new InputError(`Message ${notApprovable} has no action that can be approved.`);

  const queue = new FakeQueue(fixture.messages);
  const state = await buildApplyGraph(queue).invoke({ proposals, approvedIds });
  return {
    results: state.results,
    summary: {
      redriven: queue.main.length,
      discarded: queue.discarded.length,
      escalated: state.results.filter((r) => r.approved === null).length,
      remainingInDlq: queue.dlq.size,
    },
    report: state.reportMd,
  };
}

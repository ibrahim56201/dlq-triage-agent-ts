import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Classifier } from './classifiers';
import { fixture } from './fixture';
import {
  MIN_CONFIDENCE,
  RISKY_ACTIONS,
  type ApplyResult,
  type Classification,
  type Evidence,
  type FixtureMessage,
  type Proposal,
} from './models';
import type { FakeQueue } from './queue';
import { buildReport } from './report';
import { checkDuplicate, convertLondonToUtc, inspectPayloadSize, validateAgainstSchema } from './tools';

const TriageState = Annotation.Root({
  messages: Annotation<FixtureMessage[]>(),
  classifications: Annotation<Classification[]>(),
  evidence: Annotation<Evidence[]>(),
  proposals: Annotation<Proposal[]>(),
});

function parseBody(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Gather evidence with the tool that matches the suspected category. */
function gatherEvidence(msg: FixtureMessage, cls: Classification): Evidence {
  const payload = parseBody(msg.body);
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  switch (cls.category) {
    case 'malformed_json':
    case 'schema_violation':
      return { schema: validateAgainstSchema(msg.body) };
    case 'duplicate':
      return { duplicate: checkDuplicate(str(payload.programmeId), str(payload.startTime), fixture.ingested_keys) };
    case 'timezone_dst':
      try {
        return { timezone: convertLondonToUtc(str(payload.startTime)) };
      } catch {
        return {};
      }
    case 'poison_payload':
      return { size: inspectPayloadSize(msg.sizeBytes ?? msg.body.length) };
    default:
      return {};
  }
}

/** Tool evidence confirms or overrules the model's suggestion; doubt means escalate. */
function decide(msg: FixtureMessage, cls: Classification, evidence: Evidence): Proposal {
  let action = cls.suggestedAction;
  let note = 'Tool evidence agrees with the classification.';
  let fixedBody: string | undefined;

  if (evidence.duplicate && !evidence.duplicate.duplicate) {
    action = 'escalate';
    note = 'No matching ingested record found, so it is not a confirmed duplicate.';
  } else if (evidence.size && !evidence.size.tooLarge) {
    action = 'escalate';
    note = 'Payload is within the size limit, so size is not the cause.';
  } else if (evidence.schema?.valid) {
    action = 'escalate';
    note = 'Payload passes schema validation, so the schema is not the cause.';
  } else if (evidence.timezone) {
    const tz = evidence.timezone;
    note = `Local time is ${tz.status}; normalised start to ${tz.utc} (UTC).`;
    if (tz.status === 'ok') action = 'redrive';
    else fixedBody = JSON.stringify({ ...parseBody(msg.body), startTime: tz.utc, timezone: 'UTC' });
  }
  if (cls.confidence < MIN_CONFIDENCE && action !== 'escalate') {
    action = 'escalate';
    fixedBody = undefined;
    note = `Confidence is below ${MIN_CONFIDENCE}, so a human should look first.`;
  }
  return {
    messageId: msg.messageId,
    error: msg.errorMessage,
    category: cls.category,
    confidence: cls.confidence,
    rootCause: cls.rootCause,
    suggestedAction: action,
    note,
    evidence,
    requiresApproval: RISKY_ACTIONS.has(action),
    ...(fixedBody ? { fixedBody } : {}),
  };
}

/** Step 1: load -> classify -> tools -> decide. Pure proposals; nothing is executed. */
export function buildTriageGraph(classifier: Classifier) {
  return new StateGraph(TriageState)
    .addNode('load', () => ({ messages: [...fixture.messages] }))
    .addNode('classify', async (s) => ({ classifications: await Promise.all(s.messages.map((m) => classifier.classify(m))) }))
    .addNode('tools', (s) => ({ evidence: s.messages.map((m, i) => gatherEvidence(m, s.classifications[i]!)) }))
    .addNode('decide', (s) => ({
      proposals: s.messages.map((m, i) => decide(m, s.classifications[i]!, s.evidence[i]!)),
    }))
    .addEdge(START, 'load')
    .addEdge('load', 'classify')
    .addEdge('classify', 'tools')
    .addEdge('tools', 'decide')
    .addEdge('decide', END)
    .compile();
}

const ApplyState = Annotation.Root({
  proposals: Annotation<Proposal[]>(),
  approvedIds: Annotation<string[]>(),
  results: Annotation<ApplyResult[]>(),
  reportMd: Annotation<string>(),
});

/** Step 2: act -> report. Only approved risky actions touch the queue; escalations need no approval. */
export function buildApplyGraph(queue: FakeQueue) {
  return new StateGraph(ApplyState)
    .addNode('act', (s) => {
      const approved = new Set(s.approvedIds);
      const results = s.proposals.map((p): ApplyResult => {
        const base = { messageId: p.messageId, category: p.category, action: p.suggestedAction };
        if (!p.requiresApproval) return { ...base, approved: null, outcome: 'escalated to a human' };
        if (!approved.has(p.messageId)) return { ...base, approved: false, outcome: 'not approved; left in DLQ' };
        if (p.suggestedAction === 'discard') {
          queue.discard(p.messageId);
          return { ...base, approved: true, outcome: 'discarded' };
        }
        queue.redrive(p.messageId, p.fixedBody);
        return { ...base, approved: true, outcome: `redriven to main queue${p.fixedBody ? ' with corrected payload' : ''}` };
      });
      return { results };
    })
    .addNode('report', (s) => ({
      reportMd: buildReport(s.proposals, s.results, {
        dlq: queue.dlq.size,
        redriven: queue.main.length,
        discarded: queue.discarded.length,
      }),
    }))
    .addEdge(START, 'act')
    .addEdge('act', 'report')
    .addEdge('report', END)
    .compile();
}

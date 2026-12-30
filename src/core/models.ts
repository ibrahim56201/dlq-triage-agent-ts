import { z } from 'zod';

export const CATEGORIES = [
  'malformed_json',
  'schema_violation',
  'timezone_dst',
  'transient_downstream',
  'duplicate',
  'poison_payload',
  'unknown',
] as const;
export const ACTIONS = ['redrive', 'fix_and_redrive', 'discard', 'escalate'] as const;

export type Category = (typeof CATEGORIES)[number];
export type Action = (typeof ACTIONS)[number];

/** Actions that change queue state and therefore need a human's sign-off. */
export const RISKY_ACTIONS: ReadonlySet<Action> = new Set(['redrive', 'fix_and_redrive', 'discard']);
/** Below this confidence the agent escalates instead of proposing a state change. */
export const MIN_CONFIDENCE = 0.6;

/** Shape sent to the model: no numeric bounds, which structured-output schemas may not accept. */
export const ModelOutputSchema = z.object({
  category: z.enum(CATEGORIES),
  confidence: z.number().describe('Confidence between 0 and 1'),
  rootCause: z.string().describe('One-sentence plain-language root cause'),
  suggestedAction: z.enum(ACTIONS),
});

/** The strict verdict every classifier must return; model output is re-validated against it. */
export const ClassificationSchema = ModelOutputSchema.extend({
  confidence: z.number().min(0).max(1),
  rootCause: z.string().min(1).max(500),
});
export type Classification = z.infer<typeof ClassificationSchema>;

export const FixtureMessageSchema = z.object({
  messageId: z.string(),
  receiveCount: z.number(),
  errorMessage: z.string(),
  body: z.string(),
  sizeBytes: z.number().optional(),
});
export type FixtureMessage = z.infer<typeof FixtureMessageSchema>;

export const FixtureSchema = z.object({
  queue: z.string(),
  ingested_keys: z.array(z.string()),
  messages: z.array(FixtureMessageSchema),
});

export interface Evidence {
  schema?: { valid: boolean; errors: string[] };
  duplicate?: { duplicate: boolean };
  timezone?: { status: 'ok' | 'nonexistent' | 'ambiguous'; utc: string };
  size?: { sizeBytes: number; limitBytes: number; tooLarge: boolean };
}

export interface Proposal {
  messageId: string;
  error: string;
  category: Category;
  confidence: number;
  rootCause: string;
  suggestedAction: Action;
  note: string;
  evidence: Evidence;
  requiresApproval: boolean;
  fixedBody?: string;
}

export type Mode = 'offline' | 'claude';

export interface ApplyResult {
  messageId: string;
  category: Category;
  action: Action;
  approved: boolean | null;
  outcome: string;
}

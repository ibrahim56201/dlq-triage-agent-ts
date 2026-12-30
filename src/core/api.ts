import { z } from 'zod';
import { takeClaudeRun } from './limits';
import type { Mode } from './models';
import { apply, claudeAvailable, InputError, triage } from './service';

export const MAX_BODY_BYTES = 8 * 1024;

const ModeSchema = z.enum(['offline', 'claude']).default('offline');
const TriageRequest = z.object({ mode: ModeSchema }).strict();
const ids = z.array(z.string().min(1).max(32)).max(50);
const ApplyRequest = z.object({ mode: ModeSchema, approvedIds: ids, proposalIds: ids }).strict();

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const fail = (status: number, error: string, headers?: Record<string, string>) => json({ error }, status, headers);

async function parseRequest<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T> | Response> {
  if (req.method !== 'POST') return fail(405, 'Use POST.', { Allow: 'POST' });
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return fail(413, 'Request body too large.');
  const text = await req.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return fail(413, 'Request body too large.');
  let raw: unknown;
  try {
    raw = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    return fail(400, 'Body must be valid JSON.');
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : fail(400, `Invalid request: ${parsed.error.issues[0]?.message ?? 'bad input'}`);
}

/** Claude mode needs a server-side key and is rate limited; offline mode is free. */
function gateClaude(mode: Mode, ip: string): Response | null {
  if (mode !== 'claude') return null;
  if (!claudeAvailable()) return fail(400, 'Claude mode is not available: no API key is configured on the server.');
  const wait = takeClaudeRun(ip);
  return wait > 0 ? fail(429, 'Claude mode is rate limited. Try again later or use the offline demo.', { 'Retry-After': String(wait) }) : null;
}

async function guarded(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof InputError) return fail(400, err.message);
    // Log only the error type: never echo provider messages, which could contain request details.
    console.error('request failed:', err instanceof Error ? err.name : 'unknown error');
    return fail(502, 'The triage run failed. Try again or use the offline demo.');
  }
}

export function handleCapabilities(): Response {
  return json({ claudeAvailable: claudeAvailable() });
}

export async function handleTriage(req: Request, ip: string): Promise<Response> {
  const body = await parseRequest(req, TriageRequest);
  if (body instanceof Response) return body;
  const blocked = gateClaude(body.mode, ip);
  if (blocked) return blocked;
  return guarded(async () => json({ mode: body.mode, proposals: await triage(body.mode) }));
}

export async function handleApply(req: Request, ip: string): Promise<Response> {
  const body = await parseRequest(req, ApplyRequest);
  if (body instanceof Response) return body;
  const blocked = gateClaude(body.mode, ip);
  if (blocked) return blocked;
  return guarded(async () => json(await apply(body.mode, body.approvedIds, body.proposalIds)));
}

export function clientIp(req: Request, contextIp?: string): string {
  return contextIp ?? req.headers.get('x-nf-client-connection-ip') ?? 'unknown';
}

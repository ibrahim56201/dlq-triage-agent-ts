# DLQ Triage Agent (TypeScript, web demo)

When a system fails to process a message, the message lands in a "dead-letter queue" (DLQ) to wait for a person. This demo shows an AI agent doing the first pass of that job for a fictional broadcaster, Acme TV: it reads 12 failed TV-schedule messages, works out why each failed, checks its own guess with small tools, and proposes what to do. Nothing that changes the queue happens until a human approves it.

It is a TypeScript port of my Python [DLQ Triage Agent](https://github.com/ibrahim56201/dlq-triage-agent), rebuilt to run as a public web demo (static page plus Netlify Functions). All data is synthetic.

## Try it

Live demo: **https://dlq-triage-agent.netlify.app/**

The page has two modes. **Offline demo** (default) uses a rule-based classifier, labelled on screen as "Simulated classifier: rule-based, not an LLM". **Claude (live)** uses a real model and is only enabled when the server has an API key.

## How it works

```mermaid
flowchart LR
  subgraph Triage graph - LangGraph.js
    A[load] --> B[classify] --> C[tools] --> D[decide]
  end
  subgraph Apply graph - LangGraph.js
    E[act] --> F[report]
  end
  D -->|proposals| H{{Human approves risky actions}}
  H -->|approved ids| E
```

```mermaid
sequenceDiagram
  participant B as Browser
  participant T as POST /api/triage
  participant A as POST /api/apply
  B->>T: mode
  T->>T: load, classify, tools, decide
  T-->>B: 12 proposals (nothing executed)
  B->>B: human approves or rejects risky actions
  B->>A: mode, approved ids, proposal ids
  A->>A: recompute proposals server-side, validate ids
  A->>A: act on a fresh in-memory queue, then report
  A-->>B: results + markdown report
```

- **classify**: either the offline rules or Claude (`claude-sonnet-5-6` through `@langchain/anthropic`, `.withStructuredOutput(zodSchema)`).
- **tools**: `validate_against_schema`, `check_duplicate`, `convert_london_to_utc` (handles the spring-forward gap and the autumn overlap with a small tested implementation, no time-zone library), `inspect_payload_size`.
- **decide**: tool evidence confirms or overrules the classifier (for example a "duplicate" with no matching record becomes an escalation), and low confidence (below 0.6) escalates.
- **act**: `redrive`, `fix_and_redrive` and `discard` run only for approved ids. `escalate` never needs approval because it changes nothing.

## Run locally

Requires Node 22 or newer.

```bash
npm install
npm run dev        # http://localhost:5173, frontend and API together, offline mode, no account needed
```

`npm run dev` mounts the exact same function modules from `netlify/functions/` through a small Vite plugin, so the Netlify CLI is optional.

With a key (enables the Claude toggle):

```bash
cp .env.example .env      # then set ANTHROPIC_API_KEY
# Vite does not load .env into the server process, so export it for the dev server:
ANTHROPIC_API_KEY=... npm run dev
```

Other scripts: `npm test`, `npm run typecheck`, `npm run build`.

## Design decisions

- **Human in the loop.** The model only returns a verdict. Actions are chosen and validated in code, and every state-changing action needs an explicit approval. The default is "nothing approved".
- **Structured output plus zod.** The model must return `{category, confidence, rootCause, suggestedAction}` against a zod schema (categories and actions are enums), and the result is re-validated with a strict schema (confidence in 0..1) before use. Anything else is an error, not a guess.
- **Two-step, stateless API.** Netlify Functions keep no memory between requests, so an in-memory LangGraph `interrupt` that waits for a human cannot survive. Instead `POST /api/triage` runs load, classify, tools, decide and returns proposals, and `POST /api/apply` runs act, report as a separate graph. `/api/apply` never trusts the client: it receives only the approved ids and the proposal ids, recomputes the proposals on the server with the same mode, rejects unknown, unseen or non-approvable ids, and executes against a fresh in-memory queue. With persistent storage (a database or Redis checkpointer) you would use LangGraph's `interrupt` and checkpointer pattern in a single graph, as the Python version does.
- **Offline by default.** The demo works with no key, no cost and no network. Claude mode is an opt-in extra and is disabled in the UI when `GET /api/capabilities` reports `claudeAvailable: false` (true only when `ANTHROPIC_API_KEY` is set on the server; the key itself is never returned or logged).
- **Abuse protection for Claude mode.** Strict zod validation with unknown fields rejected, an 8 KB body limit, only the bundled fixture messages are ever sent to the model (no user-supplied text reaches it), `maxTokens` of 1024, a per-IP limit (5 runs/hour) and a per-instance daily cap (100 runs/day). Both `/api/triage` and `/api/apply` count as runs in Claude mode, because apply recomputes proposals. Limited requests get `429` with `Retry-After`.
- **Prompt-injection hygiene.** Each message is wrapped in `<dlq_message>` tags with angle brackets escaped, the system prompt says its contents are untrusted data, and the model can only pick from the enums. It cannot trigger anything: actions are derived in code and gated by a human.

## Limitations (please read)

- Demo on synthetic data; not a production system. The queue is an in-memory fake.
- **The in-memory rate limits are best-effort.** Serverless instances are many, short-lived and do not share memory, so a determined caller can get past them. The real protection is a **low spend limit on the API key**. Do not enable Claude mode without one.
- The live Claude path has **not** been exercised against the real Anthropic API; the tests mock `ChatAnthropic`. I used `method: 'jsonSchema'`, `outputConfig: { effort: 'low' }` and no `temperature` because `claude-sonnet-5-6` always thinks and rejects non-default sampling values, but treat that path as unverified until you run it once with your own key.
- Claude runs are not guaranteed identical between `/api/triage` and `/api/apply`. If the recomputed action for an approved id differs from what the reviewer saw, it still executes the recomputed action. A production version would pin the approved action (or use persisted proposals).
- Not tested in a real browser here; the HTTP API and the build were exercised, the UI interactions were not.

## What I'd do next

- Persist proposals and use LangGraph's checkpointer with `interrupt`, replacing the recompute step.
- Bind each approval to the exact action shown, and sign proposals.
- Shared rate limiting (Redis or Netlify Blobs) instead of per-instance memory.
- Real SQS behind the queue interface, plus a replay of redriven messages.
- An eval set for the Claude classifier, compared against the rule-based baseline.
- Browser tests (Playwright) for the approval flow and an accessibility audit.

## Deploy to Netlify

1. Push this repo to GitHub and connect it in Netlify ("Add new site", "Import an existing project").
2. Build settings come from `netlify.toml` (`npm run build`, publish `dist`, functions `netlify/functions`, Node 22). Nothing to configure.
3. Optional: to enable the Claude toggle, add `ANTHROPIC_API_KEY` as a secret environment variable, and **first set a low spend limit on that key** in the Anthropic Console.
4. Security headers (CSP, `X-Frame-Options: DENY`, `X-Content-Type-Options`, `Referrer-Policy`) are set in `netlify.toml`.

## Layout

```
src/core/            framework-agnostic agent (models, tools, classifiers, graphs, limits, API logic)
netlify/functions/   thin Netlify Functions v2 wrappers (capabilities, triage, apply)
web/                 Vite + vanilla TypeScript single page
tests/               vitest, fully offline (the Claude client is mocked)
```

MIT licensed.

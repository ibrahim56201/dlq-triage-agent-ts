import type { ApplyOutcome } from '../src/core/service';
import type { Mode, Proposal } from '../src/core/models';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...kids: (Node | string)[]) {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...kids);
  return node;
}

let mode: Mode = 'offline';
let proposals: Proposal[] = [];
let report = '';
const approved = new Map<string, boolean>();

const selectedMode = () => (document.querySelector<HTMLInputElement>('input[name=mode]:checked')?.value ?? 'offline') as Mode;

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    const wait = res.headers.get('Retry-After');
    throw new Error(`${data.error ?? 'Request failed.'}${wait ? ` (retry in ${wait}s)` : ''}`);
  }
  return data;
}

function renderBadge() {
  const badge = $('badge');
  badge.className = mode === 'offline' ? 'badge' : 'badge live';
  badge.textContent = mode === 'offline' ? 'Simulated classifier: rule-based, not an LLM' : 'Live classifier: Claude (claude-sonnet-5-6)';
}

function evidenceText(p: Proposal): string {
  const lines = [p.note, JSON.stringify(p.evidence, null, 2)];
  if (p.fixedBody) lines.push(`Corrected payload: ${p.fixedBody}`);
  return lines.join('\n');
}

function renderCard(p: Proposal): HTMLElement {
  const row = (label: string, value: Node | string) => [el('dt', {}, label), el('dd', {}, value)];
  const controls = p.requiresApproval ? approvalControls(p) : el('p', { class: 'safe' }, 'No approval needed: this goes to a human, the queue is unchanged.');
  return el(
    'article', { class: 'card' },
    el('header', {}, el('h3', {}, p.messageId), el('span', { class: 'tag' }, p.category)),
    el('dl', {},
      ...row('What failed', el('span', { class: 'mono' }, p.error)),
      ...row('Confidence', `${Math.round(p.confidence * 100)}%`),
      ...row('Root cause', p.rootCause),
      ...row('Suggested action', el('strong', { class: p.requiresApproval ? 'risky' : 'safe' }, p.suggestedAction)),
      ...row('Evidence', el('pre', {}, evidenceText(p))),
    ),
    controls,
  );
}

function approvalControls(p: Proposal): HTMLElement {
  const approve = el('button', { type: 'button', class: 'approve', textContent: 'Approve' });
  const reject = el('button', { type: 'button', class: 'reject', textContent: 'Reject' });
  const state = el('span', { class: 'muted' });
  const sync = () => {
    const v = approved.get(p.messageId);
    approve.setAttribute('aria-pressed', String(v === true));
    reject.setAttribute('aria-pressed', String(v === false));
    state.textContent = v === true ? 'Will execute' : v === false ? 'Rejected' : 'Pending: will not execute';
    $<HTMLButtonElement>('apply').textContent = `Apply approved actions (${[...approved.values()].filter(Boolean).length})`;
  };
  approve.onclick = () => { approved.set(p.messageId, true); sync(); };
  reject.onclick = () => { approved.set(p.messageId, false); sync(); };
  sync();
  return el('div', { class: 'row', role: 'group', ariaLabel: `Decision for ${p.messageId}` }, approve, reject, state);
}

function renderResults(out: ApplyOutcome) {
  const s = out.summary;
  const table = el('table', {},
    el('thead', {}, el('tr', {}, ...['Message', 'Action', 'Approved', 'Outcome'].map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, ...out.results.map((r) => el('tr', {},
      el('td', { class: 'mono' }, r.messageId), el('td', {}, r.action),
      el('td', {}, r.approved === null ? 'n/a' : r.approved ? 'yes' : 'no'), el('td', {}, r.outcome)))),
  );
  $('results').replaceChildren(
    el('p', {}, `Executed: ${s.redriven} redriven, ${s.discarded} discarded. Escalated to a human: ${s.escalated}. Still in the queue: ${s.remainingInDlq}.`),
    table,
  );
  report = out.report;
  $('report').textContent = report;
  $('results-section').hidden = false;
}

async function run() {
  mode = selectedMode();
  renderBadge();
  const btn = $<HTMLButtonElement>('run');
  btn.disabled = true;
  $('status').textContent = mode === 'claude' ? 'Asking Claude to triage 12 messages...' : 'Triaging 12 messages...';
  $('results-section').hidden = true;
  try {
    ({ proposals } = await post<{ proposals: Proposal[] }>('/api/triage', { mode }));
    approved.clear();
    $('cards').replaceChildren(...proposals.map(renderCard));
    $<HTMLButtonElement>('apply').textContent = 'Apply approved actions (0)';
    $('proposals-section').hidden = false;
    $('status').textContent = `Done: ${proposals.length} proposals. ${proposals.filter((p) => p.requiresApproval).length} need your decision.`;
  } catch (err) {
    $('status').textContent = err instanceof Error ? err.message : 'Something went wrong.';
  } finally {
    btn.disabled = false;
  }
}

async function applyApproved() {
  const btn = $<HTMLButtonElement>('apply');
  btn.disabled = true;
  try {
    const approvedIds = [...approved].filter(([, v]) => v).map(([id]) => id);
    renderResults(await post<ApplyOutcome>('/api/apply', { mode, approvedIds, proposalIds: proposals.map((p) => p.messageId) }));
    $('status').textContent = 'Applied. Results are below.';
    $('results-section').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  } catch (err) {
    $('status').textContent = err instanceof Error ? err.message : 'Something went wrong.';
  } finally {
    btn.disabled = false;
  }
}

function download() {
  const url = URL.createObjectURL(new Blob([report], { type: 'text/markdown' }));
  const a = el('a', { href: url, download: 'dlq-triage-report.md' });
  a.click();
  URL.revokeObjectURL(url);
}

async function init() {
  renderBadge();
  document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', () => {
    mode = selectedMode();
    renderBadge();
    $('proposals-section').hidden = true;
    $('results-section').hidden = true;
  }));
  $('run').onclick = run;
  $('apply').onclick = applyApproved;
  $('download').onclick = download;
  $('copy').onclick = async () => {
    await navigator.clipboard.writeText(report);
    $('status').textContent = 'Report copied.';
  };
  const note = $('mode-note');
  try {
    const { claudeAvailable } = (await (await fetch('/api/capabilities')).json()) as { claudeAvailable: boolean };
    $<HTMLInputElement>('mode-claude').disabled = !claudeAvailable;
    note.textContent = claudeAvailable
      ? 'Claude mode makes real model calls on the 12 bundled messages only, and is rate limited.'
      : 'Claude (live) is disabled: no API key is configured on this server. The offline demo shows the same workflow.';
  } catch {
    $<HTMLInputElement>('mode-claude').disabled = true;
    note.textContent = 'Claude (live) is disabled: the API could not be reached.';
  }
}

void init();

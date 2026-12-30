import type { FixtureMessage } from './models';

/** In-memory stand-in for SQS: a dead-letter queue, a main queue and a discard list. */
export class FakeQueue {
  readonly dlq = new Map<string, FixtureMessage>();
  readonly main: FixtureMessage[] = [];
  readonly discarded: string[] = [];

  constructor(messages: readonly FixtureMessage[]) {
    for (const m of messages) this.dlq.set(m.messageId, m);
  }

  redrive(id: string, body?: string): void {
    const msg = this.take(id);
    this.main.push({ ...msg, body: body ?? msg.body });
  }

  discard(id: string): void {
    this.take(id);
    this.discarded.push(id);
  }

  private take(id: string): FixtureMessage {
    const msg = this.dlq.get(id);
    if (!msg) throw new Error(`message ${id} is not in the DLQ`);
    this.dlq.delete(id);
    return msg;
  }
}

import raw from './data/dlq_messages.json';
import { FixtureSchema } from './models';

/** Bundled by import so it works in serverless; the only message source the app ever uses. */
export const fixture = FixtureSchema.parse(raw);

import type { Context } from '@netlify/functions';
import { clientIp, handleTriage } from '../../src/core/api';

export default async (req: Request, context: Context) => handleTriage(req, clientIp(req, context.ip));

export const config = { path: '/api/triage' };

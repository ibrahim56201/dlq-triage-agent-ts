import type { Context } from '@netlify/functions';
import { clientIp, handleApply } from '../../src/core/api';

export default async (req: Request, context: Context) => handleApply(req, clientIp(req, context.ip));

export const config = { path: '/api/apply' };

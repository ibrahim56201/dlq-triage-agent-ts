import { handleCapabilities } from '../../src/core/api';

export default async () => handleCapabilities();

export const config = { path: '/api/capabilities' };

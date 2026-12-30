import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const FUNCTIONS = ['capabilities', 'triage', 'apply'];

type Handler = (req: Request, ctx: { ip?: string }) => Promise<Response>;
type FunctionModule = { default: Handler; config: { path: string } };

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Dev only: mounts the very same Netlify function modules, so no Netlify CLI or account is needed. */
function netlifyFunctions(): Plugin {
  return {
    name: 'netlify-functions-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (!url.pathname.startsWith('/api/')) return next();
        for (const name of FUNCTIONS) {
          const mod = (await server.ssrLoadModule(path.resolve('netlify/functions', `${name}.ts`))) as FunctionModule;
          if (mod.config.path !== url.pathname) continue;
          const headers = new Headers();
          for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, String(v));
          const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
          const request = new Request(url, { method: req.method, headers, body: hasBody ? new Uint8Array(await readBody(req)) : undefined });
          const response = await mod.default(request, { ip: req.socket.remoteAddress });
          res.statusCode = response.status;
          response.headers.forEach((value, key) => res.setHeader(key, value));
          res.end(Buffer.from(await response.arrayBuffer()));
          return;
        }
        res.statusCode = 404;
        res.end('Not found');
      });
    },
  };
}

export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [netlifyFunctions()],
  server: { fs: { allow: ['..'] } },
  test: { root: '.', include: ['tests/**/*.test.ts'] },
});

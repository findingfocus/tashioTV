import type { ServerResponse } from 'node:http';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function devViewersSsePlugin(): Plugin {
  const groups = new Map<string, Set<ServerResponse>>();
  const all = new Set<ServerResponse>();
  let seq = 0;

  const broadcast = () => {
    const payload = `data: ${JSON.stringify({ count: groups.size })}\n\n`;
    for (const res of all) {
      try {
        res.write(payload);
      } catch {
        // Ignore closed streams
      }
    }
  };

  return {
    name: 'dev-viewers-sse',
    configureServer(server) {
      server.middlewares.use('/api/viewers', (req, res) => {
        const parsed = new URL(req.url || '/', 'http://localhost');
        const rawId = (parsed.searchParams.get('id') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
        const clientId = rawId || `dev-${++seq}`;

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        let group = groups.get(clientId);
        if (!group) {
          group = new Set();
          groups.set(clientId, group);
        }
        group.add(res);
        all.add(res);
        broadcast();

        let cleaned = false;
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          all.delete(res);
          const set = groups.get(clientId);
          if (set) {
            set.delete(res);
            if (set.size === 0) groups.delete(clientId);
          }
          broadcast();
        };

        req.on('close', cleanup);
        res.on('error', cleanup);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devViewersSsePlugin()],
  base: './',
});

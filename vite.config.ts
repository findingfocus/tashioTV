import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { createLiveHub } from './server/chat.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function devLiveHubPlugin(): Plugin {
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
  const liveHub = createLiveHub();

  return {
    name: 'dev-live-hub',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url || '/').split('?')[0];
        if (!urlPath.startsWith('/api/')) {
          next();
          return;
        }
        void liveHub
          .handleApiRequest(req, res, urlPath)
          .then((handled) => {
            if (!handled) next();
          })
          .catch(next);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), devLiveHubPlugin()],
  base: './',
});

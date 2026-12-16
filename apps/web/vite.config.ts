import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// HTTPS for testing motion sensors on real phones on the LAN (see docs/DEPLOYMENT.md).
const certDir = new URL('../../.certs/', import.meta.url);
const https =
  process.env.HTTPS_DEV && existsSync(new URL('dev-key.pem', certDir))
    ? { key: readFileSync(new URL('dev-key.pem', certDir)), cert: readFileSync(new URL('dev-cert.pem', certDir)) }
    : undefined;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    port: 5173,
    https,
    proxy: {
      '/socket.io': { target: 'http://localhost:3000', ws: true },
      '/api': { target: 'http://localhost:3000' },
    },
  },
  build: {
    target: 'es2020',
    sourcemap: true,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('node_modules/react')) return 'react';
          return undefined;
        },
      },
    },
  },
});

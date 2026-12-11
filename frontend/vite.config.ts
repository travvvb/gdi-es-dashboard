import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Stamped into the bundle so operators can confirm which build is deployed.
const BUILD_STAMP = new Date().toISOString();

// `/api` is proxied to the backend during local development only.
// In production Nginx handles the same-origin proxy.
export default defineConfig({
  plugins: [react()],
  define: {
    __BUILD_STAMP__: JSON.stringify(BUILD_STAMP),
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});

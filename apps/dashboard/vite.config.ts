import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const collector = process.env.LLMSCOPE_URL ?? 'http://127.0.0.1:7337';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: '127.0.0.1',
    proxy: { '/api': { target: collector, changeOrigin: false }, '/v1': collector },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { include: ['src/**/*.test.ts'] },
} as Parameters<typeof defineConfig>[0]);

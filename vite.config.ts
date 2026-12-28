import { buildSync } from 'esbuild';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import { resolve } from 'path';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    { name: 'storage-worker', buildStart() {
      buildSync({ entryPoints: [resolve(__dirname, 'src/main/storage-worker.ts')], platform: 'node',
        target: 'node22', format: 'cjs', bundle: true, outfile: resolve(__dirname, 'dist-electron/storage-worker.cjs') });
    } },
    electron([
      {
        entry: resolve(__dirname, 'src/main/main.ts'),
        vite: {
          build: {
            outDir: resolve(__dirname, 'dist-electron'),
            emptyOutDir: false,
            rollupOptions: {
              external: ['electron'],
              output: { format: 'esm', entryFileNames: 'main.js' }
            }
          }
        }
      },
      {
        entry: resolve(__dirname, 'src/main/preload.ts'),
        onstart(options) {
          options.reload();
        },
        vite: {
          build: {
            lib: false,
            outDir: resolve(__dirname, 'dist-electron'),
            emptyOutDir: false,
            rollupOptions: {
              input: resolve(__dirname, 'src/main/preload.ts'),
              external: ['electron'],
              output: { format: 'cjs', entryFileNames: 'preload.cjs' }
            }
          }
        }
      }
    ])
  ],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer'),
      '@': resolve(__dirname, 'src/renderer')
    }
  },
  root: 'src/renderer',
  build: {
    outDir: '../../dist',
    emptyOutDir: true
  },
  server: {
    port: 5173
  }
});

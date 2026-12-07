import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const ROOT_DIR = import.meta.dirname;

// hc-spin sets UI_PORT and opens one Electron window per agent pointed at this dev
// server, injecting each window's own conductor connection info — nothing to wire
// up here for that. See ../README.md.
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // Copies src/assets into dist/ so root-relative URLs like
    // "/src/assets/images/..." resolve cleanly in static production builds and .webhapp packages.
    {
      name: 'copy-unbundled-src-assets',
      apply: 'build',
      closeBundle(error?: Error): void {
        if (error) return;
        const distDir = path.resolve(ROOT_DIR, 'dist');
        const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
        const distAssets = path.resolve(distDir, 'src/assets');
        if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
          fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
        }
      },
    },
  ],
  build: {
    chunkSizeWarningLimit: 1100,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 30,
            },
            {
              name: 'maplibre-vendor',
              test: /node_modules[\\/]maplibre-gl[\\/]/,
              priority: 25,
            },
            {
              name: 'geo-vendor',
              test: /node_modules[\\/]h3-js[\\/]/,
              priority: 20,
            },
            {
              name: 'icons-vendor',
              test: /node_modules[\\/]lucide-react[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(ROOT_DIR, '.'),
    },
  },
  server: {
    host: true,
    port: Number(process.env.UI_PORT) || 5173,
    strictPort: true,
  },
});

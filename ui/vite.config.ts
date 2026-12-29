import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { identityFile, identityLabel, isExperimental, readIdentity } from '../scripts/dna-identity.mjs';

const ROOT_DIR = import.meta.dirname;
const activeIdentityFile = identityFile();
const activeIdentity = readIdentity(activeIdentityFile);
const EXPECTED_DNA_IDENTITY = {
  dnaHash: String(activeIdentity.dnaHash ?? ''),
  dnaVersion: String(activeIdentity.dnaVersion ?? 'unknown'),
  experimental: isExperimental(activeIdentityFile),
  sourceLabel: identityLabel(activeIdentityFile),
};

// hc-spin sets UI_PORT and opens one Electron window per agent pointed at this dev
// server, injecting each window's own conductor connection info — nothing to wire
// up here for that. See ../README.md.
export default defineConfig({
  define: {
    __HH_EXPECTED_DNA_IDENTITY__: JSON.stringify(EXPECTED_DNA_IDENTITY),
  },
  plugins: [
    react(),
    tailwindcss(),
    // Dev server only: serves the local HoloHomes Test devnet's connection file (written by
    // `npm run devnet -w unyt`) for `?devnet=<agent>`. Never part of a production build.
    {
      name: 'holohomes-devnet',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use('/@holohomes-devnet/devnet.json', (req, res) => {
          // The file holds the devnet agents' zome-call signing keys. The dev server listens on
          // every interface (`host: true`, for hc-spin), so serve it to this machine only.
          const from = req.socket.remoteAddress ?? '';
          if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from)) {
            res.statusCode = 403;
            res.end('the devnet connection file is served to this machine only');
            return;
          }
          const dir = process.env.HOLOHOMES_DEVNET_DIR
            ? path.resolve(process.env.HOLOHOMES_DEVNET_DIR)
            : path.resolve(ROOT_DIR, '../unyt/.devnet');
          const file = path.join(dir, 'devnet.json');
          if (!fs.existsSync(file)) {
            res.statusCode = 404;
            res.end('no devnet running');
            return;
          }
          res.setHeader('Content-Type', 'application/json');
          res.setHeader('Cache-Control', 'no-store');
          res.end(fs.readFileSync(file));
        });
      },
    },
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
    // The escrow UI imports the shared client in ../unyt/lib.
    fs: { allow: [path.resolve(ROOT_DIR, '..')] },
  },
});

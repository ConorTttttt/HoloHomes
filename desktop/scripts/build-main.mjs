import { copyFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(HERE, '..');
const DIST_DIR = path.join(DESKTOP_ROOT, 'dist');

mkdirSync(DIST_DIR, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(DESKTOP_ROOT, 'src', 'main', 'main.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(DIST_DIR, 'main.cjs'),
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
  // Preserve module URLs safely inside CJS output for legacy helper files using import.meta.url.
  define: {
    'import.meta.url': '__importMetaUrl',
  },
  banner: {
    js: 'const __importMetaUrl = require("node:url").pathToFileURL(__filename).href;',
  },
});

copyFileSync(
  path.join(DESKTOP_ROOT, 'src', 'main', 'preload.cjs'),
  path.join(DIST_DIR, 'preload.cjs'),
);

console.log('[desktop] built dist/main.cjs and dist/preload.cjs');

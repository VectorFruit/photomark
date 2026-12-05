// Bundle the CLI into a single executable CJS file. The native canvas
// module stays external; everything else (shared renderer, exifr, lens DB)
// is inlined so dist/photomark.cjs only needs node_modules/@napi-rs/canvas.
import { build } from 'esbuild';
import { readFileSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootPkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: [fileURLToPath(new URL('./src/index.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',
  outfile: fileURLToPath(new URL('./dist/photomark.cjs', import.meta.url)),
  external: ['@napi-rs/canvas'],
  banner: { js: '#!/usr/bin/env node' },
  define: { __APP_VERSION__: JSON.stringify(rootPkg.version) },
  logLevel: 'info',
});

chmodSync(fileURLToPath(new URL('./dist/photomark.cjs', import.meta.url)), 0o755);
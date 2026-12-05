/**
 * Locate the repo's public/ assets (brand logos, bundled fonts) at runtime.
 * The CLI reuses the GUI's renderer, which loads logos from root-relative
 * URLs like /logos/nikon-b.svg; here those map onto the checkout's public/.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';

let cachedRoot: string | null = null;

export function repoRoot(): string {
  if (cachedRoot) return cachedRoot;
  // Bundled: cli/dist/photomark.cjs. Source (tsx): cli/src/*.ts.
  // Both sit two levels below the repo root; keep a spare candidate for
  // nested dist layouts.
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    path.resolve(__dirname, '..', '..', '..'),
  ];
  for (const c of candidates) {
    if (existsSync(path.join(c, 'public', 'logos'))) {
      cachedRoot = c;
      return c;
    }
  }
  throw new Error(
    'Cannot locate PhotoMark public/ assets (expected public/logos next to the cli/ directory). ' +
    'Run the CLI from a full source checkout.'
  );
}

/** Map a root-relative asset URL (/logos/x.svg) to a file inside public/. */
export function resolveAssetPath(urlPath: string): string {
  const rel = urlPath.replace(/^\/+/, '');
  const full = path.join(repoRoot(), 'public', rel);
  // Never escape public/ via .. segments in a URL.
  if (!full.startsWith(path.join(repoRoot(), 'public') + path.sep)) {
    throw new Error(`Asset path escapes public/: ${urlPath}`);
  }
  return full;
}
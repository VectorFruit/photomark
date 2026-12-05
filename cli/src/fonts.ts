/**
 * Register every bundled font with the native canvas font manager.
 * Family names come from the font metadata itself (Noto Sans SC,
 * Brass Mono, DSEG7 Classic, ...), matching what the renderer requests.
 * Variable faces (Noto Sans/Serif SC) resolve per-weight instances, and
 * system-installed families remain available for --font-family.
 */
import { GlobalFonts } from '@napi-rs/canvas';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from './assets';

let registered = false;

export function registerBundledFonts(): void {
  if (registered) return;
  registered = true;
  const dir = path.join(repoRoot(), 'public', 'fonts');
  for (const name of readdirSync(dir)) {
    if (!/\.(woff2|ttf|otf)$/i.test(name)) continue;
    GlobalFonts.registerFromPath(path.join(dir, name));
  }
}
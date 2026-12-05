/** Expand files/directories into a deterministic, deduped photo list. */
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { isSupportedInput } from './imageIO';
import { UsageError } from './args';

export function expandInputs(inputs: string[], recursive: boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (p: string) => {
    const abs = path.resolve(p);
    if (seen.has(abs)) return;
    seen.add(abs);
    out.push(abs);
  };
  const walk = (dir: string) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive) walk(full);
      } else if (e.isFile() && isSupportedInput(e.name)) {
        add(full);
      }
    }
  };
  for (const input of inputs) {
    let st;
    try {
      st = statSync(input);
    } catch {
      throw new UsageError(`Input not found: ${input}`);
    }
    if (st.isDirectory()) {
      walk(input);
    } else if (st.isFile()) {
      if (!isSupportedInput(input)) {
        throw new UsageError(
          `Unsupported input format: ${input} (CLI supports JPG/JPEG/PNG/WebP; TIFF is desktop-only)`
        );
      }
      add(input);
    }
  }
  if (out.length === 0) {
    throw new UsageError('No supported image files found in the given inputs');
  }
  return out;
}
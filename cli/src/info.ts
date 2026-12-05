/** `photomark info` — EXIF + dimensions as JSON (machine-first). */
import path from 'node:path';
import { statSync } from 'node:fs';
import { flagBool, type ParsedArgs } from './args';
import { installDomShims } from './dom';
import { readExifFromFile } from './exif';
import { loadOrientedPhoto } from './imageIO';
import { expandInputs } from './inputs';

export async function runInfo(args: ParsedArgs): Promise<number> {
  installDomShims();
  const files = expandInputs(args.positionals, flagBool(args, 'recursive'));
  const entries: unknown[] = [];
  let failures = 0;
  for (const file of files) {
    try {
      const exif = await readExifFromFile(file);
      const { width, height } = await loadOrientedPhoto(file, exif.orientation);
      if (exif.width === undefined) exif.width = width;
      if (exif.height === undefined) exif.height = height;
      entries.push({
        path: file,
        filename: path.basename(file),
        size_bytes: statSync(file).size,
        width,
        height,
        exif,
      });
    } catch (err) {
      failures++;
      entries.push({ path: file, error: err instanceof Error ? err.message : String(err) });
    }
  }
  process.stdout.write(JSON.stringify(entries, null, 2) + '\n');
  return failures === 0 ? 0 : 1;
}
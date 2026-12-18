/**
 * Output naming: port of ExportManager.buildOutputName and the Rust
 * resolve_unique_path command, so CLI batches name files exactly like
 * the GUI's batch export.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ExifData } from '../../src/types';
import type { OutputFormat } from './imageIO';

export interface NamingPhoto {
  filename: string;
  exif: ExifData;
}

export function buildOutputName(
  item: NamingPhoto,
  index: number,
  template: string,
  format: OutputFormat
): string {
  const tpl = (template || '').trim() || '{filename}_framed';
  const baseName = item.filename.replace(/\.[^/.]+$/, '');
  const ext = format === 'jpeg' ? 'jpg' : format;
  const sanitize = (val: string) => val.replace(/[\\/:*?"<>|]/g, '_').trim();
  const dateFormatted = item.exif.datetime ? item.exif.datetime.replace(/:/g, '-').replace(/\s+/g, '_') : '';
  const vars: Record<string, string> = {
    '{filename}': baseName,
    '{model}': sanitize(item.exif.model || ''),
    '{make}': sanitize(item.exif.make || ''),
    '{lens}': sanitize(item.exif.lens_model || ''),
    '{date}': sanitize(dateFormatted),
    '{index}': String(index + 1),
    '{width}': String(item.exif.width || ''),
    '{height}': String(item.exif.height || ''),
  };
  let result = tpl;
  for (const [k, v] of Object.entries(vars)) {
    result = result.split(k).join(v);
  }
  result = sanitize(result);
  return `${result || baseName + '_framed'}.${ext}`;
}

/** Append (1), (2), ... before the extension until the path is free. */
export function resolveUniqueOutputPath(outputDir: string, filename: string): string {
  const candidate = path.join(outputDir, filename);
  if (!existsSync(candidate)) return candidate;
  const ext = path.extname(filename);
  const stem = ext ? filename.slice(0, -ext.length) : filename;
  for (let i = 1; i <= 9999; i++) {
    const name = `${stem}(${i})${ext}`;
    const c = path.join(outputDir, name);
    if (!existsSync(c)) return c;
  }
  throw new Error('无法为输出文件生成唯一名称（同名文件过多）');
}

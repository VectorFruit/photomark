/**
 * Photo decode / orientation / encode helpers for the headless pipeline.
 * Mirrors the Rust loader: pixels are pre-rotated per EXIF Orientation
 * (all 8 cases) so the renderer always receives an upright image and the
 * exported EXIF can safely claim Orientation=1.
 */
import { loadImage, type Canvas, type Image } from '@napi-rs/canvas';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { preserveJpegMetadata } from './jpegMetadata';

export type RenderImage = Image | Canvas;

export const SUPPORTED_INPUT_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];

export function isSupportedInput(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return SUPPORTED_INPUT_EXTENSIONS.includes(ext);
}

/**
 * Decode a photo into an upright surface plus its dimensions.
 *
 * Like the desktop WebView (and the Rust loader's pre-rotation), the native
 * canvas decoder applies EXIF Orientation to the pixels for all 8 cases —
 * including the mirrored/transposed ones — so no manual transform is needed
 * and the exported EXIF can safely claim Orientation=1.
 */
export async function loadOrientedPhoto(
  filePath: string,
  _orientation: number | undefined
): Promise<{ image: RenderImage; width: number; height: number }> {
  const bytes = await readFile(filePath);
  const img = await loadImage(bytes);
  return { image: img, width: img.width, height: img.height };
}

export type OutputFormat = 'jpeg' | 'png' | 'webp';

/** Encode a rendered canvas; quality applies to jpeg/webp (0-100). */
export async function encodeCanvas(canvas: Canvas, format: OutputFormat, quality: number): Promise<Buffer> {
  if (format === 'png') return canvas.encode('png');
  return canvas.encode(format, quality);
}

/**
 * Write the final file, preserving source EXIF/XMP/ICC/IPTC for JPEG
 * output (Orientation normalized to 1). Creates parent directories.
 */
export async function saveRenderedPhoto(
  outputPath: string,
  rendered: Buffer,
  format: OutputFormat,
  sourcePath: string | null
): Promise<void> {
  let finalBytes = rendered;
  if (sourcePath && (format === 'jpeg')) {
    try {
      const sourceBytes = await readFile(sourcePath);
      finalBytes = preserveJpegMetadata(rendered, format, sourceBytes);
    } catch {
      // Unreadable source: keep the rendered bytes, like the Rust path.
    }
  }
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, finalBytes);
}
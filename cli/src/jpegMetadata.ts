/**
 * Headless port of the JPEG metadata preservation in
 * src-tauri/src/image_engine.rs: copy APP1 (EXIF/XMP), APP2 (ICC) and
 * APP13 (IPTC) segments from the source photo into the rendered JPEG,
 * forcing EXIF Orientation to 1 because the pixels are already upright.
 */

/** Extract APP1/APP2/APP13 segments from JPEG bytes (before SOS/EOI). */
export function extractJpegMetadataChunks(data: Buffer): Buffer[] {
  const chunks: Buffer[] = [];
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return chunks;
  let cursor = 2;
  while (cursor + 4 <= data.length) {
    if (data[cursor] !== 0xff) break;
    const marker = data[cursor + 1];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01 || marker === 0x00) {
      cursor += 2;
      continue;
    }
    const length = (data[cursor + 2] << 8) | data[cursor + 3];
    if (length < 2 || cursor + 2 + length > data.length) break;
    const chunkEnd = cursor + 2 + length;
    if (marker === 0xe1 || marker === 0xe2 || marker === 0xed) {
      chunks.push(data.subarray(cursor, chunkEnd));
    }
    cursor = chunkEnd;
  }
  return chunks;
}

/** Insert chunks right after SOI (or after a leading JFIF APP0). */
export function injectMetadataChunks(target: Buffer, chunks: Buffer[]): Buffer {
  if (chunks.length === 0 || target.length < 4 || target[0] !== 0xff || target[1] !== 0xd8) {
    return target;
  }
  let insertPos = 2;
  if (target.length >= 6 && target[2] === 0xff && target[3] === 0xe0) {
    const app0Len = (target[4] << 8) | target[5];
    if (4 + app0Len <= target.length) insertPos = 2 + 2 + app0Len;
  }
  return Buffer.concat([target.subarray(0, insertPos), ...chunks, target.subarray(insertPos)]);
}

/**
 * Rewrite IFD0 Orientation (0x0112) to 1 inside a TIFF block.
 * Returns null when the block is not a parsable EXIF TIFF structure.
 */
export function setTiffOrientationToNormal(tiff: Buffer): Buffer | null {
  if (tiff.length < 8) return null;
  const bigEndian = tiff[0] === 0x4d && tiff[1] === 0x4d; // 'MM'
  const littleEndian = tiff[0] === 0x49 && tiff[1] === 0x49; // 'II'
  if (!bigEndian && !littleEndian) return null;
  const readU16 = (off: number) => (bigEndian ? tiff.readUInt16BE(off) : tiff.readUInt16LE(off));
  const readU32 = (off: number) => (bigEndian ? tiff.readUInt32BE(off) : tiff.readUInt32LE(off));
  if (readU16(2) !== 42) return null;
  const ifd0Off = readU32(4);
  if (ifd0Off + 2 > tiff.length) return null;
  const entryCount = readU16(ifd0Off);
  const entriesStart = ifd0Off + 2;
  const entriesEnd = entriesStart + entryCount * 12;
  if (entriesEnd + 4 > tiff.length) return null;
  const out = Buffer.from(tiff);
  for (let i = 0; i < entryCount; i++) {
    const e = entriesStart + i * 12;
    if (readU16(e) !== 0x0112) continue;
    const typ = readU16(e + 2);
    const count = readU32(e + 4);
    // Only rewrite SHORT(3) with a single inline value.
    if (typ !== 3 || count !== 1) continue;
    if (bigEndian) out.writeUInt16BE(1, e + 8);
    else out.writeUInt16LE(1, e + 8);
    return out;
  }
  // No Orientation tag: nothing to rewrite, keep the block as-is.
  return out;
}

/** Normalize one extracted segment: only EXIF APP1 gets Orientation=1. */
export function normalizeMetadataChunk(chunk: Buffer): Buffer {
  if (chunk.length < 4 || chunk[0] !== 0xff || chunk[1] !== 0xe1) return chunk;
  const segLen = (chunk[2] << 8) | chunk[3];
  if (segLen < 2 || 2 + segLen > chunk.length) return chunk;
  const payload = chunk.subarray(4, 2 + segLen);
  if (payload.length < 6 || payload.subarray(0, 6).toString('latin1') !== 'Exif\0\0') return chunk;
  const tiff = setTiffOrientationToNormal(payload.subarray(6));
  if (!tiff) return chunk;
  return Buffer.concat([chunk.subarray(0, 4), Buffer.from('Exif\0\0', 'latin1'), tiff]);
}

/**
 * Preserve source metadata in a rendered JPEG buffer. Non-JPEG formats
 * and missing sources pass through untouched (same contract as Rust).
 */
export function preserveJpegMetadata(rendered: Buffer, format: string, sourceBytes: Buffer | null): Buffer {
  const isJpeg = format.toLowerCase() === 'jpeg' || format.toLowerCase() === 'jpg';
  if (!isJpeg || !sourceBytes) return rendered;
  const chunks = extractJpegMetadataChunks(sourceBytes).map(normalizeMetadataChunk);
  if (chunks.length === 0) return rendered;
  return injectMetadataChunks(rendered, chunks);
}
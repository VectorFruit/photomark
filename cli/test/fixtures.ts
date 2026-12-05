/**
 * Test fixtures: minimal EXIF APP1 builder (little/big endian TIFF) and
 * synthetic photo JPEGs, mirroring the Rust unit-test helpers.
 */
import { createCanvas } from '@napi-rs/canvas';

export const TYPES = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4, RATIONAL: 5, UNDEFINED: 7, SRATIONAL: 10 } as const;

export interface ExifEntry {
  tag: number;
  type: number;
  value: string | number | number[] | [number, number] | [number, number][];
}

function encodeEntry(e: ExifEntry, be: boolean): { tag: number; type: number; count: number; bytes: Buffer } {
  const w16 = (b: Buffer, v: number, o: number) => (be ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o));
  const w32 = (b: Buffer, v: number, o: number) => (be ? b.writeUInt32BE(v, o) : b.writeUInt32LE(v, o));
  const wi32 = (b: Buffer, v: number, o: number) => (be ? b.writeInt32BE(v, o) : b.writeInt32LE(v, o));
  let count: number;
  let bytes: Buffer;
  if (e.type === TYPES.ASCII) {
    const s = String(e.value) + '\0';
    count = s.length;
    bytes = Buffer.from(s, 'latin1');
  } else if (e.type === TYPES.RATIONAL || e.type === TYPES.SRATIONAL) {
    const v = e.value as [number, number] | [number, number][];
    const pairs = Array.isArray(v[0]) ? (v as [number, number][]) : [v as [number, number]];
    count = pairs.length;
    bytes = Buffer.alloc(count * 8);
    pairs.forEach((p, i) => {
      if (e.type === TYPES.SRATIONAL) wi32(bytes, p[0], i * 8);
      else w32(bytes, p[0], i * 8);
      wi32(bytes, p[1], i * 8 + 4);
    });
  } else if (e.type === TYPES.SHORT) {
    const vals = Array.isArray(e.value) ? (e.value as number[]) : [e.value as number];
    count = vals.length;
    bytes = Buffer.alloc(count * 2);
    vals.forEach((v, i) => w16(bytes, v, i * 2));
  } else if (e.type === TYPES.LONG) {
    const vals = Array.isArray(e.value) ? (e.value as number[]) : [e.value as number];
    count = vals.length;
    bytes = Buffer.alloc(count * 4);
    vals.forEach((v, i) => w32(bytes, v, i * 4));
  } else {
    const vals = Array.isArray(e.value) ? (e.value as number[]) : [e.value as number];
    count = vals.length;
    bytes = Buffer.from(vals);
  }
  return { tag: e.tag, type: e.type, count, bytes };
}

function layoutIFD(entries: ExifEntry[], dataStart: number, be: boolean) {
  const w16 = (b: Buffer, v: number, o: number) => (be ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o));
  const w32 = (b: Buffer, v: number, o: number) => (be ? b.writeUInt32BE(v, o) : b.writeUInt32LE(v, o));
  const enc = entries.map((e) => encodeEntry(e, be)).sort((a, b) => a.tag - b.tag);
  const head = Buffer.alloc(2);
  w16(head, enc.length, 0);
  const parts: Buffer[] = [head];
  const overflow: Buffer[] = [];
  let dataOff = dataStart;
  for (const e of enc) {
    const rec = Buffer.alloc(12);
    w16(rec, e.tag, 0);
    w16(rec, e.type, 2);
    w32(rec, e.count, 4);
    if (e.bytes.length <= 4) {
      e.bytes.copy(rec, 8);
    } else {
      w32(rec, dataOff, 8);
      overflow.push(e.bytes);
      dataOff += e.bytes.length + (e.bytes.length % 2);
    }
    parts.push(rec);
  }
  parts.push(Buffer.alloc(4)); // next IFD offset = 0
  const paddedOverflow = overflow.map((b) => (b.length % 2 ? Buffer.concat([b, Buffer.alloc(1)]) : b));
  return { ifd: Buffer.concat(parts), overflow: Buffer.concat(paddedOverflow), end: dataOff };
}

/** Build an APP1 EXIF segment; IFD0 gets an ExifIFD pointer automatically. */
export function buildExifApp1(ifd0Entries: ExifEntry[], exifEntries: ExifEntry[], be = false): Buffer {
  const ifd0Size = 2 + (ifd0Entries.length + 1) * 12 + 4;
  const probe0 = layoutIFD(ifd0Entries, 8 + ifd0Size, be);
  const exifIfdStart = 8 + ifd0Size + probe0.overflow.length;
  const withPtr: ExifEntry[] = [...ifd0Entries, { tag: 0x8769, type: TYPES.LONG, value: exifIfdStart }];
  const l0 = layoutIFD(withPtr, 8 + ifd0Size, be);
  const lE = layoutIFD(exifEntries, exifIfdStart + 2 + exifEntries.length * 12 + 4, be);
  const header = Buffer.alloc(8);
  header.write(be ? 'MM' : 'II', 0, 'latin1');
  if (be) {
    header.writeUInt16BE(42, 2);
    header.writeUInt32BE(8, 4);
  } else {
    header.writeUInt16LE(42, 2);
    header.writeUInt32LE(8, 4);
  }
  const tiff = Buffer.concat([header, l0.ifd, l0.overflow, lE.ifd, lE.overflow]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const seg = Buffer.alloc(4);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([seg, payload]);
}

export interface PhotoFixtureOptions {
  width?: number;
  height?: number;
  orientation?: number;
  make?: string;
  model?: string;
  lensModel?: string;
  xmpLens?: string;
  be?: boolean;
  /** Push EXIF past the 512KB head window with filler APP0 segments. */
  lateExif?: boolean;
}

/** Synthetic gradient JPEG carrying a full camera EXIF block. */
export function makePhotoJpeg(opts: PhotoFixtureOptions = {}): Buffer {
  const width = opts.width ?? 320;
  const height = opts.height ?? 240;
  const c = createCanvas(width, height);
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, '#3b6ea5');
  grad.addColorStop(1, '#d9a441');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  // Orientation marker: a bright square in the top-left of the STORED
  // pixels, so orientation tests can locate it after transformation.
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, Math.max(4, Math.floor(width / 8)), Math.max(4, Math.floor(height / 8)));
  const jpeg = c.toBuffer('image/jpeg', 90);

  const ifd0: ExifEntry[] = [
    { tag: 0x010f, type: TYPES.ASCII, value: opts.make ?? 'NIKON CORPORATION' },
    { tag: 0x0110, type: TYPES.ASCII, value: opts.model ?? 'NIKON D5600' },
    { tag: 0x0112, type: TYPES.SHORT, value: opts.orientation ?? 1 },
  ];
  const exif: ExifEntry[] = [
    { tag: 0x829a, type: TYPES.RATIONAL, value: [1, 250] },
    { tag: 0x829d, type: TYPES.RATIONAL, value: [28, 10] },
    { tag: 0x8827, type: TYPES.SHORT, value: 400 },
    { tag: 0x9003, type: TYPES.ASCII, value: '2024:03:01 10:30:00' },
    { tag: 0x9204, type: TYPES.SRATIONAL, value: [-1, 3] },
    { tag: 0x920a, type: TYPES.RATIONAL, value: [350, 10] },
    { tag: 0x9209, type: TYPES.SHORT, value: 16 },
    { tag: 0xa405, type: TYPES.SHORT, value: 52 },
    { tag: 0xa434, type: TYPES.ASCII, value: opts.lensModel ?? 'AF-P DX NIKKOR 18-55mm f/3.5-5.6G VR' },
    { tag: 0xa002, type: TYPES.LONG, value: width },
    { tag: 0xa003, type: TYPES.LONG, value: height },
  ];
  const app1 = buildExifApp1(ifd0, exif, opts.be ?? false);

  let xmp = Buffer.alloc(0);
  if (opts.xmpLens) {
    const payload = Buffer.from(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta aux:Lens="${opts.xmpLens}"/>`, 'latin1');
    const seg = Buffer.alloc(4);
    seg[0] = 0xff;
    seg[1] = 0xe1;
    seg.writeUInt16BE(payload.length + 2, 2);
    xmp = Buffer.concat([seg, payload]);
  }

  let filler = Buffer.alloc(0);
  if (opts.lateExif) {
    // ~9 x 64KB APP0 segments push the EXIF beyond the 512KB head window.
    const segs: Buffer[] = [];
    for (let i = 0; i < 9; i++) {
      const payload = Buffer.alloc(65531, 0x20);
      const seg = Buffer.alloc(4);
      seg[0] = 0xff;
      seg[1] = 0xe0;
      seg.writeUInt16BE(payload.length + 2, 2);
      segs.push(seg, payload);
    }
    filler = Buffer.concat(segs);
  }

  return Buffer.concat([jpeg.subarray(0, 2), filler, app1, xmp, jpeg.subarray(2)]);
}
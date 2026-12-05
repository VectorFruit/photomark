/**
 * Headless port of src-tauri/src/exif_reader.rs.
 *
 * Produces the same ExifData shape and — critically — the same display
 * strings (f/2.8, 1/250s, ISO 400, 35mm, -0.3 EV, raw EXIF datetime) the
 * GUI renders, so CLI output matches the desktop app. Parsing uses exifr
 * with raw numeric tag keys; the lens-database resolution and XMP
 * aux:Lens fallback mirror the Rust implementation.
 */
import { readFile } from 'node:fs/promises';
import exifr from 'exifr';
import lensDbJson from '../../src/lensDatabase.json';
import type { ExifData } from '../../src/types';

// EXIF tag IDs (IFD0 + ExifIFD), matching the tags the Rust reader uses.
const TAG = {
  Make: 271,
  Model: 272,
  Orientation: 274,
  ExposureTime: 33434,
  FNumber: 33437,
  PhotographicSensitivity: 34855,
  ISOSpeed: 34858,
  DateTimeOriginal: 36867,
  ExposureBiasValue: 37380,
  Flash: 37385,
  FocalLength: 37386,
  PixelXDimension: 40962,
  PixelYDimension: 40963,
  FocalLengthIn35mmFilm: 41989,
  LensModel: 42036,
} as const;

const XMP_SCAN_BYTES = 512 * 1024;
const EXIF_HEAD_BYTES = 512 * 1024;

type RawTags = Record<string, unknown>;

interface LensEntry {
  make: string;
  spec: string;
  name: string;
}

const LENS_DB: LensEntry[] = (lensDbJson as { lenses?: LensEntry[] }).lenses ?? [];

function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function str(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return null;
}

/** Rust clean_string: trim, strip surrounding double then single quotes, trim. */
export function cleanString(input: string): string {
  return input
    .trim()
    .replace(/^"+/, '')
    .replace(/"+$/, '')
    .replace(/^'+/, '')
    .replace(/'+$/, '')
    .trim();
}

function looksLikeLensSpec(s: string): boolean {
  const t = s.trim().toLowerCase();
  return t.includes('mm') && t.includes('f') && !t.includes('nikkor') && !t.includes('af-') && !t.includes('nikon ');
}

function extractXmpAttr(text: string, name: string): string | null {
  const needle = `${name}="`;
  const start = text.indexOf(needle);
  if (start < 0) return null;
  const from = start + needle.length;
  const end = text.indexOf('"', from);
  if (end < 0) return null;
  return text.slice(from, end);
}

function normLensNumber(s: string): string | null {
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return String(n);
}

export function normalizeMake(make: string): string {
  const raw = make
    .split('')
    .filter((c) => /[a-zA-Z0-9]/.test(c))
    .map((c) => c.toLowerCase())
    .join('');
  switch (raw) {
    case 'nikoncorporation':
    case 'nikkor':
      return 'nikon';
    case 'canoninc':
      return 'canon';
    case 'sonycorporation':
      return 'sony';
    case 'olympuscorporation':
    case 'olympusimagingcorporation':
    case 'omdigital':
    case 'omsystem':
      return 'olympus';
    case 'fuji':
    case 'fujifilmcorporation':
      return 'fujifilm';
    case 'panasoniccorporation':
    case 'matsushitaelectricindustrialcoltd':
      return 'panasonic';
    case 'pentaxcorporation':
      return 'pentax';
    case 'ricohimagingcompanyltd':
      return 'ricoh';
    case 'samsungelectronics':
      return 'samsung';
    case 'sigmacorporation':
      return 'sigma';
    case 'minoltacoltd':
      return 'minolta';
    default:
      break;
  }
  if (raw.includes('nikon')) return 'nikon';
  if (raw.includes('canon')) return 'canon';
  if (raw.includes('sony')) return 'sony';
  if (raw.includes('olympus') || raw.includes('omsystem') || raw === 'om') return 'olympus';
  if (raw.includes('fujifilm') || raw === 'fuji') return 'fujifilm';
  if (raw.includes('panasonic')) return 'panasonic';
  if (raw.includes('pentax')) return 'pentax';
  if (raw.includes('ricoh')) return 'ricoh';
  if (raw.includes('samsung')) return 'samsung';
  if (raw.includes('sigma')) return 'sigma';
  if (raw.includes('minolta')) return 'minolta';
  return raw;
}

export function lensSpecKey(text: string): string | null {
  const compact = text.split('').filter((c) => !/\s/.test(c)).join('');
  const mm = compact.indexOf('mm');
  if (mm < 0) return null;
  const focal = compact.slice(0, mm);
  const rest = compact.slice(mm + 2);
  let fpos = rest.indexOf('f/');
  if (fpos < 0) fpos = rest.indexOf('f');
  if (fpos < 0) fpos = rest.indexOf('F');
  if (fpos < 0) return null;
  let aperture = rest.slice(fpos + 1);
  if (aperture.startsWith('/')) aperture = aperture.slice(1);
  // take_while semantics: only the leading run of digit/./-// chars
  let takeEnd = 0;
  while (takeEnd < aperture.length && /[0-9.\-/]/.test(aperture[takeEnd])) takeEnd++;
  const apertureParts = aperture.slice(0, takeEnd).split('-').filter((s) => s.length > 0);
  const focalParts = focal.split('-').filter((s) => s.length > 0);
  if (focalParts.length === 0 || apertureParts.length === 0) return null;
  const a = normLensNumber(focalParts[0]);
  const b = focalParts.length > 1 ? normLensNumber(focalParts[1]) : null;
  const c = normLensNumber(apertureParts[0]);
  const d = apertureParts.length > 1 ? normLensNumber(apertureParts[1]) : null;
  if (a === null || c === null) return null;
  if (b !== null && d !== null) return `${a}-${b}|${c}-${d}`;
  if (b !== null) return `${a}-${b}|${c}`;
  if (d !== null) return `${a}|${c}-${d}`;
  return `${a}|${c}`;
}

function lensNameFromDatabase(make: string, spec: string): string | null {
  const hit = LENS_DB.find((e) => e.make === make && e.spec === spec);
  return hit ? hit.name : null;
}

function resolveLensName(lensModel: string, make: string | undefined, lens: string | null): string | null {
  if (!looksLikeLensSpec(lensModel)) return null;
  if (!make) return null;
  const normalized = normalizeMake(make);
  const source = lens ?? lensModel;
  const key = lensSpecKey(source);
  if (!key) return null;
  return lensNameFromDatabase(normalized, key);
}

async function parseRaw(data: Buffer): Promise<RawTags | null> {
  try {
    const out = await exifr.parse(data, {
      translateKeys: false,
      translateValues: false,
      reviveValues: false,
      tiff: true,
      exif: true,
      gps: false,
      xmp: false,
      iptc: false,
      icc: false,
      jfif: false,
      ihdr: false,
    });
    return (out as RawTags) ?? null;
  } catch {
    return null;
  }
}

/** Format a parsed raw tag bag into the GUI's ExifData display strings. */
export function formatExif(raw: RawTags | null, fileHead?: Buffer): ExifData {
  const exif: ExifData = {};
  if (!raw) return exif;
  const tag = (id: number): unknown => raw[String(id)];

  const make = str(tag(TAG.Make));
  if (make !== null) {
    const clean = cleanString(make);
    if (clean) exif.make = clean;
  }
  const model = str(tag(TAG.Model));
  if (model !== null) {
    const clean = cleanString(model);
    if (clean) exif.model = clean;
  }
  const lensModel = str(tag(TAG.LensModel));
  if (lensModel !== null) {
    const clean = cleanString(lensModel);
    if (clean) exif.lens_model = clean;
  }

  // LensModel stored as a bare focal/aperture spec: resolve the readable
  // name via XMP aux:Lens + the lens database, exactly like the Rust path.
  if (exif.lens_model && looksLikeLensSpec(exif.lens_model) && fileHead) {
    const text = fileHead.subarray(0, XMP_SCAN_BYTES).toString('latin1');
    const lens = extractXmpAttr(text, 'aux:Lens');
    const resolved = resolveLensName(exif.lens_model, exif.make, lens);
    if (resolved) exif.lens_model = resolved;
  }

  const fNumber = num(tag(TAG.FNumber));
  if (fNumber !== null && fNumber > 0) {
    exif.f_number = `f/${fNumber.toFixed(1)}`.replace('.0', '');
  } else if (fNumber === null) {
    const s = str(tag(TAG.FNumber));
    if (s) {
      const clean = cleanString(s);
      if (clean) exif.f_number = `f/${clean}`;
    }
  }

  const exposure = num(tag(TAG.ExposureTime));
  if (exposure !== null && exposure > 0) {
    if (exposure >= 1) {
      exif.exposure_time = `${exposure.toFixed(1)}s`.replace('.0s', 's');
    } else {
      exif.exposure_time = `1/${Math.round(1 / exposure)}s`;
    }
  } else if (exposure === null) {
    const s = str(tag(TAG.ExposureTime));
    if (s) {
      const clean = cleanString(s);
      if (clean) exif.exposure_time = `${clean}s`;
    }
  }

  const iso = str(tag(TAG.PhotographicSensitivity)) ?? str(tag(TAG.ISOSpeed));
  if (iso !== null) {
    const clean = cleanString(iso);
    if (clean) exif.iso = `ISO ${clean}`;
  }

  const flash = num(tag(TAG.Flash));
  if (flash !== null) exif.flash_fired = (flash & 1) === 1;

  const focal = num(tag(TAG.FocalLength));
  if (focal !== null && focal > 0) {
    const fract = focal - Math.trunc(focal);
    exif.focal_length = fract < 0.05 ? `${focal.toFixed(0)}mm` : `${focal.toFixed(1)}mm`;
  } else if (focal === null) {
    const s = str(tag(TAG.FocalLength));
    if (s) {
      const valClean = cleanString(s).replace(/mm$/, '').trim();
      if (valClean) exif.focal_length = `${valClean}mm`;
    }
  }

  const focal35 = str(tag(TAG.FocalLengthIn35mmFilm));
  if (focal35 !== null) {
    const valClean = cleanString(focal35).replace(/mm$/, '').trim();
    if (valClean) exif.focal_length_35mm = `${valClean}mm`;
  }

  const datetime = str(tag(TAG.DateTimeOriginal));
  if (datetime !== null) {
    const clean = cleanString(datetime);
    if (clean) exif.datetime = clean;
  }

  const bias = num(tag(TAG.ExposureBiasValue));
  if (bias !== null) {
    if (Math.abs(bias) > 0.01) {
      const sign = bias > 0 ? '+' : '';
      exif.exposure_bias = `${sign}${bias.toFixed(1)} EV`;
    } else {
      exif.exposure_bias = '0 EV';
    }
  }

  const orientation = num(tag(TAG.Orientation));
  if (orientation !== null) exif.orientation = orientation;
  const width = num(tag(TAG.PixelXDimension));
  if (width !== null) exif.width = width;
  const height = num(tag(TAG.PixelYDimension));
  if (height !== null) exif.height = height;

  return exif;
}

/** Parse EXIF from an in-memory buffer (head is enough for XMP fallback). */
export async function readExifFromMemory(data: Buffer): Promise<ExifData> {
  const raw = await parseRaw(data);
  return formatExif(raw, data);
}

/**
 * Read EXIF from just the file head; fall back to a full read when the
 * head yields no make/model/datetime (mirrors commands.rs::read_exif_from_head).
 */
export async function readExifFromFile(filePath: string): Promise<ExifData> {
  const fh = await readFile(filePath);
  const head = fh.subarray(0, EXIF_HEAD_BYTES);
  const exif = await readExifFromMemory(head);
  if (exif.make === undefined && exif.model === undefined && exif.datetime === undefined && fh.length > head.length) {
    return readExifFromMemory(fh);
  }
  return exif;
}
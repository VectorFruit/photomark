import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { cleanString, lensSpecKey, normalizeMake, readExifFromFile, readExifFromMemory } from '../src/exif';
import { buildExifApp1, makePhotoJpeg, TYPES } from './fixtures';
import lensDb from '../../src/lensDatabase.json';

describe('EXIF display formatting (parity with exif_reader.rs)', () => {
  it('formats the standard camera block like the GUI', async () => {
    const exif = await readExifFromMemory(makePhotoJpeg());
    assert.equal(exif.make, 'NIKON CORPORATION');
    assert.equal(exif.model, 'NIKON D5600');
    assert.equal(exif.f_number, 'f/2.8');
    assert.equal(exif.exposure_time, '1/250s');
    assert.equal(exif.iso, 'ISO 400');
    assert.equal(exif.focal_length, '35mm');
    assert.equal(exif.focal_length_35mm, '52mm');
    assert.equal(exif.datetime, '2024:03:01 10:30:00');
    assert.equal(exif.exposure_bias, '-0.3 EV');
    assert.equal(exif.flash_fired, false);
    assert.equal(exif.orientation, 1);
    assert.equal(exif.width, 320);
    assert.equal(exif.height, 240);
  });

  it('drops trailing .0 on aperture and whole-second exposures', async () => {
    const jpeg = makePhotoJpeg();
    // Rebuild with f/4 and 2s exposure via a custom block.
    const app1 = buildExifApp1(
      [{ tag: 0x010f, type: TYPES.ASCII, value: 'TestMake' }],
      [
        { tag: 0x829d, type: TYPES.RATIONAL, value: [4, 1] },
        { tag: 0x829a, type: TYPES.RATIONAL, value: [2, 1] },
        { tag: 0x920a, type: TYPES.RATIONAL, value: [500, 10] },
        { tag: 0x9204, type: TYPES.SRATIONAL, value: [0, 1] },
        { tag: 0x9209, type: TYPES.SHORT, value: 17 },
      ]
    );
    const buf = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
    const exif = await readExifFromMemory(buf);
    assert.equal(exif.f_number, 'f/4');
    assert.equal(exif.exposure_time, '2s');
    assert.equal(exif.focal_length, '50mm');
    assert.equal(exif.exposure_bias, '0 EV');
    assert.equal(exif.flash_fired, true);
  });

  it('keeps fractional focal lengths and positive EV sign', async () => {
    const jpeg = makePhotoJpeg();
    const app1 = buildExifApp1(
      [],
      [
        { tag: 0x920a, type: TYPES.RATIONAL, value: [355, 10] },
        { tag: 0x9204, type: TYPES.SRATIONAL, value: [2, 3] },
        { tag: 0x829a, type: TYPES.RATIONAL, value: [13, 10] },
      ]
    );
    const buf = Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
    const exif = await readExifFromMemory(buf);
    assert.equal(exif.focal_length, '35.5mm');
    assert.equal(exif.exposure_bias, '+0.7 EV');
    assert.equal(exif.exposure_time, '1.3s');
  });

  it('parses big-endian TIFF blocks', async () => {
    const exif = await readExifFromMemory(makePhotoJpeg({ be: true }));
    assert.equal(exif.model, 'NIKON D5600');
    assert.equal(exif.f_number, 'f/2.8');
    assert.equal(exif.exposure_time, '1/250s');
  });

  it('returns empty data for files without EXIF', async () => {
    const { createCanvas } = await import('@napi-rs/canvas');
    const c = createCanvas(8, 8);
    const exif = await readExifFromMemory(c.toBuffer('image/png'));
    assert.deepEqual(exif, {});
  });
});

describe('lens database resolution', () => {
  it('normalizes make names', () => {
    assert.equal(normalizeMake('NIKON CORPORATION'), 'nikon');
    assert.equal(normalizeMake('Canon Inc.'), 'canon');
    assert.equal(normalizeMake('SONY CORPORATION'), 'sony');
    assert.equal(normalizeMake('FUJIFILM Corporation'), 'fujifilm');
    assert.equal(normalizeMake('OM SYSTEM'), 'olympus');
  });

  it('builds spec keys like the Rust parser', () => {
    assert.equal(lensSpecKey('18-55mm f/3.5-5.6'), '18-55|3.5-5.6');
    assert.equal(lensSpecKey('50mm f/1.8'), '50|1.8');
    assert.equal(lensSpecKey('24-70mm f/2.8'), '24-70|2.8');
    assert.equal(lensSpecKey('18.0-140.0 mm f/3.5-5.6'), '18-140|3.5-5.6');
    assert.equal(lensSpecKey('no spec here'), null);
  });

  it('resolves a bare spec LensModel via XMP aux:Lens + database', async () => {
    const entry = (lensDb.lenses as { make: string; spec: string; name: string }[]).find(
      (e) => e.make === 'nikon' && e.spec === '18-55|3.5-5.6'
    );
    assert.ok(entry, 'fixture DB entry must exist');
    const exif = await readExifFromMemory(
      makePhotoJpeg({ lensModel: '18.0-55.0 mm f/3.5-5.6', xmpLens: '18-55mm f/3.5-5.6' })
    );
    assert.equal(exif.lens_model, entry!.name);
  });

  it('keeps readable lens names untouched', async () => {
    const exif = await readExifFromMemory(makePhotoJpeg());
    assert.equal(exif.lens_model, 'AF-P DX NIKKOR 18-55mm f/3.5-5.6G VR');
  });
});

describe('cleanString', () => {
  it('trims whitespace and surrounding quotes', () => {
    assert.equal(cleanString('  "NIKON"  '), 'NIKON');
    assert.equal(cleanString("'Canon'"), 'Canon');
    assert.equal(cleanString('  plain  '), 'plain');
  });
});

describe('file head fallback', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pm-exif-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('falls back to a full read when EXIF sits past the 512KB head', async () => {
    const file = path.join(dir, 'late.jpg');
    writeFileSync(file, makePhotoJpeg({ lateExif: true }));
    const exif = await readExifFromFile(file);
    assert.equal(exif.model, 'NIKON D5600');
    assert.equal(exif.f_number, 'f/2.8');
  });
});
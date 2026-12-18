import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { buildOutputName, resolveUniqueOutputPath } from '../src/naming';

const photo = {
  filename: 'DSC_0427.jpg',
  exif: {
    make: 'NIKON CORPORATION',
    model: 'NIKON D5600',
    lens_model: 'AF-P DX NIKKOR 18-55mm f/3.5-5.6G VR',
    datetime: '2024:03:01 10:30:00',
    width: 6000,
    height: 4000,
  },
};

describe('output naming (parity with ExportManager)', () => {
  it('applies the default template', () => {
    assert.equal(buildOutputName(photo, 0, '', 'jpeg'), 'DSC_0427_framed.jpg');
  });

  it('substitutes all variables', () => {
    const name = buildOutputName(photo, 2, '{filename}_{make}_{model}_{date}_{index}_{width}x{height}', 'png');
    assert.equal(name, 'DSC_0427_NIKON CORPORATION_NIKON D5600_2024-03-01_10-30-00_3_6000x4000.png');
  });

  it('sanitizes path-hostile characters', () => {
    const name = buildOutputName({ filename: 'a.jpg', exif: { model: 'X/Y:Z*?' } }, 0, '{model}', 'jpeg');
    assert.equal(name, 'X_Y_Z__.jpg');
  });

  it('falls back when the template renders empty', () => {
    assert.equal(buildOutputName({ filename: 'a.jpg', exif: {} }, 0, '{model}', 'webp'), 'a_framed.webp');
  });

  it('ignores surrounding whitespace in the template (parity with ExportManager)', () => {
    assert.equal(buildOutputName(photo, 0, '   ', 'jpeg'), 'DSC_0427_framed.jpg');
    assert.equal(buildOutputName(photo, 0, '  {filename}_x  ', 'jpeg'), 'DSC_0427_x.jpg');
  });
});

describe('unique output paths', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pm-naming-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('appends (1), (2), ... before the extension', () => {
    assert.equal(resolveUniqueOutputPath(dir, 'x.jpg'), path.join(dir, 'x.jpg'));
    writeFileSync(path.join(dir, 'x.jpg'), 'a');
    assert.equal(resolveUniqueOutputPath(dir, 'x.jpg'), path.join(dir, 'x(1).jpg'));
    writeFileSync(path.join(dir, 'x(1).jpg'), 'a');
    assert.equal(resolveUniqueOutputPath(dir, 'x.jpg'), path.join(dir, 'x(2).jpg'));
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_FRAME_CONFIG } from '../../src/types';
import { ConfigError, parseSetArg, resolveFrameConfig, validateExportSettings, validatePartial } from '../src/config';

describe('config resolution', () => {
  it('starts from the GUI defaults', () => {
    const config = resolveFrameConfig({});
    assert.deepEqual(config, DEFAULT_FRAME_CONFIG);
  });

  it('merges file < --set < flags in order', () => {
    const config = resolveFrameConfig({
      filePartial: { template: 'border', paddingPercent: 6, customNote: 'file' },
      sets: [
        ['paddingPercent', 8],
        ['customNote', 'set'],
      ],
      flags: { customNote: 'flag' },
    });
    assert.equal(config.template, 'border');
    assert.equal(config.paddingPercent, 8);
    assert.equal(config.customNote, 'flag');
  });

  it('rejects unknown keys with the valid key list', () => {
    assert.throws(() => validatePartial({ notAKey: 1 }, 'test'), (err: Error) => {
      assert.ok(err instanceof ConfigError);
      assert.match(err.message, /Unknown config key "notAKey"/);
      assert.match(err.message, /template/);
      return true;
    });
  });

  it('validates templates including legacy aliases', () => {
    assert.equal(resolveFrameConfig({ sets: [['template', 'viewfinder']] }).template, 'viewfinder');
    assert.equal(resolveFrameConfig({ sets: [['template', 'contact_sheet']] }).template, 'contact_sheet');
    assert.throws(() => resolveFrameConfig({ sets: [['template', 'nope']] }), ConfigError);
  });

  it('validates enums and numeric ranges', () => {
    assert.throws(() => resolveFrameConfig({ sets: [['backgroundType', 'neon']] }), ConfigError);
    assert.throws(() => resolveFrameConfig({ sets: [['paddingPercent', 99]] }), /out of range/);
    assert.throws(() => resolveFrameConfig({ sets: [['fontWeight', 'heavy']] }), ConfigError);
    assert.equal(resolveFrameConfig({ sets: [['showDate', 'false']] }).showDate, false);
    assert.equal(resolveFrameConfig({ sets: [['fontSizeScale', '1.2']] }).fontSizeScale, 1.2);
  });
});

describe('--set parsing', () => {
  it('parses JSON values and falls back to text', () => {
    assert.deepEqual(parseSetArg('paddingPercent=6'), ['paddingPercent', 6]);
    assert.deepEqual(parseSetArg('showLogo=false'), ['showLogo', false]);
    assert.deepEqual(parseSetArg('customNote=Hello World'), ['customNote', 'Hello World']);
    assert.deepEqual(parseSetArg('customNote={"a":1}'), ['customNote', { a: 1 }]);
    assert.throws(() => parseSetArg('noequals'), ConfigError);
    assert.throws(() => parseSetArg('=value'), ConfigError);
  });
});

describe('export settings', () => {
  it('defaults match the GUI store (jpeg, quality 100)', () => {
    const s = validateExportSettings({});
    assert.equal(s.format, 'jpeg');
    assert.equal(s.quality, 100);
    assert.equal(s.filenameTemplate, '{filename}_framed');
  });

  it('ignores explicit undefined overrides', () => {
    const s = validateExportSettings({ format: undefined, quality: undefined, filenameTemplate: undefined });
    assert.equal(s.quality, 100);
    assert.equal(s.format, 'jpeg');
  });

  it('rejects bad formats and qualities', () => {
    assert.throws(() => validateExportSettings({ format: 'tiff' as never }), ConfigError);
    assert.throws(() => validateExportSettings({ quality: 101 }), ConfigError);
    assert.throws(() => validateExportSettings({ quality: NaN }), ConfigError);
  });
});
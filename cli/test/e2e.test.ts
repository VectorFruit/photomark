/**
 * End-to-end: spawn the real CLI (built bundle when present, tsx source
 * otherwise) against synthetic photos and assert on-disk results.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { loadImage } from '@napi-rs/canvas';
import { DEFAULT_FRAME_CONFIG } from '../../src/types';
import { readExifFromMemory } from '../src/exif';
import { makePhotoJpeg } from './fixtures';

const CLI_DIR = path.resolve(__dirname, '..');
const DIST = path.join(CLI_DIR, 'dist', 'photomark.cjs');

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const entry = existsSync(DIST) ? [DIST] : ['--import', 'tsx', path.join(CLI_DIR, 'src', 'index.ts')];
  const r = spawnSync(process.execPath, [...entry, ...args], {
    cwd: CLI_DIR,
    encoding: 'utf8',
    timeout: 180000,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

const work = mkdtempSync(path.join(tmpdir(), 'pm-e2e-'));
after(() => rmSync(work, { recursive: true, force: true }));

const photosDir = path.join(work, 'photos');
mkdirSync(photosDir);
writeFileSync(path.join(photosDir, 'a.jpg'), makePhotoJpeg());
writeFileSync(path.join(photosDir, 'b.jpg'), makePhotoJpeg({ width: 240, height: 320, orientation: 6 }));
writeFileSync(path.join(photosDir, 'c.png'), makePhotoJpeg({ model: 'Canon EOS R5', make: 'Canon Inc.' }));

describe('render', () => {
  it('renders a single photo to an explicit file with EXIF preserved', async () => {
    const out = path.join(work, 'single.jpg');
    const r = runCli(['render', path.join(photosDir, 'a.jpg'), '-o', out, '--json', '--quiet']);
    assert.equal(r.status, 0, r.stderr);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.ok, true);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.results[0].output, out);
    assert.ok(summary.results[0].width >= 320);
    const bytes = readFileSync(out);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
    const exif = await readExifFromMemory(bytes);
    assert.equal(exif.model, 'NIKON D5600');
    assert.equal(exif.orientation, 1);
  });

  it('batch-renders a directory with unique names and per-photo isolation', () => {
    const outDir = path.join(work, 'batch');
    const r = runCli(['render', photosDir, '-o', outDir, '--json', '--quiet']);
    assert.equal(r.status, 0, r.stderr);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.total, 3);
    assert.equal(summary.succeeded, 3);
    assert.equal(readdirSync(outDir).length, 3);
    // Second run must not clobber: (1) suffixes appear.
    const r2 = runCli(['render', photosDir, '-o', outDir, '--json', '--quiet']);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(readdirSync(outDir).length, 6);
    assert.ok(readdirSync(outDir).some((n) => n.includes('(1)')));
    // --overwrite keeps the count stable.
    const r3 = runCli(['render', photosDir, '-o', outDir, '--overwrite', '--json', '--quiet']);
    assert.equal(r3.status, 0, r3.stderr);
    assert.equal(readdirSync(outDir).length, 6);
  });

  it('applies EXIF orientation to pixels and normalizes the tag', async () => {
    const out = path.join(work, 'portrait.jpg');
    // b.jpg stores 240x320 pixels with orientation 6 -> upright 320x240.
    const r = runCli(['render', path.join(photosDir, 'b.jpg'), '-o', out, '-t', 'minimal_badge', '--quiet']);
    assert.equal(r.status, 0, r.stderr);
    const img = await loadImage(readFileSync(out));
    assert.equal(img.width, 320);
    assert.equal(img.height, 240);
    const exif = await readExifFromMemory(readFileSync(out));
    assert.equal(exif.orientation, 1);
  });

  it('honors png and webp output formats', () => {
    const png = path.join(work, 'out.png');
    const webp = path.join(work, 'out.webp');
    assert.equal(runCli(['render', path.join(photosDir, 'a.jpg'), '-o', png, '-f', 'png', '--quiet']).status, 0);
    assert.equal(runCli(['render', path.join(photosDir, 'a.jpg'), '-o', webp, '-f', 'webp', '-q', '80', '--quiet']).status, 0);
    const pb = readFileSync(png);
    assert.deepEqual([...pb.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
    const wb = readFileSync(webp);
    assert.equal(wb.subarray(0, 4).toString('latin1'), 'RIFF');
    assert.equal(wb.subarray(8, 12).toString('latin1'), 'WEBP');
  });

  it('dry-run plans without writing', () => {
    const outDir = path.join(work, 'dry');
    const r = runCli(['render', photosDir, '-o', outDir, '--dry-run', '--json', '--quiet']);
    assert.equal(r.status, 0, r.stderr);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.succeeded, 3);
    assert.ok(!existsSync(outDir));
  });

  it('continues past a corrupt photo and exits 1', () => {
    const dir = path.join(work, 'mixed');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'good.jpg'), makePhotoJpeg());
    writeFileSync(path.join(dir, 'bad.jpg'), Buffer.from('this is not a jpeg'));
    const outDir = path.join(work, 'mixed-out');
    const r = runCli(['render', dir, '-o', outDir, '--json', '--quiet']);
    assert.equal(r.status, 1);
    const summary = JSON.parse(r.stdout);
    assert.equal(summary.succeeded, 1);
    assert.equal(summary.failed, 1);
    assert.ok(summary.results.find((x: { error?: string }) => x.error));
    assert.equal(readdirSync(outDir).length, 1);
  });

  it('resolves config file < --set < flags and prints the result', () => {
    const cfg = path.join(work, 'preset.json');
    writeFileSync(cfg, JSON.stringify({ template: 'border', paddingPercent: 6, customNote: 'from-file' }));
    const r = runCli([
      'render', path.join(photosDir, 'a.jpg'),
      '-o', path.join(work, 'cfg.jpg'),
      '-c', cfg,
      '--set', 'paddingPercent=9',
      '--set', 'customNote=from-set',
      '--note', 'from-flag',
      '--print-config', '--dry-run', '--quiet',
    ]);
    assert.equal(r.status, 0, r.stderr);
    const printed = JSON.parse(r.stderr);
    assert.equal(printed.frame.template, 'border');
    assert.equal(printed.frame.paddingPercent, 9);
    assert.equal(printed.frame.customNote, 'from-flag');
  });

  it('rejects bad usage with exit code 2', () => {
    assert.equal(runCli(['render', path.join(photosDir, 'a.jpg'), '-t', 'nope', '--quiet']).status, 2);
    assert.equal(runCli(['render', path.join(photosDir, 'a.jpg'), '--set', 'bogusKey=1', '--quiet']).status, 2);
    assert.equal(runCli(['render', path.join(work, 'missing.jpg'), '--quiet']).status, 2);
    assert.equal(runCli(['render']).status, 2);
    const existing = path.join(work, 'single.jpg');
    assert.equal(runCli(['render', path.join(photosDir, 'a.jpg'), '-o', existing, '--quiet']).status, 2);
  });
});

describe('info / templates / config', () => {
  it('info emits parseable EXIF JSON', () => {
    const r = runCli(['info', path.join(photosDir, 'a.jpg')]);
    assert.equal(r.status, 0, r.stderr);
    const entries = JSON.parse(r.stdout);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].exif.model, 'NIKON D5600');
    assert.equal(entries[0].width, 320);
  });

  it('templates lists all 12 ids', () => {
    const r = runCli(['templates', '--json']);
    assert.equal(r.status, 0);
    const data = JSON.parse(r.stdout);
    assert.equal(data.templates.length, 12);
    assert.ok(data.templates.some((t: { id: string }) => t.id === 'viewfinder'));
  });

  it('config prints the GUI defaults', () => {
    const r = runCli(['config']);
    assert.equal(r.status, 0);
    assert.deepEqual(JSON.parse(r.stdout), DEFAULT_FRAME_CONFIG);
  });

  it('help and version work', () => {
    assert.equal(runCli(['--version']).status, 0);
    assert.match(runCli(['--version']).stdout, /experimental/);
    assert.equal(runCli(['help']).status, 0);
    assert.match(runCli(['help']).stdout, /EXPERIMENTAL/);
  });
});
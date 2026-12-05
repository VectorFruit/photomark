import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractJpegMetadataChunks,
  injectMetadataChunks,
  normalizeMetadataChunk,
  preserveJpegMetadata,
  setTiffOrientationToNormal,
} from '../src/jpegMetadata';
import { buildExifApp1, makePhotoJpeg, TYPES } from './fixtures';

function readOrientation(seg: Buffer): number {
  const segLen = (seg[2] << 8) | seg[3];
  const payload = seg.subarray(4, 2 + segLen);
  assert.equal(payload.subarray(0, 6).toString('latin1'), 'Exif\0\0');
  const tiff = payload.subarray(6);
  const be = tiff.subarray(0, 2).toString('latin1') === 'MM';
  const r16 = (o: number) => (be ? tiff.readUInt16BE(o) : tiff.readUInt16LE(o));
  const r32 = (o: number) => (be ? tiff.readUInt32BE(o) : tiff.readUInt32LE(o));
  const ifd0 = r32(4);
  const count = r16(ifd0);
  for (let i = 0; i < count; i++) {
    const e = ifd0 + 2 + i * 12;
    if (r16(e) === 0x0112) {
      assert.equal(r16(e + 2), 3);
      return r16(e + 8);
    }
  }
  throw new Error('Orientation tag not found');
}

describe('JPEG metadata preservation (parity with image_engine.rs)', () => {
  it('extracts APP1/APP2/APP13 and skips others', () => {
    const mock = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      Buffer.from([0xff, 0xe1, 0x00, 0x06]), Buffer.from('Exif'),
      Buffer.from([0xff, 0xe2, 0x00, 0x05]), Buffer.from('ICC'),
      Buffer.from([0xff, 0xed, 0x00, 0x05]), Buffer.from('IPTC'),
      Buffer.from([0xff, 0xe0, 0x00, 0x04]), Buffer.from('JF'),
      Buffer.from([0xff, 0xda, 0x00, 0x02]),
    ]);
    const chunks = extractJpegMetadataChunks(mock);
    assert.equal(chunks.length, 3);
    assert.equal(chunks[0][1], 0xe1);
    assert.equal(chunks[1][1], 0xe2);
    assert.equal(chunks[2][1], 0xed);
  });

  it('injects after SOI, or after a leading APP0', () => {
    const chunk = Buffer.from([0xff, 0xe1, 0x00, 0x04, 0x01, 0x02]);
    const target = Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]);
    const injected = injectMetadataChunks(target, [chunk]);
    assert.deepEqual([...injected.subarray(2, 4)], [0xff, 0xe1]);
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]);
    const withApp0 = Buffer.concat([Buffer.from([0xff, 0xd8]), app0, target.subarray(2)]);
    const injected2 = injectMetadataChunks(withApp0, [chunk]);
    assert.deepEqual([...injected2.subarray(2, 4)], [0xff, 0xe0]);
    assert.deepEqual([...injected2.subarray(8, 10)], [0xff, 0xe1]);
  });

  it('normalizes orientation to 1 in both endiannesses, changing nothing else', () => {
    for (const be of [false, true]) {
      for (const original of [3, 6, 8]) {
        const seg = buildExifApp1(
          [
            { tag: 0x0112, type: TYPES.SHORT, value: original },
            { tag: 0x010f, type: TYPES.ASCII, value: 'NIKON\0' },
          ],
          [],
          be
        );
        const normalized = normalizeMetadataChunk(seg);
        assert.equal(normalized.length, seg.length);
        const diffs = [...normalized].map((b, i) => (b === seg[i] ? -1 : i)).filter((i) => i >= 0);
        assert.equal(diffs.length, 1, `only orientation may change (be=${be}, o=${original})`);
        assert.equal(readOrientation(normalized), 1);
      }
    }
  });

  it('leaves orientation=1, XMP and non-EXIF segments untouched', () => {
    const seg = buildExifApp1([{ tag: 0x0112, type: TYPES.SHORT, value: 1 }], []);
    assert.deepEqual(normalizeMetadataChunk(seg), seg);
    const xmpPayload = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>orientation=6</x:xmpmeta>', 'latin1');
    const xmpSeg = Buffer.concat([Buffer.from([0xff, 0xe1]), (() => { const b = Buffer.alloc(2); b.writeUInt16BE(xmpPayload.length + 2, 0); return b; })(), xmpPayload]);
    assert.deepEqual(normalizeMetadataChunk(xmpSeg), xmpSeg);
    const icc = Buffer.from([0xff, 0xe2, 0x00, 0x05, 0x49, 0x43, 0x43]);
    assert.deepEqual(normalizeMetadataChunk(icc), icc);
  });

  it('rejects malformed TIFF blocks', () => {
    assert.equal(setTiffOrientationToNormal(Buffer.alloc(4)), null);
    assert.equal(setTiffOrientationToNormal(Buffer.from('NOTTIFF!')), null);
  });

  it('preserves source EXIF in rendered JPEG output with orientation 1', () => {
    const source = makePhotoJpeg({ orientation: 6 });
    const rendered = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xda, 0x00, 0x02, 0x00, 0x01])]);
    const out = preserveJpegMetadata(rendered, 'jpeg', source);
    const chunks = extractJpegMetadataChunks(out);
    // The fixture JPEG carries EXIF APP1 plus an encoder ICC APP2 — both
    // must survive, and only the EXIF orientation may be rewritten.
    assert.equal(chunks.length, 2);
    const exifChunk = chunks.find((c) => c[1] === 0xe1)!;
    const iccChunk = chunks.find((c) => c[1] === 0xe2)!;
    assert.equal(readOrientation(exifChunk), 1);
    const srcIcc = extractJpegMetadataChunks(source).find((c) => c[1] === 0xe2)!;
    assert.deepEqual(iccChunk, srcIcc);
    // Non-JPEG output passes through untouched.
    assert.deepEqual(preserveJpegMetadata(rendered, 'png', source), rendered);
  });
});
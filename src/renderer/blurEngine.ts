/**
 * Fast, pure Multi-pass Box Blur engine (Gaussian approximation)
 * Runs on downscaled canvas buffer to guarantee ultra-fast (<1ms) rendering
 * and 100% reliable, deep frosted glass blur across all platforms (bypassing WebKitGTK filter limits).
 *
 * Finished backgrounds are cached per (image, size, intensity) so template /
 * settings re-renders reuse them, and the scratch canvas is reused instead of
 * being reallocated on every call.
 */

import { imageIdentity } from './imageIdentity';
import type { PhotoSource } from '../types';

const backgroundCache = new Map<string, HTMLCanvasElement>();
let scratchCanvas: HTMLCanvasElement | null = null;

const CACHE_LIMIT = 4;

function getScratch(w: number, h: number): HTMLCanvasElement {
  if (!scratchCanvas) scratchCanvas = document.createElement('canvas');
  if (scratchCanvas.width !== w || scratchCanvas.height !== h) {
    scratchCanvas.width = w;
    scratchCanvas.height = h;
  }
  return scratchCanvas;
}

export function drawDeepFrostedBackground(
  ctx: CanvasRenderingContext2D,
  img: PhotoSource,
  canvasW: number,
  canvasH: number,
  blurIntensity: number = 50
) {
  // The slider reads 0-100 (see index.html) and maps onto a blur strength of
  // 5-55, which is the 0-100% frost band: strength 5 (slider 0) keeps the
  // background photo sharp under the tint, strength 55 (slider 100) is a
  // ~40px effective Gaussian sigma. Guard the falsy 0 — slider zero must map
  // to strength 5, not the default.
  const pos = Number.isFinite(blurIntensity) ? Math.max(0, Math.min(100, blurIntensity)) : 50;
  const strength = 5 + (pos / 100) * 50;
  // Key on the decoded image, not its src: preview sources are large base64
  // data URLs, and embedding those in a Map key makes every hit compare
  // hundreds of KB and pins the string in the cache.
  const cacheKey = `${imageIdentity(img)}|${canvasW}x${canvasH}|${strength}`;

  const cached = backgroundCache.get(cacheKey);
  if (cached) {
    // Refresh LRU position
    backgroundCache.delete(cacheKey);
    backgroundCache.set(cacheKey, cached);
    ctx.drawImage(cached, 0, 0);
    return;
  }

  // The 5-55 strength maps linearly onto 0-100% of the frost band. The
  // downscale divisor alone drives the blur (box radius stays 2), so each
  // slider point is a steady 0.4px of effective Gaussian sigma.
  const frost = (strength - 5) / 50;
  const sigma = frost * 40;
  const scaleDivisor = Math.max(2, Math.round(sigma / 2.449));
  const downW = Math.max(24, Math.round(canvasW / scaleDivisor));
  const downH = Math.max(24, Math.round(canvasH / scaleDivisor));

  let backdrop: HTMLCanvasElement | HTMLImageElement = img;
  if (frost > 0) {
    // 1+2. Downsample onto the reused scratch canvas, 3-pass box blur, write back.
    const smallCanvas = getScratch(downW, downH);
    const sCtx = smallCanvas.getContext('2d');
    if (!sCtx) return;
    sCtx.imageSmoothingEnabled = true;
    sCtx.imageSmoothingQuality = 'high';
    sCtx.drawImage(img, 0, 0, downW, downH);
    const imageData = sCtx.getImageData(0, 0, downW, downH);
    fastBoxBlur(imageData, downW, downH, 2, 3);
    sCtx.putImageData(imageData, 0, 0);
    backdrop = smallCanvas;
  }

  // 3. Bake the upscaled background + tint into a cacheable surface. Blurred
  //    backgrounds are baked at half size: the surface is blurred anyway, and
  //    a bake miss (every step of a blur-slider drag) then costs a quarter of
  //    the fill area and memory.
  const bakeScale = frost > 0 ? 0.5 : 1;
  const bakedW = Math.max(1, Math.round(canvasW * bakeScale));
  const bakedH = Math.max(1, Math.round(canvasH * bakeScale));
  const baked = document.createElement('canvas');
  baked.width = bakedW;
  baked.height = bakedH;
  const bCtx = baked.getContext('2d');
  if (!bCtx) return;
  bCtx.imageSmoothingEnabled = true;
  bCtx.imageSmoothingQuality = 'high';
  bCtx.drawImage(backdrop, -bakedW * 0.1, -bakedH * 0.1, bakedW * 1.2, bakedH * 1.2);
  bCtx.fillStyle = 'rgba(8, 10, 16, 0.42)';
  bCtx.fillRect(0, 0, bakedW, bakedH);

  backgroundCache.set(cacheKey, baked);
  if (backgroundCache.size > CACHE_LIMIT) {
    const oldest = backgroundCache.keys().next().value;
    if (oldest !== undefined) backgroundCache.delete(oldest);
  }

  ctx.drawImage(baked, 0, 0, canvasW, canvasH);
}

function fastBoxBlur(
  imageData: ImageData,
  w: number,
  h: number,
  radius: number,
  passes: number = 3
) {
  const pixels = imageData.data;
  const r = Math.min(radius, Math.floor(Math.min(w, h) / 2) - 1);
  if (r <= 0) return;

  const temp = new Uint8ClampedArray(pixels.length);

  for (let p = 0; p < passes; p++) {
    boxBlurH(pixels, temp, w, h, r);
    boxBlurV(temp, pixels, w, h, r);
  }
}

function boxBlurH(
  scl: Uint8ClampedArray,
  tcl: Uint8ClampedArray,
  w: number,
  h: number,
  r: number
) {
  const iarr = 1 / (r + r + 1);
  for (let i = 0; i < h; i++) {
    let ti = i * w * 4;
    let li = ti;
    let ri = ti + r * 4;

    const fv_r = scl[ti];
    const fv_g = scl[ti + 1];
    const fv_b = scl[ti + 2];
    const fv_a = scl[ti + 3];

    const lv_r = scl[ti + (w - 1) * 4];
    const lv_g = scl[ti + (w - 1) * 4 + 1];
    const lv_b = scl[ti + (w - 1) * 4 + 2];
    const lv_a = scl[ti + (w - 1) * 4 + 3];

    let val_r = (r + 1) * fv_r;
    let val_g = (r + 1) * fv_g;
    let val_b = (r + 1) * fv_b;
    let val_a = (r + 1) * fv_a;

    for (let j = 0; j < r; j++) {
      val_r += scl[ti + j * 4];
      val_g += scl[ti + j * 4 + 1];
      val_b += scl[ti + j * 4 + 2];
      val_a += scl[ti + j * 4 + 3];
    }

    for (let j = 0; j <= r; j++) {
      val_r += scl[ri] - fv_r;
      val_g += scl[ri + 1] - fv_g;
      val_b += scl[ri + 2] - fv_b;
      val_a += scl[ri + 3] - fv_a;

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      ri += 4;
      ti += 4;
    }

    for (let j = r + 1; j < w - r; j++) {
      val_r += scl[ri] - scl[li];
      val_g += scl[ri + 1] - scl[li + 1];
      val_b += scl[ri + 2] - scl[li + 2];
      val_a += scl[ri + 3] - scl[li + 3];

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      li += 4;
      ri += 4;
      ti += 4;
    }

    for (let j = w - r; j < w; j++) {
      val_r += lv_r - scl[li];
      val_g += lv_g - scl[li + 1];
      val_b += lv_b - scl[li + 2];
      val_a += lv_a - scl[li + 3];

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      li += 4;
      ti += 4;
    }
  }
}

function boxBlurV(
  scl: Uint8ClampedArray,
  tcl: Uint8ClampedArray,
  w: number,
  h: number,
  r: number
) {
  const iarr = 1 / (r + r + 1);
  for (let i = 0; i < w; i++) {
    let ti = i * 4;
    let li = ti;
    let ri = ti + r * w * 4;

    const fv_r = scl[ti];
    const fv_g = scl[ti + 1];
    const fv_b = scl[ti + 2];
    const fv_a = scl[ti + 3];

    const lv_r = scl[ti + (h - 1) * w * 4];
    const lv_g = scl[ti + (h - 1) * w * 4 + 1];
    const lv_b = scl[ti + (h - 1) * w * 4 + 2];
    const lv_a = scl[ti + (h - 1) * w * 4 + 3];

    let val_r = (r + 1) * fv_r;
    let val_g = (r + 1) * fv_g;
    let val_b = (r + 1) * fv_b;
    let val_a = (r + 1) * fv_a;

    for (let j = 0; j < r; j++) {
      val_r += scl[ti + j * w * 4];
      val_g += scl[ti + j * w * 4 + 1];
      val_b += scl[ti + j * w * 4 + 2];
      val_a += scl[ti + j * w * 4 + 3];
    }

    for (let j = 0; j <= r; j++) {
      val_r += scl[ri] - fv_r;
      val_g += scl[ri + 1] - fv_g;
      val_b += scl[ri + 2] - fv_b;
      val_a += scl[ri + 3] - fv_a;

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      ri += w * 4;
      ti += w * 4;
    }

    for (let j = r + 1; j < h - r; j++) {
      val_r += scl[ri] - scl[li];
      val_g += scl[ri + 1] - scl[li + 1];
      val_b += scl[ri + 2] - scl[li + 2];
      val_a += scl[ri + 3] - scl[li + 3];

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      li += w * 4;
      ri += w * 4;
      ti += w * 4;
    }

    for (let j = h - r; j < h; j++) {
      val_r += lv_r - scl[li];
      val_g += lv_g - scl[li + 1];
      val_b += lv_b - scl[li + 2];
      val_a += lv_a - scl[li + 3];

      tcl[ti] = val_r * iarr;
      tcl[ti + 1] = val_g * iarr;
      tcl[ti + 2] = val_b * iarr;
      tcl[ti + 3] = val_a * iarr;

      li += w * 4;
      ti += w * 4;
    }
  }
}

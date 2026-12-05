/**
 * Minimal browser-global shims so the GUI's canvas renderer runs headless.
 * Only what the renderer actually touches is provided:
 *  - document.createElement('canvas')  -> @napi-rs/canvas surface
 *  - document.fonts.load               -> no-op (fonts pre-registered)
 *  - Image                             -> native canvas Image + URL resolution
 *  - URL.createObjectURL/revoke        -> in-process Blob registry
 *  - localStorage / navigator          -> in-memory storage, fixed language
 */
import { createCanvas, Image as NapiImage, Path2D as NapiPath2D } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { resolveAssetPath } from './assets';

const blobRegistry = new Map<string, Blob>();
let blobCounter = 0;

const nativeSrc = Object.getOwnPropertyDescriptor(NapiImage.prototype, 'src')!;

/**
 * Image shim: accepts the same sources the renderer uses — data URLs,
 * blob URLs (Nikon model marks) and root-relative asset paths (brand
 * logos) — and feeds decoded bytes to the native Image. Buffer sources
 * decode synchronously and fire onload exactly once, matching browser
 * ordering closely enough for the renderer's promise wrappers.
 */
class CliImage extends NapiImage {
  crossOrigin: string | null = null;
}

// Installed via defineProperty (not a class accessor) because the native
// base declares `src` as a plain property; the interception logic is the same.
Object.defineProperty(CliImage.prototype, 'src', {
  configurable: true,
  get(this: CliImage): unknown {
    return nativeSrc.get!.call(this);
  },
  set(this: CliImage, value: unknown) {
    const fail = (err: unknown) => {
      queueMicrotask(() => this.onerror?.(err as unknown as Event));
    };
    try {
      if (typeof value !== 'string') {
        nativeSrc.set!.call(this, value);
        return;
      }
      if (value.startsWith('data:')) {
        const comma = value.indexOf(',');
        const meta = value.slice(0, comma);
        const payload = value.slice(comma + 1);
        const buf = meta.includes(';base64')
          ? Buffer.from(payload, 'base64')
          : Buffer.from(decodeURIComponent(payload), 'utf8');
        nativeSrc.set!.call(this, buf);
        return;
      }
      if (value.startsWith('blob:')) {
        const blob = blobRegistry.get(value);
        if (!blob) {
          fail(new Error(`Unknown blob URL: ${value}`));
          return;
        }
        blob
          .arrayBuffer()
          .then((ab) => nativeSrc.set!.call(this, Buffer.from(ab)))
          .catch(fail);
        return;
      }
      if (/^https?:/.test(value)) {
        fail(new Error('The CLI is offline; remote image URLs are not supported'));
        return;
      }
      const file = value.startsWith('/') ? resolveAssetPath(value) : value;
      nativeSrc.set!.call(this, readFileSync(file));
    } catch (err) {
      fail(err);
    }
  },
});

const storage = new Map<string, string>();
const localStorageShim = {
  getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
  setItem: (k: string, v: string) => void storage.set(k, String(v)),
  removeItem: (k: string) => void storage.delete(k),
  clear: () => storage.clear(),
  key: (i: number) => Array.from(storage.keys())[i] ?? null,
  get length() {
    return storage.size;
  },
};

const documentShim = {
  createElement(tagName: string) {
    if (tagName === 'canvas') return createCanvas(1, 1);
    throw new Error(`CLI DOM shim: unsupported element <${tagName}>`);
  },
  // Fonts are registered up-front via GlobalFonts (see fonts.ts), so the
  // renderer's webfont-loading handshake can resolve immediately.
  fonts: {
    load: async () => [] as unknown[],
    ready: Promise.resolve(),
  },
};

let installed = false;

export function installDomShims(): void {
  if (installed) return;
  installed = true;
  const g = globalThis as Record<string, unknown>;
  g.document = documentShim;
  g.Image = CliImage;
  g.Path2D = NapiPath2D;
  g.localStorage = localStorageShim;
  // Node >= 21 exposes a getter-only navigator; redefine it so the
  // renderer's language fallback stays deterministic.
  Object.defineProperty(globalThis, 'navigator', {
    value: { language: 'zh-CN' },
    configurable: true,
    writable: true,
  });
  const URLCtor = g.URL as unknown as Record<string, unknown>;
  URLCtor.createObjectURL = (blob: Blob) => {
    const url = `blob:photomark-cli:${++blobCounter}`;
    blobRegistry.set(url, blob);
    return url;
  };
  URLCtor.revokeObjectURL = (url: string) => {
    blobRegistry.delete(url);
  };
}

/** Pin the watermark language (affects e.g. the 等效/equiv. focal label). */
export function setCliLang(lang: 'zh' | 'en'): void {
  localStorageShim.setItem('photomark_lang', lang);
}
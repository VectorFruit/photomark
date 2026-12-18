import { store } from '../state/store';
import { renderPhotoFrame } from '../renderer/canvasRenderer';
import { thumbnailSrc, isTauri, type PhotoItem, type PhotoSource } from '../types';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';

/** Longest edge (px) a sharp preview source is ever scaled to. */
const MAX_SHARP_EDGE = 1600;
/** Sharp sources kept in memory (each is at most ~1600×1067×4 bytes). */
const SHARP_CACHE_LIMIT = 6;
/** Formats the webview can decode straight from disk through the asset protocol. */
const WEBVIEW_DECODABLE = ['jpg', 'jpeg', 'png', 'webp'];
/** Largest file the Rust decode fallback is asked to read for a preview. */
const RUST_FALLBACK_MAX_BYTES = 64 * 1024 * 1024;

export class ViewportController {
  private previewCanvas: HTMLCanvasElement;
  private canvasContainer: HTMLDivElement;
  private viewportEl: HTMLDivElement | null;
  private fitEl: HTMLElement | null;
  private zoomLevelEl: HTMLSpanElement | null;
  private compareBtn: HTMLButtonElement | null;
  private onError: (msg: string) => void;

  public currentZoom = 1.0;
  public panX = 0;
  public panY = 0;
  public isPanning = false;
  private panStartX = 0;
  private panStartY = 0;
  private isComparing = false;
  /**
   * Monotonic compare generation. Bumped by every start/stop so a release
   * during the on-demand image load can cancel the pending paint instead of
   * leaving the preview stuck on the unframed original.
   */
  private compareSeq = 0;

  private previewImageCache: Map<string, HTMLImageElement> = new Map();
  /**
   * Downscaled originals. The stage is far larger than the 512px thumbnail,
   * so the preview is painted from the thumbnail first (instant) and
   * repainted from a source matched to the stage as soon as it is decoded.
   */
  private sharpCache: Map<string, { canvas: HTMLCanvasElement; longEdge: number }> = new Map();
  private sharpPending: Map<string, Promise<void>> = new Map();
  private sharpFailed: Set<string> = new Set();
  private sharpDisabled = false;
  private slowSharpRenders = 0;
  /** Photo object currently shown; reordering doesn't change it, selection does. */
  private activePhotoRef: PhotoItem | null = null;

  private renderTimer: any = null;
  /**
   * Monotonic render generation. Every render pass captures the current token
   * and aborts after each await if a newer pass has started, so a slow render
   * can never paint stale state over a newer one.
   */
  private renderToken = 0;
  /**
   * Composited-frame cache: the last rendered offscreen frame keyed by
   * photo + full config + source. Store actions emit render_needed even when
   * nothing visible changed (photos_changed + render_needed back-to-back,
   * override toggles, ...), and a cache hit skips the whole renderPhotoFrame
   * pipeline.
   */
  private lastFrameKey = '';
  private lastFrameCanvas: HTMLCanvasElement | null = null;
  /**
   * Double-buffered offscreen frames. Re-using two canvases (never the one
   * lastFrameCanvas points at) avoids both a fresh backing-store allocation per
   * render and rendering into the frame the cache-hit path may still blit.
   */
  private frameBuffers: [HTMLCanvasElement, HTMLCanvasElement] = [
    document.createElement('canvas'),
    document.createElement('canvas'),
  ];

  constructor(onError?: (msg: string) => void) {
    this.previewCanvas = document.getElementById('preview-canvas') as HTMLCanvasElement;
    this.canvasContainer = document.getElementById('canvas-container') as HTMLDivElement;
    this.viewportEl = document.getElementById('viewport-area') as HTMLDivElement | null;
    this.fitEl = document.getElementById('stage-fit');
    this.zoomLevelEl = document.getElementById('zoom-level') as HTMLSpanElement | null;
    this.compareBtn = document.getElementById('btn-compare-original') as HTMLButtonElement | null;
    this.onError = onError ?? (() => {});

    this.bindEvents();
    // Switching photos is a fresh view: cancel hold-to-compare and return to
    // fit instead of carrying the previous photo's zoom/pan onto the next one.
    store.subscribe((e) => {
      if (e.type !== 'active_index_changed') return;
      const photo = store.getActivePhoto();
      // A drag-reorder can shift the active index while keeping the same
      // photo selected; that should not throw away the user's zoom.
      if (photo === this.activePhotoRef) return;
      this.activePhotoRef = photo;
      this.stopComparing();
      this.resetViewState();
    });
    window.addEventListener('resize', () => this.applyPreviewFit());
    // The fit box resizes whenever a panel slides in or out (inspector, focus
    // mode); observing it keeps the preview fitted through those transitions,
    // and a larger stage may call for a sharper source than the cached one.
    if (this.fitEl && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        this.applyPreviewFit();
        this.triggerRender();
      }).observe(this.fitEl);
    }
  }

  private bindEvents() {
    document.getElementById('btn-zoom-in')?.addEventListener('click', () => this.zoomStep(0.15));
    document.getElementById('btn-zoom-out')?.addEventListener('click', () => this.zoomStep(-0.15));
    document.getElementById('btn-zoom-fit')?.addEventListener('click', () => this.resetZoomAndPan());

    // Wheel zoom & pan
    this.viewportEl?.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const delta = e.deltaY < 0 ? 0.1 : -0.1;
        this.zoomStep(delta);
      } else if (this.currentZoom > 1.01) {
        this.panX -= e.deltaX;
        this.panY -= e.deltaY;
        this.applyTransform();
      }
    }, { passive: false });

    // Drag to pan
    this.viewportEl?.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target === this.compareBtn) return;
      if (this.currentZoom <= 1.01) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, a, input, select, textarea, label')) return;
      this.isPanning = true;
      this.panStartX = e.clientX - this.panX;
      this.panStartY = e.clientY - this.panY;
      this.viewportEl?.classList.add('is-panning');
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isPanning) return;
      this.panX = e.clientX - this.panStartX;
      this.panY = e.clientY - this.panStartY;
      this.applyTransform();
    });

    window.addEventListener('mouseup', () => {
      if (!this.isPanning) return;
      this.isPanning = false;
      this.viewportEl?.classList.remove('is-panning');
    });

    // Releasing the mouse outside the window (alt-tab, OS dialog) can swallow
    // mouseup; clear the drag/compare state on blur so it never stays stuck.
    window.addEventListener('blur', () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.viewportEl?.classList.remove('is-panning');
      }
      if (this.isComparing) this.stopComparing();
    });

    // Compare button
    if (this.compareBtn) {
      this.compareBtn.addEventListener('mousedown', () => void this.startComparing());
      this.compareBtn.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          void this.startComparing();
        }
      });
      this.compareBtn.addEventListener('keyup', (e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          this.stopComparing();
        }
      });
      window.addEventListener('mouseup', () => {
        if (this.isComparing) this.stopComparing();
      });
    }
  }

  public zoomStep(delta: number) {
    let next = Math.max(0.2, Math.min(4.0, this.currentZoom + delta));
    this.setZoom(next);
  }

  public setZoom(val: number) {
    this.currentZoom = val;
    if (this.currentZoom <= 1.01) {
      this.panX = 0;
      this.panY = 0;
    }
    this.applyTransform();
    if (this.zoomLevelEl) {
      this.zoomLevelEl.textContent = `${Math.round(this.currentZoom * 100)}%`;
    }
  }

  private resetViewState() {
    this.currentZoom = 1.0;
    this.panX = 0;
    this.panY = 0;
    if (this.zoomLevelEl) this.zoomLevelEl.textContent = '100%';
    this.applyTransform();
  }

  public resetZoomAndPan() {
    this.panX = 0;
    this.panY = 0;
    this.setZoom(1.0);
    this.applyPreviewFit();
  }

  public applyTransform() {
    if (this.currentZoom <= 1.01) {
      this.panX = 0;
      this.panY = 0;
    } else {
      this.clampPan();
    }
    this.viewportEl?.classList.toggle('is-zoomed', this.currentZoom > 1.01);
    this.canvasContainer.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.currentZoom})`;
  }

  /**
   * Keep a zoomed photo inside sensible bounds. Without this a single drag or
   * wheel tick at fit zoom could push the photo completely off the stage.
   */
  private clampPan() {
    const box = this.fitEl;
    const cw = this.previewCanvas.clientWidth;
    const ch = this.previewCanvas.clientHeight;
    if (!box || !cw || !ch || this.currentZoom <= 1.01) {
      this.panX = 0;
      this.panY = 0;
      return;
    }
    const maxX = Math.max(0, (cw * this.currentZoom - box.clientWidth) / 2);
    const maxY = Math.max(0, (ch * this.currentZoom - box.clientHeight) / 2);
    this.panX = Math.max(-maxX, Math.min(maxX, this.panX));
    this.panY = Math.max(-maxY, Math.min(maxY, this.panY));
  }

  public applyPreviewFit() {
    // #stage-fit fills the viewport's content box — the area the floating
    // panels leave free — so its size is the space the photo may occupy.
    const box = this.fitEl ?? this.viewportEl;
    const canvas = this.previewCanvas;
    if (!box || !canvas || !canvas.width || !canvas.height) return;
    const cs = getComputedStyle(box);
    const availW = Math.max(120, box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight));
    const availH = Math.max(120, box.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    // Fill the free area in both directions. A frame still at thumbnail
    // resolution is scaled up (soft) until its sharp source lands.
    const scale = Math.min(availW / canvas.width, availH / canvas.height);
    canvas.style.maxWidth = '';
    canvas.style.maxHeight = '';
    canvas.style.width = `${Math.max(1, Math.floor(canvas.width * scale))}px`;
    canvas.style.height = `${Math.max(1, Math.floor(canvas.height * scale))}px`;
    this.applyTransform();
  }

  public triggerRender() {
    // Throttle, don't debounce: resetting the timer on every event starves the
    // render for the whole duration of a slider drag. One pending pass at a
    // time keeps the preview live at ~30fps and always ends on the last value.
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = null;
      void this.doRender();
    }, 30);
  }

  /** Render immediately, bypassing the throttle (e.g. after compare release). */
  public renderNow() {
    if (this.renderTimer) clearTimeout(this.renderTimer);
    this.renderTimer = null;
    void this.doRender();
  }

  /**
   * Load (and cache) the preview image for a photo. Resolves to null when the
   * image cannot be decoded within the timeout.
   */
  private loadPreviewImage(photo: PhotoItem): Promise<HTMLImageElement | null> {
    return this.decodeImage(thumbnailSrc(photo, isTauri() ? convertFileSrc : undefined), 10000);
  }

  private decodeImage(src: string, timeoutMs: number, crossOrigin = false): Promise<HTMLImageElement | null> {
    if (!src) return Promise.resolve(null);
    return new Promise((res) => {
      const img = new Image();
      let settled = false;
      let timer: any = null;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        res(ok ? img : null);
      };
      img.onload = () => {
        // Decode off the main thread where the engine supports it: a 50 MP
        // original otherwise blocks the first drawImage for hundreds of ms.
        // A failed decode is not a failed load — the draw just decodes inline.
        if (typeof img.decode === 'function') {
          img.decode().then(
            () => finish(true),
            () => finish(true)
          );
        } else {
          finish(true);
        }
      };
      img.onerror = () => finish(false);
      timer = setTimeout(() => finish(false), timeoutMs);
      // Asset-protocol files are cross-origin: without CORS the canvas they are
      // drawn into is tainted and the renderer's pixel probes throw.
      if (crossOrigin) img.crossOrigin = 'anonymous';
      img.src = src;
    });
  }

  private cachePreviewImage(path: string, img: HTMLImageElement) {
    this.previewImageCache.set(path, img);
    if (this.previewImageCache.size > 16) {
      const oldest = this.previewImageCache.keys().next().value;
      if (oldest !== undefined && oldest !== path) {
        this.previewImageCache.delete(oldest);
      }
    }
  }

  /**
   * Photo edge (px) a source needs to stay sharp at the current stage size.
   * The frame adds margins and bars around the photo, so the photo itself
   * needs a little less than the stage; 0.9 covers the tallest presets.
   */
  private neededSharpEdge(): number {
    const box = this.fitEl ?? this.viewportEl;
    if (!box) return 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    return Math.min(MAX_SHARP_EDGE, Math.ceil(Math.max(box.clientWidth, box.clientHeight) * dpr * 0.9));
  }

  /**
   * Sharp source for the current stage, or null while the thumbnail is good
   * enough (or while a sharper one is still being decoded).
   */
  private pickSharpSource(photo: PhotoItem, thumb: HTMLImageElement): HTMLCanvasElement | null {
    if (this.sharpDisabled || this.sharpFailed.has(photo.path)) return null;
    const need = this.neededSharpEdge();
    if (need <= Math.max(thumb.naturalWidth, thumb.naturalHeight) * 1.1) return null;
    const cached = this.sharpCache.get(photo.path);
    if (cached && cached.longEdge >= need * 0.85) return cached.canvas;
    this.requestSharpSource(photo, need);
    // Until the sharper source lands, keep painting with whatever is cached.
    return cached?.canvas ?? null;
  }

  private requestSharpSource(photo: PhotoItem, need: number) {
    if (this.sharpPending.has(photo.path)) return;
    const job = this.loadSharpSource(photo, need)
      .then((canvas) => {
        this.sharpPending.delete(photo.path);
        if (!canvas) {
          this.sharpFailed.add(photo.path);
          return;
        }
        this.storeSharpSource(photo.path, canvas);
        // Repaint only if this photo is still the one on screen.
        if (store.getActivePhoto()?.path === photo.path) this.triggerRender();
      })
      .catch(() => {
        this.sharpPending.delete(photo.path);
        this.sharpFailed.add(photo.path);
      });
    this.sharpPending.set(photo.path, job);
  }

  private storeSharpSource(path: string, canvas: HTMLCanvasElement) {
    this.sharpCache.set(path, { canvas, longEdge: Math.max(canvas.width, canvas.height) });
    while (this.sharpCache.size > SHARP_CACHE_LIMIT) {
      const oldest = this.sharpCache.keys().next().value;
      if (oldest === undefined || oldest === path) break;
      this.sharpCache.delete(oldest);
    }
  }

  /**
   * Decode the original and scale it to the size the stage needs. The full
   * decode is transient: only the downscaled canvas is kept.
   */
  private async loadSharpSource(photo: PhotoItem, need: number): Promise<HTMLCanvasElement | null> {
    const img = await this.loadOriginalImage(photo);
    if (!img) return null;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const longEdge = Math.max(iw, ih);
    if (!longEdge) return null;
    const scale = Math.min(1, need / longEdge);
    const w = Math.max(1, Math.round(iw * scale));
    const h = Math.max(1, Math.round(ih * scale));

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Halve stepwise: one large reduction aliases badly on some engines.
    let cur: PhotoSource = img;
    let cw = iw;
    let ch = ih;
    while (cw * 0.5 >= w && ch * 0.5 >= h && cw > 64 && ch > 64) {
      const half = document.createElement('canvas');
      half.width = Math.max(1, Math.round(cw / 2));
      half.height = Math.max(1, Math.round(ch / 2));
      const hctx = half.getContext('2d');
      if (!hctx) break;
      hctx.imageSmoothingEnabled = true;
      hctx.imageSmoothingQuality = 'high';
      hctx.drawImage(cur, 0, 0, half.width, half.height);
      cur = half;
      cw = half.width;
      ch = half.height;
    }
    ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, w, h);
    return out;
  }

  private async loadOriginalImage(photo: PhotoItem): Promise<HTMLImageElement | null> {
    if (isTauri()) {
      const ext = (photo.filename.split('.').pop() || '').toLowerCase();
      if (WEBVIEW_DECODABLE.includes(ext)) {
        const img = await this.decodeImage(convertFileSrc(photo.path), 20000, true);
        if (img) return img;
      }
      // TIFF, or a file the webview cannot decode: let Rust decode it, but
      // only when the file is small enough to survive the base64 round-trip.
      if (photo.size_bytes > RUST_FALLBACK_MAX_BYTES) return null;
      try {
        const dataUrl = await invoke<string>('load_full_photo', {
          path: photo.path,
          orientation: photo.exif.orientation,
        });
        return await this.decodeImage(dataUrl, 30000);
      } catch {
        return null;
      }
    }

    if (!photo.sourceFile) return null;
    const url = URL.createObjectURL(photo.sourceFile);
    const img = await this.decodeImage(url, 20000);
    URL.revokeObjectURL(url);
    return img;
  }

  /**
   * Safety valve: if sharp frames are consistently slow on this machine, stop
   * asking for them and stay on the thumbnail.
   */
  private noteSharpRenderCost(ms: number) {
    this.slowSharpRenders = ms > 250 ? this.slowSharpRenders + 1 : 0;
    if (this.slowSharpRenders >= 3) this.sharpDisabled = true;
  }

  public async doRender() {
    const token = ++this.renderToken;
    const photo = store.getActivePhoto();
    if (!photo) {
      this.clear();
      return;
    }

    this.canvasContainer.hidden = false;
    let img = this.previewImageCache.get(photo.path);

    if (!img) {
      const loaded = await this.loadPreviewImage(photo);
      if (token !== this.renderToken) return;
      if (!loaded) {
        this.clear();
        this.onError(t('无法解码图片'));
        return;
      }
      img = loaded;
      // Caching is safe even for a stale pass: it only saves a future decode.
      this.cachePreviewImage(photo.path, img);
    }

    const config = store.getActiveConfig();
    const sharp = this.pickSharpSource(photo, img);
    const frameKey = `${photo.path}|${store.configRevision}|${sharp ? `${sharp.width}x${sharp.height}` : 'thumb'}`;
    if (frameKey === this.lastFrameKey && this.lastFrameCanvas) {
      // Hold-to-compare owns the canvas while it is down; don't paint over it.
      if (!this.isComparing) this.blitFrame(this.lastFrameCanvas);
      return;
    }
    // Render offscreen and blit atomically: renderPhotoFrame awaits fonts and
    // logo/model-mark loads before it draws, so a token check only after it
    // returns cannot undo a draw that a newer pass already superseded.
    const offscreen =
      this.lastFrameCanvas === this.frameBuffers[0] ? this.frameBuffers[1] : this.frameBuffers[0];
    const started = performance.now();
    await renderPhotoFrame(sharp ?? img, photo.exif, config, offscreen);
    if (token !== this.renderToken || this.isComparing) return;
    this.lastFrameKey = frameKey;
    this.lastFrameCanvas = offscreen;
    this.blitFrame(offscreen);
    if (sharp) this.noteSharpRenderCost(performance.now() - started);
  }

  private blitFrame(frame: HTMLCanvasElement) {
    // Assigning width/height reallocates the backing store and a layout read
    // (applyPreviewFit -> getComputedStyle) forces a style recalc; both are
    // only needed when the frame dimensions actually change.
    let resized = false;
    if (this.previewCanvas.width !== frame.width) {
      this.previewCanvas.width = frame.width;
      resized = true;
    }
    if (this.previewCanvas.height !== frame.height) {
      this.previewCanvas.height = frame.height;
      resized = true;
    }
    this.previewCanvas.getContext('2d')?.drawImage(frame, 0, 0);
    if (resized) this.applyPreviewFit();
  }

  public clear() {
    const ctx = this.previewCanvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);
      this.previewCanvas.width = 0;
      this.previewCanvas.height = 0;
    }
    this.canvasContainer.hidden = true;
  }

  /**
   * Hold-to-compare: draw the original photo onto the canvas, as sharp as the
   * framed preview it is compared with. If neither the sharp source nor the
   * thumbnail is cached yet (right after a session restore, or after cache
   * eviction) they are loaded on demand instead of silently doing nothing.
   */
  public async startComparing() {
    const photo = store.getActivePhoto();
    if (!photo) return;
    const ctx = this.previewCanvas.getContext('2d');
    if (!ctx) return;

    const seq = ++this.compareSeq;
    const source = await this.loadCompareSource(photo);
    if (seq !== this.compareSeq) return; // released or re-pressed while loading
    if (!source) {
      this.onError(t('无法解码图片'));
      return;
    }
    if (store.getActivePhoto()?.path !== photo.path) return;

    this.isComparing = true;
    this.compareBtn?.classList.add('is-comparing');
    const w = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth || source.width;
    const h = source instanceof HTMLCanvasElement ? source.height : source.naturalHeight || source.height;
    this.previewCanvas.width = w;
    this.previewCanvas.height = h;
    ctx.drawImage(source, 0, 0, w, h);
    this.applyPreviewFit();
  }

  private async loadCompareSource(photo: PhotoItem): Promise<PhotoSource | null> {
    const cached = this.sharpCache.get(photo.path);
    if (cached) return cached.canvas;

    const thumb = this.previewImageCache.get(photo.path) ?? (await this.loadPreviewImage(photo));
    if (!thumb) return null;
    this.cachePreviewImage(photo.path, thumb);

    const need = this.neededSharpEdge();
    if (this.sharpDisabled || need <= Math.max(thumb.naturalWidth, thumb.naturalHeight) * 1.1) return thumb;
    const sharp = await this.loadSharpSource(photo, need);
    if (sharp) this.storeSharpSource(photo.path, sharp);
    return sharp ?? thumb;
  }

  public stopComparing() {
    // Cancel any in-flight compare load unconditionally: a release during the
    // load used to fall through (isComparing was still false) and the late
    // load then painted the original with nobody left to release it.
    this.compareSeq++;
    if (!this.isComparing) return;
    this.isComparing = false;
    this.compareBtn?.classList.remove('is-comparing');
    this.renderNow();
  }
}

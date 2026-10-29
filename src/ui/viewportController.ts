import { store } from '../state/store';
import { renderPhotoFrame } from '../renderer/canvasRenderer';
import { thumbnailSrc, isTauri, type PhotoItem } from '../types';
import { convertFileSrc } from '@tauri-apps/api/core';
import { t } from '../i18n';

export class ViewportController {
  private previewCanvas: HTMLCanvasElement;
  private canvasContainer: HTMLDivElement;
  private viewportEl: HTMLDivElement | null;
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
  private renderTimer: any = null;
  /**
   * Monotonic render generation. Every render pass captures the current token
   * and aborts after each await if a newer pass has started, so a slow render
   * can never paint stale state over a newer one.
   */
  private renderToken = 0;
  /**
   * Composited-frame cache: the last rendered offscreen frame keyed by
   * photo + full config. Store actions emit render_needed even when nothing
   * visible changed (photos_changed + render_needed back-to-back, override
   * toggles, ...), and a cache hit skips the whole renderPhotoFrame pipeline.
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
    this.zoomLevelEl = document.getElementById('zoom-level') as HTMLSpanElement | null;
    this.compareBtn = document.getElementById('btn-compare-original') as HTMLButtonElement | null;
    this.onError = onError ?? (() => {});

    this.bindEvents();
    window.addEventListener('resize', () => this.applyPreviewFit());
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
      } else {
        this.panX -= e.deltaX;
        this.panY -= e.deltaY;
        this.applyTransform();
      }
    }, { passive: false });

    // Drag to pan
    this.viewportEl?.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target === this.compareBtn) return;
      this.isPanning = true;
      this.panStartX = e.clientX - this.panX;
      this.panStartY = e.clientY - this.panY;
      if (this.viewportEl) this.viewportEl.style.cursor = 'grabbing';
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
      if (this.viewportEl) this.viewportEl.style.cursor = 'default';
    });

    // Compare button
    if (this.compareBtn) {
      this.compareBtn.addEventListener('mousedown', () => void this.startComparing());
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

  public resetZoomAndPan() {
    this.panX = 0;
    this.panY = 0;
    this.setZoom(1.0);
    this.applyPreviewFit();
  }

  public applyTransform() {
    this.canvasContainer.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.currentZoom})`;
  }

  public applyPreviewFit() {
    if (!this.viewportEl || !this.previewCanvas) return;
    const cs = getComputedStyle(this.viewportEl);
    const availH = this.viewportEl.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const availW = this.viewportEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    this.previewCanvas.style.maxHeight = `${Math.max(120, Math.floor(availH))}px`;
    this.previewCanvas.style.maxWidth = `${Math.max(120, Math.floor(availW))}px`;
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
    return new Promise((res) => {
      const img = new Image();
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        res(ok ? img : null);
      };
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      setTimeout(() => finish(false), 10000);
      img.src = thumbnailSrc(photo, isTauri() ? convertFileSrc : undefined);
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
        this.onError(t('无法解码图片'));
        return;
      }
      img = loaded;
      // Caching is safe even for a stale pass: it only saves a future decode.
      this.cachePreviewImage(photo.path, img);
    }

    const config = store.getActiveConfig();
    const frameKey = `${photo.path}|${store.configRevision}`;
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
    await renderPhotoFrame(img, photo.exif, config, offscreen);
    if (token !== this.renderToken || this.isComparing) return;
    this.lastFrameKey = frameKey;
    this.lastFrameCanvas = offscreen;
    this.blitFrame(offscreen);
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
   * Hold-to-compare: draw the original preview image onto the canvas. If the
   * image is not cached yet (right after a session restore, or after cache
   * eviction) it is loaded on demand instead of silently doing nothing.
   */
  public async startComparing() {
    const photo = store.getActivePhoto();
    if (!photo) return;
    const ctx = this.previewCanvas.getContext('2d');
    if (!ctx) return;

    const seq = ++this.compareSeq;
    let img = this.previewImageCache.get(photo.path);
    if (!img) {
      const loaded = await this.loadPreviewImage(photo);
      if (seq !== this.compareSeq) return; // released or re-pressed while loading
      if (!loaded) {
        this.onError(t('无法解码图片'));
        return;
      }
      img = loaded;
      this.cachePreviewImage(photo.path, img);
    }
    if (seq !== this.compareSeq) return;
    if (store.getActivePhoto()?.path !== photo.path) return;

    this.isComparing = true;
    this.previewCanvas.width = img.naturalWidth || img.width;
    this.previewCanvas.height = img.naturalHeight || img.height;
    ctx.drawImage(img, 0, 0, this.previewCanvas.width, this.previewCanvas.height);
  }

  public stopComparing() {
    // Cancel any in-flight compare load unconditionally: a release during the
    // load used to fall through (isComparing was still false) and the late
    // load then painted the original with nobody left to release it.
    this.compareSeq++;
    if (!this.isComparing) return;
    this.isComparing = false;
    this.renderNow();
  }
}

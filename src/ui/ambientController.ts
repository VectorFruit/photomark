import { store, FxIntensity } from '../state/store';

/**
 * Stage backdrop: theme / palette / intensity tokens plus a photo-reactive
 * glow. Nothing here animates on a loop — a blurred echo of the active photo
 * is painted once per photo into a tiny canvas that CSS stretches and blurs,
 * so an idle window costs no GPU time.
 */
export class AmbientController {
  private dominantColorCache: Map<string, [number, number, number]> = new Map();
  private ambientCanvas: HTMLCanvasElement | null;
  private ambientCtx: CanvasRenderingContext2D | null = null;

  constructor() {
    this.ambientCanvas = document.getElementById('ambient-canvas') as HTMLCanvasElement | null;
    this.ambientCtx = this.ambientCanvas ? this.ambientCanvas.getContext('2d') : null;

    this.applyTheme(store.currentTheme);
    this.applyPalette(store.currentPalette);
    this.applyFxIntensity(store.currentFx);
    this.applyPhotoLight(store.photoLightEnabled);
    this.bindEvents();
    this.bindVisibilityPause();
  }

  public bindEvents() {
    // Theme options
    const themeOptionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.theme-option'));
    themeOptionButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const opt = btn.dataset.themeOption as 'dark' | 'light' | 'system';
        if (opt) {
          store.currentTheme = opt;
          localStorage.setItem('photomark_theme', opt);
          this.applyTheme(opt);
          this.updateThemeToggleUI();
        }
      });
    });

    // Segmented FX Intensity
    const fxSeg = document.getElementById('fx-intensity-seg');
    fxSeg?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.fx-btn');
      if (!btn) return;
      const level = btn.dataset.fx as FxIntensity;
      if (level) {
        store.currentFx = level;
        localStorage.setItem('photomark_fx', level);
        this.applyFxIntensity(level);
      }
    });

    // Palette Swatches
    const paletteRow = document.getElementById('palette-row');
    paletteRow?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.swatch');
      if (!btn) return;
      const palette = btn.dataset.palette;
      if (palette) {
        store.currentPalette = palette;
        localStorage.setItem('photomark_palette', palette);
        this.applyPalette(palette);
      }
    });

    // Photo Light Checkbox
    const chkPhotoLight = document.getElementById('cfg-photo-light') as HTMLInputElement | null;
    chkPhotoLight?.addEventListener('change', () => {
      store.photoLightEnabled = chkPhotoLight.checked;
      localStorage.setItem('photomark_photo_light', chkPhotoLight.checked ? '1' : '0');
      this.applyPhotoLight(chkPhotoLight.checked);
    });

    // Follow OS light/dark changes live while "follow system" is selected
    const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const onSystemThemeChange = () => {
      if (store.currentTheme === 'system') this.applyTheme('system');
    };
    if (typeof darkQuery.addEventListener === 'function') {
      darkQuery.addEventListener('change', onSystemThemeChange);
    } else if (typeof (darkQuery as any).addListener === 'function') {
      (darkQuery as any).addListener(onSystemThemeChange);
    }
  }

  public resolveTheme(theme: 'dark' | 'light' | 'system'): 'dark' | 'light' {
    if (theme === 'system') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return theme;
  }

  /**
   * Freeze any ambient animation while the window is hidden or unfocused via
   * the body.fx-paused CSS hook, so a backgrounded window costs nothing.
   */
  private bindVisibilityPause() {
    const update = () => {
      document.body.classList.toggle('fx-paused', document.hidden || !document.hasFocus());
    };
    document.addEventListener('visibilitychange', update);
    window.addEventListener('blur', update);
    window.addEventListener('focus', update);
    update();
  }

  public applyTheme(theme: 'dark' | 'light' | 'system') {
    const resolved = this.resolveTheme(theme);
    document.documentElement.setAttribute('data-theme', resolved);
    this.updateThemeToggleUI();
  }

  public updateThemeToggleUI() {
    const themeOptionButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.theme-option'));
    themeOptionButtons.forEach((btn) => {
      const active = btn.dataset.themeOption === store.currentTheme;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });
  }

  public applyPalette(palette: string) {
    document.documentElement.setAttribute('data-palette', palette);
    const swatches = Array.from(document.querySelectorAll<HTMLButtonElement>('.swatch'));
    swatches.forEach((s) => {
      const active = s.dataset.palette === palette;
      s.classList.toggle('active', active);
      s.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  public applyFxIntensity(level: FxIntensity) {
    document.documentElement.setAttribute('data-fx', level);
    const fxBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.fx-btn'));
    fxBtns.forEach((b) => {
      const active = b.dataset.fx === level;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  public applyPhotoLight(on: boolean) {
    document.body.classList.toggle('photo-light', on);
    const chk = document.getElementById('cfg-photo-light') as HTMLInputElement | null;
    if (chk) chk.checked = on;
  }

  public updatePhotoDominantColor(img: HTMLImageElement, key: string) {
    // drawImage on a not-yet-decoded image is a silent no-op: the probe would
    // read all zeros and cache pure black forever, dimming the ambient glow
    // for every later event. Wait for the decode, then sample.
    if (!img.complete || img.naturalWidth === 0) {
      img.addEventListener('load', () => this.updatePhotoDominantColor(img, key), { once: true });
      return;
    }

    this.paintAmbient(img);

    const cached = this.dominantColorCache.get(key);
    if (cached) {
      this.setAmbientPhotoColor(cached[0], cached[1], cached[2]);
      return;
    }

    try {
      const probe = document.createElement('canvas');
      probe.width = 16;
      probe.height = 16;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, 16, 16);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let rSum = 0, gSum = 0, bSum = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        rSum += data[i];
        gSum += data[i + 1];
        bSum += data[i + 2];
        count++;
      }
      const r = Math.round(rSum / count);
      const g = Math.round(gSum / count);
      const b = Math.round(bSum / count);
      this.dominantColorCache.set(key, [r, g, b]);
      this.setAmbientPhotoColor(r, g, b);
    } catch {
      // ignore
    }
  }

  /**
   * Cover-crop the photo into the tiny backdrop canvas; CSS stretches, blurs
   * and tints it into the stage light field.
   */
  private paintAmbient(img: HTMLImageElement) {
    const canvas = this.ambientCanvas;
    const ctx = this.ambientCtx;
    if (!canvas || !ctx) return;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!iw || !ih) return;
    const scale = Math.max(canvas.width / iw, canvas.height / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
  }

  private setAmbientPhotoColor(r: number, g: number, b: number) {
    document.documentElement.style.setProperty('--ambient-photo', `${r} ${g} ${b}`);
  }

  /** Drop the active photo's glow when the list is cleared. */
  public clearPhoto() {
    const canvas = this.ambientCanvas;
    const ctx = this.ambientCtx;
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    document.documentElement.style.removeProperty('--ambient-photo');
  }
}

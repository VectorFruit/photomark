import { store, FxIntensity } from '../state/store';

export class AmbientController {
  private dominantColorCache: Map<string, [number, number, number]> = new Map();

  constructor() {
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
    swatches.forEach((s) => s.classList.toggle('active', s.dataset.palette === palette));
  }

  public applyFxIntensity(level: FxIntensity) {
    document.documentElement.setAttribute('data-fx', level);
    const fxBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.fx-btn'));
    fxBtns.forEach((b) => b.classList.toggle('active', b.dataset.fx === level));
  }

  public applyPhotoLight(on: boolean) {
    document.body.classList.toggle('photo-light', on);
    const chk = document.getElementById('cfg-photo-light') as HTMLInputElement | null;
    if (chk) chk.checked = on;
  }

  public updatePhotoDominantColor(img: HTMLImageElement, key: string) {
    if (this.dominantColorCache.has(key)) {
      const [r, g, b] = this.dominantColorCache.get(key)!;
      this.setAmbientPhotoColor(r, g, b);
      return;
    }

    // drawImage on a not-yet-decoded image is a silent no-op: the probe would
    // read all zeros and cache pure black forever, dimming the ambient glow
    // for every later event. Wait for the decode, then sample.
    if (!img.complete || img.naturalWidth === 0) {
      img.addEventListener('load', () => this.updatePhotoDominantColor(img, key), { once: true });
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

  private setAmbientPhotoColor(r: number, g: number, b: number) {
    const root = document.documentElement;
    root.style.setProperty('--ambient-photo-color', `${r}, ${g}, ${b}`);
  }
}

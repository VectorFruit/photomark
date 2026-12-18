import { DEFAULT_FRAME_CONFIG, FrameConfig, PhotoItem } from '../types';

export interface ExportSettings {
  format: 'jpeg' | 'png' | 'webp';
  quality: number;
  filenameTemplate: string;
}

export type FxIntensity = 'strong' | 'balanced' | 'weak';

export type StateListener = (event: StateChangeEvent) => void;

export type StateChangeEvent =
  | { type: 'photos_changed' }
  | { type: 'active_index_changed'; index: number }
  | { type: 'config_changed'; config: FrameConfig }
  | { type: 'export_settings_changed'; settings: ExportSettings }
  | { type: 'theme_changed'; theme: 'dark' | 'light' | 'system' }
  | { type: 'render_needed' };

const CONFIG_STORAGE_KEY = 'photomark_frame_config';
const EXPORT_STORAGE_KEY = 'photomark_export_settings';
const DEFAULT_FILENAME_TEMPLATE = '{filename}_framed';

export type PersistErrorListener = (key: string, error: unknown) => void;

let persistErrorListener: PersistErrorListener | null = null;

/**
 * Register a handler for localStorage write failures (quota exceeded, private
 * mode, ...). Without this a full quota silently stops ALL persistence and the
 * user only notices when settings mysteriously reset.
 */
export function setPersistErrorListener(listener: PersistErrorListener | null) {
  persistErrorListener = listener;
}

function reportPersistError(key: string, error: unknown) {
  console.error(`Failed to persist ${key}:`, error);
  if (!persistErrorListener) return;
  try {
    persistErrorListener(key, error);
  } catch {
    // A broken listener must never break the caller.
  }
}

class Store {
  public photos: PhotoItem[] = [];
  public activeIndex: number = -1;
  public globalConfig: FrameConfig = { ...DEFAULT_FRAME_CONFIG };
  public exportSettings: ExportSettings = {
    format: 'jpeg',
    quality: 100,
    filenameTemplate: DEFAULT_FILENAME_TEMPLATE,
  };

  public currentTheme: 'dark' | 'light' | 'system' = 'system';
  public currentPalette: string = 'amber';
  public currentFx: FxIntensity = 'balanced';
  public photoLightEnabled: boolean = true;

  /**
   * Bumped on every config_changed. Consumers that need to know "did the
   * effective config change since the last frame?" compare this instead of
   * JSON.stringify-ing the config, whose customLogoDataUrl can be megabytes.
   */
  public configRevision: number = 0;

  private listeners: Set<StateListener> = new Set();
  private persistTimer: any = null;

  constructor() {
    this.loadPersistedState();
    // A slider drag debounces the write; closing the app inside the window
    // must not lose the final value.
    window.addEventListener('pagehide', () => this.flushPendingPersist());
  }

  public subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public emit(event: StateChangeEvent) {
    if (event.type === 'config_changed') this.configRevision++;
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.error('State listener error:', err);
      }
    }
  }

  public getActivePhoto(): PhotoItem | null {
    if (this.activeIndex < 0 || this.activeIndex >= this.photos.length) return null;
    return this.photos[this.activeIndex];
  }

  /**
   * Get the active effective configuration:
   * Combines global config with per-photo overrides if enabled.
   */
  public getActiveConfig(): FrameConfig {
    const photo = this.getActivePhoto();
    if (photo && photo.configOverride) {
      return { ...this.globalConfig, ...photo.configOverride };
    }
    return { ...this.globalConfig };
  }

  /**
   * Update active configuration.
   * A photo with an independent override edits that override (so "apply to
   * current photo only" keeps meaning exactly that); otherwise the change is
   * written to the shared global config.
   */
  public updateActiveConfig(partial: Partial<FrameConfig>) {
    const photo = this.getActivePhoto();
    if (photo && photo.configOverride) {
      photo.configOverride = { ...(photo.configOverride || {}), ...partial };
    } else {
      Object.assign(this.globalConfig, partial);
      this.persistConfig();
    }
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  public resetActiveConfigToDefault() {
    const photo = this.getActivePhoto();
    if (photo && photo.configOverride) {
      // Keep the photo independent, but reset its values to the defaults.
      photo.configOverride = { ...DEFAULT_FRAME_CONFIG };
    } else {
      this.globalConfig = { ...DEFAULT_FRAME_CONFIG };
      this.persistConfig();
    }
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  /**
   * Mutators that can shift the active photo must emit active_index_changed +
   * config_changed afterwards, or consumers keyed to the active photo — the
   * settings panel above all — keep showing the previous photo's config while
   * the canvas already renders the new one. Compare both the index and the
   * active photo object: removing the active photo replaces it in place with
   * the same index, which still changes what is selected.
   */
  private emitIfActiveChanged(prevActiveIndex: number, prevActivePhoto: PhotoItem | null) {
    const activePhoto = this.getActivePhoto();
    if (this.activeIndex === prevActiveIndex && activePhoto === prevActivePhoto) return;
    this.emit({ type: 'active_index_changed', index: this.activeIndex });
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
  }

  public setPhotos(photos: PhotoItem[]) {
    const prevActiveIndex = this.activeIndex;
    const prevActivePhoto = this.getActivePhoto();
    this.photos = photos;
    if (this.activeIndex < 0 && photos.length > 0) {
      this.activeIndex = 0;
    }
    if (this.activeIndex >= photos.length) {
      this.activeIndex = photos.length - 1;
    }
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveChanged(prevActiveIndex, prevActivePhoto);
    this.emit({ type: 'render_needed' });
  }

  public addPhotos(newPhotos: PhotoItem[]) {
    const prevActiveIndex = this.activeIndex;
    const prevActivePhoto = this.getActivePhoto();
    const wasEmpty = this.photos.length === 0;
    const existingIds = new Set(this.photos.map((p) => p.id));
    const fresh = newPhotos.filter((p) => {
      if (existingIds.has(p.id)) return false;
      existingIds.add(p.id);
      return true;
    });
    const skipped = newPhotos.length - fresh.length;
    this.photos.push(...fresh);
    if (wasEmpty && this.photos.length > 0) {
      this.activeIndex = 0;
    }
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveChanged(prevActiveIndex, prevActivePhoto);
    this.emit({ type: 'render_needed' });
    return { added: fresh.length, skipped };
  }

  public removePhoto(index: number) {
    if (index < 0 || index >= this.photos.length) return;
    const prevActiveIndex = this.activeIndex;
    const prevActivePhoto = this.getActivePhoto();
    const removingActive = index === prevActiveIndex;
    this.photos.splice(index, 1);
    if (prevActivePhoto && !removingActive) {
      // Removing a photo before the active one must keep the same photo
      // selected (it simply shifts one slot left).
      this.activeIndex = this.photos.indexOf(prevActivePhoto);
    } else if (this.activeIndex >= this.photos.length) {
      this.activeIndex = this.photos.length - 1;
    }
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveChanged(prevActiveIndex, prevActivePhoto);
    this.emit({ type: 'render_needed' });
  }

  public clearPhotos() {
    const prevActiveIndex = this.activeIndex;
    const prevActivePhoto = this.getActivePhoto();
    this.photos = [];
    this.activeIndex = -1;
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveChanged(prevActiveIndex, prevActivePhoto);
    this.emit({ type: 'render_needed' });
  }

  /**
   * Toggle whether the active photo owns an independent config. Turning it on
   * seeds the override from the current global config so the look does not
   * jump; turning it off drops the override and follows the global config
   * again. Store mutations keep the strip badge and settings panel in sync.
   */
  public setPerPhotoOverrideEnabled(on: boolean) {
    const photo = this.getActivePhoto();
    if (!photo) return;
    if (on) {
      if (photo.configOverride) return;
      photo.configOverride = { ...this.globalConfig };
    } else {
      if (!photo.configOverride) return;
      photo.configOverride = undefined;
    }
    this.emit({ type: 'photos_changed' });
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  /**
   * Move the photo at `from` to position `to`. Controllers must use this
   * instead of assigning to `photos` directly: it keeps the active photo
   * selected and emits photos_changed, which is what persists the new order
   * (session restore + photo list re-render).
   */
  public reorderPhotos(from: number, to: number) {
    const len = this.photos.length;
    if (from < 0 || from >= len || to < 0 || to >= len || from === to) return;

    const activePhoto = this.getActivePhoto();
    const prevActiveIndex = this.activeIndex;
    const prevActivePhoto = activePhoto;

    const [moved] = this.photos.splice(from, 1);
    this.photos.splice(to, 0, moved);

    if (activePhoto) {
      const newIndex = this.photos.indexOf(activePhoto);
      if (newIndex >= 0) this.activeIndex = newIndex;
    }

    this.emit({ type: 'photos_changed' });
    this.emitIfActiveChanged(prevActiveIndex, prevActivePhoto);
    this.emit({ type: 'render_needed' });
  }

  public setActiveIndex(index: number) {
    if (index < -1 || index >= this.photos.length) return;
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    this.emit({ type: 'active_index_changed', index });
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  public updateExportSettings(partial: Partial<ExportSettings>) {
    const next = { ...partial };
    if (next.quality !== undefined) {
      const n = Number(next.quality);
      next.quality = Number.isFinite(n)
        ? Math.max(0, Math.min(100, Math.round(n)))
        : this.exportSettings.quality;
    }
    if (next.format !== undefined && !['jpeg', 'png', 'webp'].includes(next.format)) {
      delete next.format;
    }
    Object.assign(this.exportSettings, next);
    this.persistExportSettings();
    this.emit({ type: 'export_settings_changed', settings: this.exportSettings });
  }

  public loadPersistedState() {
    // Config
    try {
      const savedConfig = localStorage.getItem(CONFIG_STORAGE_KEY);
      if (savedConfig) {
        const parsed = JSON.parse(savedConfig);
        this.globalConfig = { ...DEFAULT_FRAME_CONFIG, ...parsed };
      }
    } catch {
      this.globalConfig = { ...DEFAULT_FRAME_CONFIG };
    }

    // Export Settings
    try {
      const savedExport = localStorage.getItem(EXPORT_STORAGE_KEY);
      if (savedExport) {
        const parsed = JSON.parse(savedExport);
        const merged = { ...this.exportSettings, ...parsed };
        const q = Number(merged.quality);
        merged.quality = Number.isFinite(q) ? Math.max(0, Math.min(100, Math.round(q))) : 100;
        if (!['jpeg', 'png', 'webp'].includes(merged.format)) merged.format = 'jpeg';
        if (typeof merged.filenameTemplate !== 'string' || !merged.filenameTemplate.trim()) {
          merged.filenameTemplate = DEFAULT_FILENAME_TEMPLATE;
        }
        this.exportSettings = merged;
      }
    } catch {
      // keep defaults
    }

    // Themes & Visual preferences
    this.currentTheme = (localStorage.getItem('photomark_theme') as any) || 'system';
    this.currentPalette = localStorage.getItem('photomark_palette') || 'amber';
    this.currentFx = (localStorage.getItem('photomark_fx') as any) || 'balanced';
    this.photoLightEnabled = localStorage.getItem('photomark_photo_light') !== '0';
  }

  /**
   * Persist the global config. Slider drags and text input fire this on every
   * event; a trailing debounce keeps the synchronous localStorage write off
   * the hot path without losing the final value.
   */
  public persistConfig() {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.writePersistConfig();
    }, 300);
  }

  private flushPendingPersist() {
    if (!this.persistTimer) return;
    clearTimeout(this.persistTimer);
    this.persistTimer = null;
    this.writePersistConfig();
  }

  private writePersistConfig() {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(this.globalConfig));
    } catch (err) {
      reportPersistError(CONFIG_STORAGE_KEY, err);
    }
  }

  public persistExportSettings() {
    try {
      localStorage.setItem(EXPORT_STORAGE_KEY, JSON.stringify(this.exportSettings));
    } catch (err) {
      reportPersistError(EXPORT_STORAGE_KEY, err);
    }
  }
}

export const store = new Store();

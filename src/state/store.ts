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
  public perPhotoOverrideEnabled: boolean = false;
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
   * If per-photo override is active for the current photo, modifies its override;
   * otherwise updates global config.
   */
  public updateActiveConfig(partial: Partial<FrameConfig>) {
    const photo = this.getActivePhoto();
    if (this.perPhotoOverrideEnabled && photo) {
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
    if (this.perPhotoOverrideEnabled && photo) {
      photo.configOverride = undefined;
    } else {
      this.globalConfig = { ...DEFAULT_FRAME_CONFIG };
      this.persistConfig();
    }
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  /**
   * Mutators that can shift the active photo must emit active_index_changed +
   * config_changed afterwards (like reorderPhotos does), or consumers keyed to
   * the active photo — the settings panel above all — keep showing the previous
   * photo's config while the canvas already renders the new one.
   */
  private emitIfActiveIndexChanged(prevActiveIndex: number) {
    if (this.activeIndex === prevActiveIndex) return;
    this.emit({ type: 'active_index_changed', index: this.activeIndex });
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
  }

  public setPhotos(photos: PhotoItem[]) {
    const prevActiveIndex = this.activeIndex;
    this.photos = photos;
    if (this.activeIndex >= photos.length) {
      this.activeIndex = photos.length - 1;
    }
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveIndexChanged(prevActiveIndex);
    this.emit({ type: 'render_needed' });
  }

  public addPhotos(newPhotos: PhotoItem[]) {
    const prevActiveIndex = this.activeIndex;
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
    this.emitIfActiveIndexChanged(prevActiveIndex);
    this.emit({ type: 'render_needed' });
    return { added: fresh.length, skipped };
  }

  public removePhoto(index: number) {
    if (index < 0 || index >= this.photos.length) return;
    const prevActiveIndex = this.activeIndex;
    this.photos.splice(index, 1);
    if (this.activeIndex >= this.photos.length) {
      this.activeIndex = this.photos.length - 1;
    }
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveIndexChanged(prevActiveIndex);
    this.emit({ type: 'render_needed' });
  }

  public clearPhotos() {
    const prevActiveIndex = this.activeIndex;
    this.photos = [];
    this.activeIndex = -1;
    this.emit({ type: 'photos_changed' });
    this.emitIfActiveIndexChanged(prevActiveIndex);
    this.emit({ type: 'render_needed' });
  }

  /**
   * Move the photo at `from` to position `to`. Controllers must use this
   * instead of assigning to `photos` directly: it keeps the active photo
   * selected and emits photos_changed, which is what persists the new order
   * (session restore + photo list re-render).
   */
  /**
   * Toggle per-photo override mode through the store instead of writing the
   * field directly: the photo-list badge and session persistence key off
   * photos_changed, and the settings panel needs config_changed to re-sync.
   */
  public setPerPhotoOverrideEnabled(on: boolean) {
    if (this.perPhotoOverrideEnabled === on) return;
    this.perPhotoOverrideEnabled = on;
    this.emit({ type: 'photos_changed' });
    this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    this.emit({ type: 'render_needed' });
  }

  public reorderPhotos(from: number, to: number) {
    const len = this.photos.length;
    if (from < 0 || from >= len || to < 0 || to >= len || from === to) return;

    const activePhoto = this.getActivePhoto();
    const prevActiveIndex = this.activeIndex;

    const [moved] = this.photos.splice(from, 1);
    this.photos.splice(to, 0, moved);

    if (activePhoto) {
      const newIndex = this.photos.indexOf(activePhoto);
      if (newIndex >= 0) this.activeIndex = newIndex;
    }

    this.emit({ type: 'photos_changed' });
    if (this.activeIndex !== prevActiveIndex) {
      this.emit({ type: 'active_index_changed', index: this.activeIndex });
      this.emit({ type: 'config_changed', config: this.getActiveConfig() });
    }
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
    Object.assign(this.exportSettings, partial);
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
        this.exportSettings = { ...this.exportSettings, ...parsed };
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

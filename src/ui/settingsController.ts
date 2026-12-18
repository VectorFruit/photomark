import { store } from '../state/store';
import {
  BackgroundType,
  DEFAULT_VIEWFINDER_FONT_STYLE,
  FrameTemplateId,
  isTauri,
  ViewfinderFontStyle,
} from '../types';
import { t } from '../i18n';
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';

/**
 * Template ids kept by presets saved before the templates were consolidated.
 * A stored config can still hold one, so normalise before matching.
 */
const LEGACY_TEMPLATE_IDS: Record<string, FrameTemplateId> = {
  floating_frame: 'museum_matte',
  contact_sheet: 'film_roll',
  recipe_card: 'street_split',
  split_footer: 'bottom_bar',
  center_footer: 'bottom_bar',
  spec_strip: 'bottom_bar',
  card: 'bottom_bar',
};

function resolveTemplateId(template: FrameTemplateId): FrameTemplateId {
  return LEGACY_TEMPLATE_IDS[template as string] || template;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image decode failed'));
    img.src = src;
  });
}

/**
 * An option declares the frames it affects in the markup: data-tpl lists them
 * ('*' = every frame) and data-tpl-except subtracts the ones it does nothing
 * on. Keeping the rule next to the control means a new option cannot silently
 * forget to hide itself.
 */
function isOptionRelevant(el: HTMLElement, template: FrameTemplateId): boolean {
  const except = (el.dataset.tplExcept || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (except.includes(template)) return false;
  const list = (el.dataset.tpl || '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes('*') || list.includes(template);
}

export class SettingsController {
  private showToastFn: (msg: string, type?: 'success' | 'error' | 'info') => void;
  private confirmFn?: (options: {
    title: string;
    message: string;
    okText?: string;
    danger?: boolean;
    onConfirm: () => void;
  }) => void;

  constructor(
    showToastFn: (msg: string, type?: 'success' | 'error' | 'info') => void,
    confirmFn?: (options: {
      title: string;
      message: string;
      okText?: string;
      danger?: boolean;
      onConfirm: () => void;
    }) => void
  ) {
    this.showToastFn = showToastFn;
    this.confirmFn = confirmFn;
    this.bindEvents();
    this.syncUI();
    this.syncExportSettingsUI();

    store.subscribe((e) => {
      if (e.type === 'config_changed' || e.type === 'active_index_changed') {
        this.syncUI();
      } else if (e.type === 'export_settings_changed') {
        this.syncExportSettingsUI();
      }
    });
  }

  public syncUI() {
    const config = store.getActiveConfig();

    // 1. Template cards
    const activeTemplate = resolveTemplateId(config.template);
    const templateCards = Array.from(document.querySelectorAll<HTMLElement>('.template-card'));
    templateCards.forEach((card) => {
      const active = card.dataset.template === activeTemplate;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // 2. Background style buttons
    const bgBtns = Array.from(document.querySelectorAll<HTMLElement>('.bg-type-btn'));
    bgBtns.forEach((btn) => {
      const active = btn.dataset.bg === config.backgroundType;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    // Frosted blur slider row
    const rowBlur = document.getElementById('row-blur-intensity');
    if (rowBlur) {
      rowBlur.hidden = config.backgroundType !== 'frosted_blur';
    }

    // Custom color row
    const customColorRow = document.getElementById('custom-color-row');
    if (customColorRow) {
      customColorRow.hidden = config.backgroundType !== 'custom';
    }

    // Template specific slider visibility
    this.updateTemplateSpecificVisibility(activeTemplate);

    // Form inputs sync
    this.setInputValue('cfg-blur-intensity', String(config.blurIntensity));
    this.setInputValue('cfg-custom-color', config.customBackgroundColor || '#ffffff');
    this.setInputValue('cfg-brand-logo', config.selectedLogo);
    this.setCheckboxValue('cfg-show-logo', config.showLogo);
    this.setCheckboxValue('cfg-show-model', config.showModel);
    this.setCheckboxValue('cfg-show-lens', config.showLens);
    this.setCheckboxValue('cfg-show-params', config.showParams);
    this.setCheckboxValue('cfg-show-date', config.showDate);
    this.setInputValue('cfg-focal-mode', config.focalLengthMode);
    this.setInputValue('cfg-custom-note', config.customNote || '');
    this.setInputValue('cfg-font-family', config.fontFamily);
    this.setInputValue('cfg-padding', String(config.paddingPercent));
    this.setInputValue('cfg-bar-height', String(config.bottomBarHeightPercent));
    this.setInputValue('cfg-font-scale', String(Math.round(config.fontSizeScale * 100)));
    this.setInputValue('cfg-font-weight', String(config.fontWeight));
    this.setInputValue('cfg-secondary-font-weight', String(config.secondaryFontWeight));
    this.setInputValue('cfg-border-radius', String(config.borderRadius));
    this.setInputValue('cfg-shadow', String(config.shadowRadius));
    this.setInputValue('cfg-vertical-offset', String(config.contentVerticalOffset));
    this.setInputValue('cfg-film-sim', config.filmSimulation || '');
    this.setInputValue('cfg-cine-meta', config.cineMetaText || '');
    this.setInputValue('cfg-film-frame-no', config.filmFrameNo || '');
    this.setInputValue('cfg-film-exp', config.filmExp || '');
    this.setInputValue('cfg-film-code', config.filmCode || '');
    this.setCheckboxValue('cfg-show-soundtrack', config.showSoundTrack);
    this.setCheckboxValue('cfg-show-grain', config.showFilmGrain);
    this.setCheckboxValue('cfg-show-dx-barcode', config.showDxBarcode);
    this.setCheckboxValue('cfg-show-neighbor-frames', config.showNeighborFrames);
    this.setCheckboxValue('cfg-show-light-leak', config.showLightLeak);
    this.setCheckboxValue('cfg-show-date-stamp', config.showDateStamp);
    this.setCheckboxValue('cfg-show-af-brackets', config.showAfBrackets ?? false);
    this.setCheckboxValue('cfg-show-viewfinder-grid', config.showViewfinderGrid ?? false);
    this.setCheckboxValue('cfg-show-exposure-meter', config.showExposureMeter ?? true);
    this.setInputValue('cfg-viewfinder-color', config.viewfinderColor || 'green');
    this.setInputValue(
      'cfg-viewfinder-font-style',
      config.viewfinderFontStyle || DEFAULT_VIEWFINDER_FONT_STYLE
    );
    this.setInputValue('cfg-logo-size', String(Math.round((config.logoSizeScale ?? 1.0) * 100)));

    // Custom Logo Section
    const customLogoRow = document.getElementById('row-custom-logo');
    if (customLogoRow) {
      customLogoRow.hidden = config.selectedLogo !== 'custom';
    }
    const customLogoThumb = document.getElementById('custom-logo-thumb') as HTMLImageElement | null;
    if (customLogoThumb) {
      if (config.customLogoDataUrl) {
        customLogoThumb.src = config.customLogoDataUrl;
        customLogoThumb.hidden = false;
      } else {
        customLogoThumb.hidden = true;
      }
    }

    // Per-photo override checkbox
    const chkOverride = document.getElementById('cfg-per-photo-override') as HTMLInputElement | null;
    if (chkOverride) {
      const hasOverride = !!store.getActivePhoto()?.configOverride;
      chkOverride.checked = hasOverride;
      chkOverride.disabled = !store.getActivePhoto();
    }

    this.updateValueBadges();
    this.refreshRangeFills();
  }

  /**
   * Hydrate the export panel from the persisted store values. Without this the
   * controls keep their HTML defaults after a restart while exports use the
   * stored values, so the panel and the actual behaviour disagree.
   */
  public syncExportSettingsUI() {
    const exp = store.exportSettings;
    const expQualitySlider = document.getElementById('export-quality') as HTMLInputElement | null;
    const expQualityNum = document.getElementById('export-quality-val') as HTMLInputElement | null;
    const expFormatSelect = document.getElementById('export-format') as HTMLSelectElement | null;
    const expNameInput = document.getElementById('export-filename-template') as HTMLInputElement | null;

    if (expQualitySlider) expQualitySlider.value = String(exp.quality);
    if (expQualityNum && expQualityNum !== document.activeElement) {
      expQualityNum.value = String(exp.quality);
    }
    if (expFormatSelect) expFormatSelect.value = exp.format;
    if (expNameInput && expNameInput !== document.activeElement) {
      expNameInput.value = exp.filenameTemplate;
    }
    this.refreshRangeFills();
  }

  private updateTemplateSpecificVisibility(template: FrameTemplateId) {
    const active = resolveTemplateId(template);

    // Options only show on the frames where they change the render.
    document.querySelectorAll<HTMLElement>('[data-tpl]').forEach((el) => {
      el.hidden = !isOptionRelevant(el, active);
    });

    // A group collapses once none of its options are showing (装饰元素 for a
    // frame that has no decorations, for instance).
    document.querySelectorAll<HTMLElement>('[data-tpl-group]').forEach((group) => {
      const visible = Array.from(group.querySelectorAll<HTMLElement>('[data-tpl]')).some(
        (el) => !el.hidden
      );
      group.hidden = !visible;
    });
  }

  private updateValueBadges() {
    const config = store.getActiveConfig();
    this.setTextContent('val-blur-intensity', String(config.blurIntensity));
    this.setTextContent('val-padding', `${config.paddingPercent}%`);
    this.setTextContent('val-bar-height', `${config.bottomBarHeightPercent}%`);
    this.setTextContent('val-font-scale', `${Math.round(config.fontSizeScale * 100)}%`);
    this.setTextContent('val-font-weight', String(config.fontWeight));
    this.setTextContent('val-secondary-font-weight', String(config.secondaryFontWeight));
    this.setTextContent('val-border-radius', `${config.borderRadius}px`);
    this.setTextContent('val-shadow', String(config.shadowRadius));

    const offset = config.contentVerticalOffset || 0;
    const offsetText = offset === 0 ? t('居中') : offset > 0 ? `+${offset}` : String(offset);
    this.setTextContent('val-vertical-offset', offsetText);

    const logoScale = config.logoSizeScale ?? 1.0;
    this.setTextContent('val-logo-size', `${Math.round(logoScale * 100)}%`);
  }

  private bindEvents() {
    // 1. Template selection
    document.querySelector('.template-grid')?.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLElement>('.template-card');
      if (!card) return;
      const template = card.dataset.template as FrameTemplateId;
      if (template) {
        store.updateActiveConfig({ template });
      }
    });

    // 2. Background style selection
    document.querySelector('.bg-type-grid')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('.bg-type-btn');
      if (!btn) return;
      const bg = btn.dataset.bg as BackgroundType;
      if (bg) {
        store.updateActiveConfig({ backgroundType: bg });
      }
    });

    // Custom background color
    document.getElementById('cfg-custom-color')?.addEventListener('input', (e) => {
      const color = (e.target as HTMLInputElement).value;
      store.updateActiveConfig({ customBackgroundColor: color });
    });

    // Custom Logo File input
    const btnUploadLogo = document.getElementById('btn-upload-logo');
    const inputCustomLogoFile = document.getElementById('input-custom-logo-file') as HTMLInputElement | null;
    const btnClearLogo = document.getElementById('btn-clear-custom-logo');

    btnUploadLogo?.addEventListener('click', async () => {
      if (isTauri()) {
        try {
          const selected = await open({
            multiple: false,
            filters: [
              {
                name: 'Images',
                extensions: ['png', 'svg', 'jpg', 'jpeg', 'PNG', 'SVG', 'JPG', 'JPEG', 'webp', 'WEBP'],
              },
            ],
          });
          if (!selected || typeof selected !== 'string') return; // cancelled / closed
          // Read the asset bytes verbatim so SVG logos stay vector and PNG/WebP
          // transparency is not lost to a photo re-encode.
          const rawDataUrl = await invoke<string>('read_image_file_data_url', { path: selected });
          const dataUrl = await this.downscaleLogoDataUrl(rawDataUrl);
          store.updateActiveConfig({
            selectedLogo: 'custom',
            customLogoDataUrl: dataUrl,
          });
          this.showToastFn(t('自定义印章 / Logo 已加载'), 'success');
        } catch (err) {
          console.warn('Tauri logo load failed:', err);
          this.showToastFn(`${t('加载自定义 Logo 失败')}: ${err}`, 'error');
        }
        return;
      }
      inputCustomLogoFile?.click();
    });
    inputCustomLogoFile?.addEventListener('change', () => {
      const file = inputCustomLogoFile.files?.[0];
      inputCustomLogoFile.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const dataUrl = await this.downscaleLogoDataUrl(reader.result as string);
        store.updateActiveConfig({
          selectedLogo: 'custom',
          customLogoDataUrl: dataUrl,
        });
        this.showToastFn(t('自定义印章 / Logo 已加载'), 'success');
      };
      reader.onerror = () => {
        this.showToastFn(t('自定义 Logo 读取失败'), 'error');
      };
      reader.readAsDataURL(file);
    });

    btnClearLogo?.addEventListener('click', () => {
      store.updateActiveConfig({
        selectedLogo: 'auto',
        customLogoDataUrl: '',
      });
      this.showToastFn(t('已清除自定义 Logo'), 'info');
    });

    // Per-photo override checkbox
    document.getElementById('cfg-per-photo-override')?.addEventListener('change', (e) => {
      const on = (e.target as HTMLInputElement).checked;
      if (!store.getActivePhoto()) {
        (e.target as HTMLInputElement).checked = false;
        return;
      }
      // Route through the store: it seeds/drops the photo override and emits
      // photos_changed so the strip badge and settings panel stay in sync.
      store.setPerPhotoOverrideEnabled(on);
      this.showToastFn(on ? t('已启用仅对当前照片微调') : t('已切换回全局统一配置'), 'info');
    });

    // Reset All Settings
    document.getElementById('btn-reset-all')?.addEventListener('click', () => {
      const reset = () => {
        store.resetActiveConfigToDefault();
        this.showToastFn(t('已重置所有参数为默认配置'), 'success');
      };
      if (this.confirmFn) {
        this.confirmFn({
          title: '重置全部参数',
          message: '确定要将当前全部参数重置为默认配置吗？',
          okText: '重置',
          danger: true,
          onConfirm: reset,
        });
      } else {
        reset();
      }
    });

    // Single-field reset buttons
    document.querySelectorAll<HTMLButtonElement>('.btn-reset-single').forEach((btn) => {
      btn.addEventListener('click', () => {
        const field = btn.dataset.reset;
        if (!field) return;
        switch (field) {
          case 'padding':
            store.updateActiveConfig({ paddingPercent: 4 });
            break;
          case 'bar-height':
            store.updateActiveConfig({ bottomBarHeightPercent: 12 });
            break;
          case 'font-scale':
            store.updateActiveConfig({ fontSizeScale: 1.0 });
            break;
          case 'font-weight':
            store.updateActiveConfig({ fontWeight: 500 });
            break;
          case 'secondary-font-weight':
            store.updateActiveConfig({ secondaryFontWeight: 400 });
            break;
          case 'border-radius':
            store.updateActiveConfig({ borderRadius: 0 });
            break;
          case 'shadow':
            store.updateActiveConfig({ shadowRadius: 15 });
            break;
          case 'blur-intensity':
            store.updateActiveConfig({ blurIntensity: 50 });
            break;
          case 'vertical-offset':
            store.updateActiveConfig({ contentVerticalOffset: 0 });
            break;
          case 'cineMetaText':
            store.updateActiveConfig({ cineMetaText: '180.0° · 24 FPS' });
            break;
          case 'filmFrameNo':
            store.updateActiveConfig({ filmFrameNo: '24A' });
            break;
          case 'filmExp':
            store.updateActiveConfig({ filmExp: '24 · EXP 36' });
            break;
          case 'filmCode':
            store.updateActiveConfig({ filmCode: '5063' });
            break;
          case 'logo-size':
            store.updateActiveConfig({ logoSizeScale: 1.0 });
            break;
        }
      });
    });

    // Control Sliders
    this.bindRange('cfg-blur-intensity', (v) => store.updateActiveConfig({ blurIntensity: v }));
    this.bindRange('cfg-padding', (v) => store.updateActiveConfig({ paddingPercent: v }));
    this.bindRange('cfg-bar-height', (v) => store.updateActiveConfig({ bottomBarHeightPercent: v }));
    this.bindRange('cfg-font-scale', (v) => store.updateActiveConfig({ fontSizeScale: v / 100 }));
    this.bindRange('cfg-font-weight', (v) => store.updateActiveConfig({ fontWeight: v }));
    this.bindRange('cfg-secondary-font-weight', (v) => store.updateActiveConfig({ secondaryFontWeight: v }));
    this.bindRange('cfg-border-radius', (v) => store.updateActiveConfig({ borderRadius: v }));
    this.bindRange('cfg-shadow', (v) => store.updateActiveConfig({ shadowRadius: v }));
    this.bindRange('cfg-vertical-offset', (v) => store.updateActiveConfig({ contentVerticalOffset: v }));
    this.bindRange('cfg-logo-size', (v) => store.updateActiveConfig({ logoSizeScale: v / 100 }));

    // Checkboxes & Selects
    this.bindCheckbox('cfg-show-logo', (v) => store.updateActiveConfig({ showLogo: v }));
    this.bindSelect('cfg-brand-logo', (v) => store.updateActiveConfig({ selectedLogo: v }));
    this.bindCheckbox('cfg-show-model', (v) => store.updateActiveConfig({ showModel: v }));
    this.bindCheckbox('cfg-show-lens', (v) => store.updateActiveConfig({ showLens: v }));
    this.bindCheckbox('cfg-show-params', (v) => store.updateActiveConfig({ showParams: v }));
    this.bindCheckbox('cfg-show-date', (v) => store.updateActiveConfig({ showDate: v }));
    this.bindSelect('cfg-focal-mode', (v) => store.updateActiveConfig({ focalLengthMode: v as any }));
    this.bindSelect('cfg-font-family', (v) => store.updateActiveConfig({ fontFamily: v }));
    this.bindInput('cfg-custom-note', (v) => store.updateActiveConfig({ customNote: v }));
    this.bindInput('cfg-film-sim', (v) => store.updateActiveConfig({ filmSimulation: v }));
    this.bindInput('cfg-cine-meta', (v) => store.updateActiveConfig({ cineMetaText: v }));
    this.bindInput('cfg-film-frame-no', (v) => store.updateActiveConfig({ filmFrameNo: v }));
    this.bindInput('cfg-film-exp', (v) => store.updateActiveConfig({ filmExp: v }));
    this.bindInput('cfg-film-code', (v) => store.updateActiveConfig({ filmCode: v }));
    this.bindCheckbox('cfg-show-soundtrack', (v) => store.updateActiveConfig({ showSoundTrack: v }));
    this.bindCheckbox('cfg-show-grain', (v) => store.updateActiveConfig({ showFilmGrain: v }));
    this.bindCheckbox('cfg-show-dx-barcode', (v) => store.updateActiveConfig({ showDxBarcode: v }));
    this.bindCheckbox('cfg-show-neighbor-frames', (v) => store.updateActiveConfig({ showNeighborFrames: v }));
    this.bindCheckbox('cfg-show-light-leak', (v) => store.updateActiveConfig({ showLightLeak: v }));
    this.bindCheckbox('cfg-show-date-stamp', (v) => store.updateActiveConfig({ showDateStamp: v }));
    this.bindCheckbox('cfg-show-af-brackets', (v) => store.updateActiveConfig({ showAfBrackets: v }));
    this.bindCheckbox('cfg-show-viewfinder-grid', (v) => store.updateActiveConfig({ showViewfinderGrid: v }));
    this.bindCheckbox('cfg-show-exposure-meter', (v) => store.updateActiveConfig({ showExposureMeter: v }));
    this.bindSelect('cfg-viewfinder-color', (v) => store.updateActiveConfig({ viewfinderColor: v as any }));
    this.bindSelect('cfg-viewfinder-font-style', (v) =>
      store.updateActiveConfig({ viewfinderFontStyle: v as ViewfinderFontStyle })
    );

    // Export Settings Controls
    const expQualitySlider = document.getElementById('export-quality') as HTMLInputElement | null;
    const expQualityNum = document.getElementById('export-quality-val') as HTMLInputElement | null;
    const expFormatSelect = document.getElementById('export-format') as HTMLSelectElement | null;
    const expNameInput = document.getElementById('export-filename-template') as HTMLInputElement | null;

    if (expQualitySlider && expQualityNum) {
      expQualitySlider.addEventListener('input', () => {
        expQualityNum.value = expQualitySlider.value;
        store.updateExportSettings({ quality: Number(expQualitySlider.value) });
      });
      expQualityNum.addEventListener('input', () => {
        const raw = expQualityNum.value.trim();
        if (raw === '') return; // let the user clear the field before typing
        const n = Number(raw);
        if (!Number.isFinite(n)) return;
        const q = Math.max(0, Math.min(100, Math.round(n)));
        expQualitySlider.value = String(q);
        store.updateExportSettings({ quality: q });
      });
      expQualityNum.addEventListener('change', () => {
        const raw = expQualityNum.value.trim();
        const n = raw === '' ? NaN : Number(raw);
        const q = Number.isFinite(n)
          ? Math.max(0, Math.min(100, Math.round(n)))
          : store.exportSettings.quality;
        expQualityNum.value = String(q);
        expQualitySlider.value = String(q);
        store.updateExportSettings({ quality: q });
      });
    }

    expFormatSelect?.addEventListener('change', () => {
      store.updateExportSettings({ format: expFormatSelect.value as any });
    });

    expNameInput?.addEventListener('input', () => {
      store.updateExportSettings({ filenameTemplate: expNameInput.value });
    });
  }

  /**
   * The custom logo is stored as a data URL inside the config JSON, which lives
   * in localStorage (~5MB total budget). A full-resolution raster logo can blow
   * that budget and silently kill ALL settings persistence, so raster logos are
   * capped at 512px per edge before being stored. SVG (vector, tiny) and
   * already-small rasters pass through untouched, and PNG transparency is kept.
   */
  private async downscaleLogoDataUrl(dataUrl: string, maxEdge = 512): Promise<string> {
    if (!dataUrl.startsWith('data:image/') || dataUrl.startsWith('data:image/svg+xml')) {
      return dataUrl;
    }
    try {
      const img = await loadImage(dataUrl);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!w || !h || Math.max(w, h) <= maxEdge) return dataUrl;

      const scale = maxEdge / Math.max(w, h);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return dataUrl;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

      const isPng = dataUrl.startsWith('data:image/png');
      return canvas.toDataURL(isPng ? 'image/png' : 'image/jpeg', 0.92);
    } catch {
      return dataUrl;
    }
  }

  private bindRange(id: string, onChange: (val: number) => void) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.addEventListener('input', () => {
      this.updateRangeFill(el);
      onChange(Number(el.value));
    });
  }

  /** Paint the filled part of a slider track (the track gradient reads --fill). */
  private updateRangeFill(el: HTMLInputElement) {
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const pct = max > min ? ((Number(el.value) - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--fill', `${pct}%`);
  }

  private refreshRangeFills() {
    document
      .querySelectorAll<HTMLInputElement>('input[type="range"]')
      .forEach((el) => this.updateRangeFill(el));
  }

  private bindCheckbox(id: string, onChange: (val: boolean) => void) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.addEventListener('change', () => onChange(el.checked));
  }

  private bindSelect(id: string, onChange: (val: string) => void) {
    const el = document.getElementById(id) as HTMLSelectElement | null;
    el?.addEventListener('change', () => onChange(el.value));
  }

  private bindInput(id: string, onChange: (val: string) => void) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    el?.addEventListener('input', () => onChange(el.value));
  }

  private setInputValue(id: string, val: string) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLSelectElement | null;
    // The control the user is actively driving is the source of truth; pushing
    // the store value back into it mid-keystroke/drag fights the input.
    if (el && el.value !== val && el !== document.activeElement) el.value = val;
  }

  private setCheckboxValue(id: string, val: boolean) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.checked = val;
  }

  private setTextContent(id: string, text: string) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  }
}

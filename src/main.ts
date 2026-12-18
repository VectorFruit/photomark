import { store, setPersistErrorListener } from './state/store';
import { applyLanguage, getStoredLang, setStoredLang, t } from './i18n';
import { ViewportController } from './ui/viewportController';
import { PhotoListController } from './ui/photoListController';
import { SettingsController } from './ui/settingsController';
import { AmbientController } from './ui/ambientController';
import { ShortcutsController } from './ui/shortcuts';
import { ImportManager } from './ui/importManager';
import { ExportManager } from './export/exportManager';
import { LayoutController } from './ui/layoutController';
import { ExifHud } from './ui/exifHud';
import { hydrateIcons } from './ui/icons';
import { isTauri } from './types';
import { getCurrentWindow } from '@tauri-apps/api/window';

/** Keep the native Tauri window title in step with the language switch. */
async function syncNativeWindowTitle() {
  if (!isTauri()) return;
  try {
    await getCurrentWindow().setTitle(document.title);
  } catch {
    // title sync is best-effort; never break the language switch
  }
}

// Toast Notification
let toastTimer: any = null;
const toastEl = document.getElementById('toast') as HTMLDivElement;

export function showToast(
  msg: string,
  type: 'success' | 'error' | 'info' = 'info',
  action?: { label: string; onClick: () => void }
) {
  if (!toastEl) return;
  // Callers pass already-translated text plus runtime values (file paths,
  // filenames, errors). Re-translating the whole string would rewrite Chinese
  // characters inside those paths on the English UI.
  toastEl.textContent = msg;
  if (action) {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      action.onClick();
      toastEl.hidden = true;
    });
    toastEl.appendChild(btn);
  }
  toastEl.className = 'toast ' + type;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, action ? 8000 : 3500);
}

// Confirmation Modal
let confirmAction: (() => void) | null = null;
let confirmReturnFocus: HTMLElement | null = null;
const confirmModalEl = document.getElementById('confirm-modal') as HTMLDivElement;
const confirmTitleEl = document.getElementById('confirm-title') as HTMLDivElement;
const confirmMessageEl = document.getElementById('confirm-message') as HTMLParagraphElement;
const confirmOkBtn = document.getElementById('btn-confirm-ok') as HTMLButtonElement;
const confirmCancelBtn = document.getElementById('btn-confirm-cancel') as HTMLButtonElement;

export function openConfirm(options: {
  title: string;
  message: string;
  okText?: string;
  danger?: boolean;
  onConfirm: () => void;
}) {
  if (!confirmModalEl) return;
  confirmTitleEl.textContent = t(options.title);
  confirmMessageEl.textContent = t(options.message);
  confirmOkBtn.textContent = options.okText ? t(options.okText) : t('确认');
  confirmOkBtn.className = options.danger ? 'btn btn-danger' : 'btn btn-primary';
  confirmAction = options.onConfirm;
  confirmReturnFocus = document.activeElement as HTMLElement | null;
  confirmModalEl.hidden = false;
  // Safe default for destructive dialogs: focus Cancel.
  confirmCancelBtn?.focus();
}

export function closeConfirm() {
  if (confirmModalEl) confirmModalEl.hidden = true;
  confirmAction = null;
  if (confirmReturnFocus && document.contains(confirmReturnFocus)) {
    confirmReturnFocus.focus();
  }
  confirmReturnFocus = null;
}

// Clear All Photos Button
function bindClearAll() {
  document.getElementById('btn-clear-all')?.addEventListener('click', () => {
    if (store.photos.length === 0) return;
    openConfirm({
      title: '清空列表',
      message: '确定要清空照片列表吗？此操作不可撤销。',
      okText: '清空',
      danger: true,
      onConfirm: () => {
        store.clearPhotos();
        showToast(t('已清空照片列表'), 'info');
      },
    });
  });

  confirmOkBtn?.addEventListener('click', () => {
    if (confirmAction) confirmAction();
    closeConfirm();
  });
  confirmCancelBtn?.addEventListener('click', closeConfirm);
  confirmModalEl?.addEventListener('click', (e) => {
    if (e.target === confirmModalEl) closeConfirm();
  });
  window.addEventListener('keydown', (e) => {
    if (!confirmModalEl || confirmModalEl.hidden) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeConfirm();
    }
  });
}

// Language Switch
function bindLanguage(refreshTranslated: () => void) {
  const selectLanguageEl = document.getElementById('select-language') as HTMLSelectElement | null;
  if (selectLanguageEl) {
    selectLanguageEl.value = getStoredLang();
    selectLanguageEl.addEventListener('change', () => {
      setStoredLang(selectLanguageEl.value as any);
      applyLanguage();
      refreshTranslated();
    });
  }
  applyLanguage();
  refreshTranslated();
}

// Decoded thumbnails reused for ambient-light sampling: decoding the same data
// URL on every render event wastes time while the user drags a slider.
const thumbImageCache = new Map<string, HTMLImageElement>();
function getCachedThumbImage(path: string, dataUrl: string): HTMLImageElement {
  let img = thumbImageCache.get(path);
  if (!img) {
    img = new Image();
    img.src = dataUrl;
    thumbImageCache.set(path, img);
    if (thumbImageCache.size > 16) {
      const oldest = thumbImageCache.keys().next().value;
      if (oldest !== undefined) thumbImageCache.delete(oldest);
    }
  }
  return img;
}

// Application Startup
function init() {
  hydrateIcons();
  bindClearAll();

  // Storage failures (quota exceeded) must be visible, not silent.
  setPersistErrorListener(() => showToast(t('设置保存失败'), 'error'));

  const ambientCtrl = new AmbientController();
  const viewportCtrl = new ViewportController((msg) => showToast(msg, 'error'));
  const photoListCtrl = new PhotoListController();
  const hud = new ExifHud();
  const layout = new LayoutController();
  const settingsCtrl = new SettingsController(showToast, openConfirm);
  const exportManager = new ExportManager(showToast);
  const importManager = new ImportManager(showToast);

  bindLanguage(() => {
    hud.update();
    layout.refresh();
    photoListCtrl.render();
    settingsCtrl.syncUI();
    settingsCtrl.syncExportSettingsUI();
    importManager.refreshLanguage();
    void syncNativeWindowTitle();
  });

  new ShortcutsController({
    onExport: () => exportManager.exportCurrent(),
    onPrevPhoto: () => photoListCtrl.switchPhoto(-1),
    onNextPhoto: () => photoListCtrl.switchPhoto(1),
    onDeleteCurrent: () => {
      if (store.activeIndex >= 0) store.removePhoto(store.activeIndex);
    },
    onZoomIn: () => viewportCtrl.zoomStep(0.15),
    onZoomOut: () => viewportCtrl.zoomStep(-0.15),
    onZoomFit: () => viewportCtrl.resetZoomAndPan(),
    onStartCompare: () => viewportCtrl.startComparing(),
    onStopCompare: () => viewportCtrl.stopComparing(),
  });

  // Re-render preview whenever store indicates. Every store mutator emits
  // render_needed, so that alone drives the canvas; photos_changed /
  // active_index_changed additionally refresh the ambient photo color.
  // Listening to all three queued two identical renders per action.
  store.subscribe((e) => {
    if (e.type === 'render_needed') {
      viewportCtrl.triggerRender();
    }
    if (e.type === 'photos_changed' || e.type === 'active_index_changed') {
      const photo = store.getActivePhoto();
      if (photo && photo.thumbnail_data_url) {
        const img = getCachedThumbImage(photo.path, photo.thumbnail_data_url);
        ambientCtrl.updatePhotoDominantColor(img, photo.path);
      } else {
        ambientCtrl.clearPhoto();
      }
    }
  });

  viewportCtrl.triggerRender();
}

let initialized = false;
function safeInit() {
  if (initialized) return;
  initialized = true;
  init();
}

if (document.readyState === 'loading') {
  window.addEventListener('DOMContentLoaded', safeInit);
} else {
  safeInit();
}

import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { store } from '../state/store';
import { ExifData, PhotoItem, ParseProgressEvent, isTauri } from '../types';
import { t } from '../i18n';

const SESSION_KEY = 'photomark_last_session';

const IMAGE_EXT_RE = /\.(jpe?g|png|webp|tiff?)$/i;

function isImagePath(path: string): boolean {
  return IMAGE_EXT_RE.test(path);
}

/**
 * exifr hands DateTimeOriginal over as a Date; the desktop reader returns the
 * raw EXIF string. Keep one shape so watermarks read the same in both modes.
 */
function formatExifDateTime(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}:${p(value.getMonth() + 1)}:${p(value.getDate())} ${p(value.getHours())}:${p(value.getMinutes())}:${p(value.getSeconds())}`;
  }
  return String(value);
}

export class ImportManager {
  private fileInputEl: HTMLInputElement | null;
  private dropOverlayEl: HTMLElement | null;
  private showToastFn: (msg: string, type?: 'success' | 'error' | 'info') => void;
  private systemFontsOptgroup: HTMLOptGroupElement | null = null;
  /** Owns the shared progress modal so an older restore/import cannot hide a newer task's modal. */
  private progressToken = 0;
  private progressActive = false;

  constructor(showToastFn: (msg: string, type?: 'success' | 'error' | 'info') => void) {
    this.showToastFn = showToastFn;
    this.fileInputEl = document.getElementById('file-input') as HTMLInputElement | null;
    this.dropOverlayEl = document.querySelector('.drop-overlay') as HTMLElement | null;

    this.bindEvents();
    if (isTauri()) {
      void this.loadSystemFontsIntoSelect();
      void this.restoreLastSession();
    }
  }

  private bindEvents() {
    // Both header button and empty queue card trigger import
    document.getElementById('btn-import-photos')?.addEventListener('click', () => this.handleImportDialog());
    const emptyQueueEl = document.getElementById('empty-queue');
    emptyQueueEl?.addEventListener('click', () => this.handleImportDialog());

    this.fileInputEl?.addEventListener('change', async () => {
      const files = this.fileInputEl?.files;
      if (files && files.length > 0) {
        await this.importBrowserFiles(Array.from(files));
        this.fileInputEl!.value = '';
      }
    });

    // Listen to Rust parse progress in Tauri mode
    if (isTauri()) {
      void listen<ParseProgressEvent>('parse-progress', (event) => {
        const { current, total, filename, percent } = event.payload;
        this.updateProgressModal(
          t('正在解析照片 EXIF...'),
          `(${current}/${total}) ${filename}`,
          percent
        );
      });

      // Files the Rust side could not parse are reported per batch; without
      // this the user only sees "成功导入 X 张" with no hint anything failed.
      void listen<string[]>('parse-failed', (event) => {
        const names = Array.isArray(event.payload) ? event.payload : [];
        if (names.length === 0) return;
        const shown = names.slice(0, 5).join(', ');
        const more = names.length > 5 ? ` …(+${names.length - 5})` : '';
        this.showToastFn(`${t('部分文件解析失败')} (${names.length}): ${shown}${more}`, 'error');
      });
    }

    // Drag & Drop
    // Browser mode: standard DOM drop events carry usable File objects.
    if (!isTauri()) {
      window.addEventListener('dragover', (e) => {
        e.preventDefault();
        this.showDropOverlay();
      });
      window.addEventListener('dragleave', (e) => {
        if (e.relatedTarget === null) this.hideDropOverlay();
      });
      window.addEventListener('drop', async (e) => {
        e.preventDefault();
        this.hideDropOverlay();
        await this.handleFileDrop(e);
      });
    } else {
      // Tauri v2: the window takes over OS file drops (dragDropEnabled defaults
      // to true), so DOM drop events never fire and File.path no longer exists.
      // The real paths arrive through the webview drag-drop event instead.
      void this.bindTauriDragDrop();
    }

    // Save session on photo changes
    store.subscribe((e) => {
      if (e.type === 'photos_changed' || e.type === 'active_index_changed') {
        this.persistSession();
      }
    });
  }

  public async handleImportDialog() {
    if (isTauri()) {
      try {
        const selected = await open({
          multiple: true,
          filters: [
            {
              name: 'Images',
              extensions: [
                'jpg', 'jpeg', 'png', 'webp', 'tiff', 'tif',
                'JPG', 'JPEG', 'PNG', 'WEBP', 'TIFF', 'TIF',
              ],
            },
          ],
        });

        if (selected && Array.isArray(selected) && selected.length > 0) {
          await this.importPaths(selected);
          return;
        } else if (typeof selected === 'string') {
          await this.importPaths([selected]);
          return;
        }
        // User closed or cancelled the dialog (null / empty selection).
        return;
      } catch (err) {
        console.warn('Tauri open dialog error:', err);
        this.showToastFn(`${t('无法打开文件选择器')}: ${err}`, 'error');
        return;
      }
    }

    // Browser mode
    this.fileInputEl?.click();
  }

  public async handleFileDrop(e: DragEvent) {
    const files = e.dataTransfer?.files;
    if (!files || files.length === 0) return;

    // Browser mode only: in Tauri the drop is delivered via onDragDropEvent
    // (see bindTauriDragDrop), because DOM drops never reach the page there.
    await this.importBrowserFiles(Array.from(files));
  }

  private showDropOverlay() {
    if (this.dropOverlayEl) this.dropOverlayEl.hidden = false;
  }

  private hideDropOverlay() {
    if (this.dropOverlayEl) this.dropOverlayEl.hidden = true;
  }

  /**
   * Tauri v2 drag & drop: OS-level file drops are captured by the webview and
   * surfaced as DragDropEvent payloads containing absolute file paths.
   */
  private async bindTauriDragDrop() {
    try {
      await getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === 'enter' || payload.type === 'over') {
          this.showDropOverlay();
          return;
        }
        if (payload.type === 'leave') {
          this.hideDropOverlay();
          return;
        }
        // payload.type === 'drop' — only this variant carries file paths.
        this.hideDropOverlay();
        const dropped = payload.paths ?? [];
        const paths = dropped.filter((p: string) => isImagePath(p));
        if (paths.length > 0) {
          void this.importPaths(paths);
        } else if (dropped.length > 0) {
          this.showToastFn(t('没有可导入的图片文件'), 'info');
        }
      });
    } catch (err) {
      console.warn('Failed to bind Tauri drag-drop listener:', err);
    }
  }

  public async importPaths(paths: string[]) {
    const token = this.beginProgress(
      t('准备解析照片...'),
      t('正在读取文件列表...'),
      5
    );
    try {
      const newItems: PhotoItem[] = await invoke('load_photos', { paths });

      const { added, skipped } = store.addPhotos(newItems);
      if (added > 0) {
        this.showToastFn(`${t('成功导入 ')}${added} ${t('张照片')}`, 'success');
      } else if (skipped === 0) {
        this.showToastFn(t('没有可导入的图片文件'), 'info');
      }
      if (skipped > 0) {
        this.showToastFn(`${t('已跳过 ')}${skipped}${t(' 张重复照片')}`, 'info');
      }
    } catch (err) {
      this.showToastFn(`${t('解析失败: ')}${err}`, 'error');
    } finally {
      this.hideProgressModal(token);
    }
  }

  public async importBrowserFiles(files: File[]) {
    const BROWSER_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
    const imageFiles = files.filter(
      (f) => BROWSER_IMAGE_TYPES.has(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name)
    );
    if (imageFiles.length === 0) {
      this.showToastFn(t('没有可导入的图片文件'), 'info');
      return;
    }

    const token = this.beginProgress(
      t('正在解析照片 EXIF...'),
      `${t('共 ')}${imageFiles.length}${t('张照片')}`,
      10
    );
    const newItems: PhotoItem[] = [];
    const failedNames: string[] = [];

    for (let i = 0; i < imageFiles.length; i++) {
      const file = imageFiles[i];
      try {
        const exif = await this.parseExifInBrowser(file);
        const { dataUrl: thumb, width, height } = await this.makeThumbnail(file);
        // Dimensions come from the decoded image in the browser, where EXIF
        // pixel-size tags are not always present. HUD / filename variables use them.
        exif.width = width;
        exif.height = height;
        // Include size/mtime in the synthetic path: two files from different
        // folders can share a name, and the preview/ambient caches key on path.
        const id = `browser_${file.name}_${file.size}_${file.lastModified}`;
        newItems.push({
          id,
          path: `browser://${id}`,
          filename: file.name,
          size_bytes: file.size,
          exif,
          thumbnail_data_url: thumb,
          sourceFile: file,
        });
      } catch (err) {
        failedNames.push(file.name);
        console.warn('Browser parse error:', file.name, err);
      }
    }

    this.hideProgressModal(token);
    const { added, skipped } = store.addPhotos(newItems);
    if (added > 0) {
      this.showToastFn(`${t('成功导入 ')}${added} ${t('张照片')}`, 'success');
    }
    if (skipped > 0) {
      this.showToastFn(`${t('已跳过 ')}${skipped}${t(' 张重复照片')}`, 'info');
    }
    // Report unreadable files with their names, matching the Tauri parse-failed
    // toast instead of only showing a count when nothing at all succeeded.
    if (failedNames.length > 0) {
      const shown = failedNames.slice(0, 5).join(', ');
      const more = failedNames.length > 5 ? ` …(+${failedNames.length - 5})` : '';
      this.showToastFn(`${t('部分文件解析失败')} (${failedNames.length}): ${shown}${more}`, 'error');
    }
  }

  private async parseExifInBrowser(file: File): Promise<ExifData> {
    const exifr = await import('exifr');
    const raw: any = (await exifr.parse(file, { tiff: true, xmp: true })) || {};
    const exif: ExifData = {};

    const getTag = (names: string[], id: number): any => {
      for (const n of names) {
        const v = raw[n];
        if (v !== undefined && v !== null) return v;
      }
      return raw[id];
    };

    const make = getTag(['Make'], 271);
    if (make) exif.make = String(make).trim();
    const model = getTag(['Model'], 272);
    if (model) exif.model = String(model).trim();
    const lens = getTag(['LensModel'], 42036);
    if (lens) exif.lens_model = String(lens).trim();

    const fNumber = this.exifToNumber(getTag(['FNumber'], 33437));
    if (fNumber !== undefined && fNumber > 0) {
      exif.f_number = `f/${fNumber.toFixed(1)}`.replace('.0', '');
    }

    const exposure = this.exifToNumber(getTag(['ExposureTime'], 33434));
    if (exposure !== undefined && exposure > 0) {
      exif.exposure_time =
        exposure >= 1
          ? `${exposure.toFixed(1)}s`.replace('.0s', 's')
          : `1/${Math.round(1 / exposure)}s`;
    }

    const iso = this.exifToNumber(getTag(['ISO', 'PhotographicSensitivity', 'ISOSpeed'], 34855));
    if (iso !== undefined) exif.iso = `ISO ${iso}`;

    // Bit 0 of the Flash tag says whether the flash fired. exifr hands the tag
    // over as translated text ("Flash fired, …" / "Flash did not fire, …")
    // unless asked otherwise, so accept both shapes.
    const flash = getTag(['Flash'], 37385);
    if (typeof flash === 'number') exif.flash_fired = (flash & 1) === 1;
    else if (typeof flash === 'string') exif.flash_fired = /^flash fired/i.test(flash);

    const focal = this.exifToNumber(getTag(['FocalLength'], 37386));
    if (focal !== undefined && focal > 0) {
      // Match the Rust / CLI formatting: whole stops as 35mm, others 16.5mm.
      const whole = Math.abs(focal - Math.trunc(focal)) < 0.05;
      exif.focal_length = `${(whole ? focal.toFixed(0) : focal.toFixed(1))}mm`;
    }

    const focal35 = this.exifToNumber(getTag(['FocalLengthIn35mmFormat', 'FocalLengthIn35mmFilm'], 41989));
    if (focal35 !== undefined) exif.focal_length_35mm = `${focal35.toFixed(0)}mm`;

    const dt = getTag(['DateTimeOriginal'], 36867);
    if (dt) exif.datetime = formatExifDateTime(dt);

    const expBias = this.exifToNumber(getTag(['ExposureBiasValue'], 37380));
    if (expBias !== undefined) {
      if (Math.abs(expBias) <= 0.01) {
        exif.exposure_bias = '0 EV';
      } else {
        const sign = expBias > 0 ? '+' : '';
        exif.exposure_bias = `${sign}${expBias.toFixed(1)} EV`;
      }
    }

    const orientation = this.exifToNumber(getTag(['Orientation'], 274));
    if (orientation !== undefined) exif.orientation = orientation;

    return exif;
  }

  private exifToNumber(v: any): number | undefined {
    if (typeof v === 'number') return v;
    if (Array.isArray(v) && v.length >= 2) {
      const num = Number(v[0]);
      const den = Number(v[1]);
      return den ? num / den : undefined;
    }
    return undefined;
  }

  private async makeThumbnail(
    file: File
  ): Promise<{ dataUrl: string; width: number; height: number }> {
    const url = URL.createObjectURL(file);
    const img = new Image();
    try {
      // A truncated file can fire neither load nor error; without a timeout
      // the progress modal hangs forever and stalls the whole import loop.
      await new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('thumbnail decode timeout')), 10000);
        const settle = (ok: boolean) => {
          clearTimeout(timer);
          if (ok) res();
          else rej(new Error('thumbnail decode failed'));
        };
        img.onload = () => settle(true);
        img.onerror = () => settle(false);
        img.src = url;
      });

      const maxSide = 512;
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')?.drawImage(img, 0, 0, w, h);
      return {
        dataUrl: c.toDataURL('image/jpeg', 0.82),
        width: img.naturalWidth,
        height: img.naturalHeight,
      };
    } finally {
      // Revoke on every path (success, decode error, timeout) — the error path
      // used to leak the blob URL.
      URL.revokeObjectURL(url);
      img.onload = null;
      img.onerror = null;
    }
  }

  public persistSession() {
    if (!isTauri()) return;
    try {
      const paths = store.photos.map((p) => p.path).filter((p) => !p.startsWith('browser://'));
      localStorage.setItem(SESSION_KEY, JSON.stringify({ paths, activeIndex: store.activeIndex }));
    } catch {
      // ignore
    }
  }

  public async restoreLastSession() {
    if (!isTauri()) return;
    let saved: { paths?: string[]; activeIndex?: number } | null = null;
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      saved = raw ? JSON.parse(raw) : null;
    } catch {
      return;
    }
    const paths = saved?.paths;
    if (!Array.isArray(paths) || paths.length === 0) return;

    const token = this.beginProgress(
      t('正在恢复上次会话...'),
      `${t('共 ')}${paths.length}${t('张照片')}`,
      5
    );
    try {
      const items: PhotoItem[] = await invoke('load_photos', { paths });
      // The restore is fire-and-forget and the invoke can take seconds on large
      // folders; if the user dropped files in the meantime, replacing the list
      // would silently discard their fresh imports.
      if (store.photos.length > 0) return;
      if (items.length > 0) {
        store.setPhotos(items);
        const savedIdx = Math.max(0, Math.min(items.length - 1, saved?.activeIndex ?? 0));
        store.setActiveIndex(savedIdx);
      } else {
        // Every path in the session is gone: drop it silently so we don't
        // re-read missing files on every launch.
        try {
          localStorage.removeItem(SESSION_KEY);
        } catch {
          // ignore
        }
      }
    } catch {
      // best-effort
    } finally {
      this.hideProgressModal(token);
    }
  }

  public async loadSystemFontsIntoSelect() {
    try {
      const select = document.getElementById('cfg-font-family') as HTMLSelectElement | null;
      if (!select) return;
      const families: string[] = await invoke('list_system_fonts');
      if (!Array.isArray(families) || families.length === 0) return;

      const bundled = new Set(['Noto Sans SC', 'Noto Serif SC', 'Brass Mono', 'DSEG7 Classic']);
      const optgroup = document.createElement('optgroup');
      optgroup.label = t('系统字体');
      this.systemFontsOptgroup = optgroup;

      for (const f of families) {
        if (bundled.has(f)) continue;
        const opt = document.createElement('option');
        opt.value = f;
        opt.textContent = f;
        optgroup.appendChild(opt);
      }
      select.appendChild(optgroup);
      select.value = store.globalConfig.fontFamily || 'Noto Sans SC';
    } catch {
      // ignore
    }
  }

  /** Re-apply the translated label of the dynamically built system-font group. */
  public refreshLanguage() {
    if (this.systemFontsOptgroup) {
      this.systemFontsOptgroup.label = t('系统字体');
    }
  }

  private beginProgress(title: string, status: string, percent: number): number {
    const token = ++this.progressToken;
    this.progressActive = true;
    this.renderProgressModal(title, status, percent);
    return token;
  }

  private updateProgressModal(title: string, status: string, percent: number) {
    if (!this.progressActive) return;
    this.renderProgressModal(title, status, percent);
  }

  private renderProgressModal(title: string, status: string, percent: number) {
    const modal = document.getElementById('progress-modal');
    const titleEl = document.getElementById('progress-title');
    const statusEl = document.getElementById('progress-status');
    const percentEl = document.getElementById('progress-percent');
    const fillEl = document.getElementById('progress-fill');
    const cancelBtn = document.getElementById('btn-progress-cancel');

    if (modal) modal.hidden = false;
    // Import/restore cannot be interrupted, so don't offer a dead cancel button.
    if (cancelBtn) cancelBtn.hidden = true;
    if (titleEl) titleEl.textContent = title;
    if (statusEl) statusEl.textContent = status;
    if (percentEl) percentEl.textContent = `${percent}%`;
    if (fillEl) fillEl.style.width = `${percent}%`;
  }

  private hideProgressModal(token?: number) {
    if (token !== undefined && token !== this.progressToken) return;
    this.progressActive = false;
    const modal = document.getElementById('progress-modal');
    if (modal) modal.hidden = true;
  }
}

import { store } from '../state/store';
import { t } from '../i18n';

/** "2024:05:12 10:30:00" (EXIF) → "2024-05-12 10:30" */
function formatExifDate(raw?: string): string {
  if (!raw) return '';
  const m = raw.match(/^(\d{4}):(\d{2}):(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return raw;
  const [, y, mo, d, hh, mm] = m;
  return hh ? `${y}-${mo}-${d} ${hh}:${mm}` : `${y}-${mo}-${d}`;
}

/**
 * Caption row above the filmstrip: file name, camera + lens and an exposure
 * read-out, styled like the info strip of a camera's viewfinder.
 */
export class ExifHud {
  private nameEl: HTMLElement | null;
  private cameraEl: HTMLElement | null;
  private paramsEl: HTMLElement | null;

  constructor() {
    this.nameEl = document.getElementById('hud-name');
    this.cameraEl = document.getElementById('hud-camera');
    this.paramsEl = document.getElementById('hud-params');

    store.subscribe((e) => {
      if (e.type === 'active_index_changed' || e.type === 'photos_changed') this.update();
    });
    this.update();
  }

  public update() {
    if (!this.nameEl || !this.cameraEl || !this.paramsEl) return;
    const photo = store.getActivePhoto();
    if (!photo) {
      this.nameEl.textContent = t('当前没有选中任何照片');
      this.cameraEl.textContent = '';
      this.paramsEl.replaceChildren();
      return;
    }

    const exif = photo.exif;
    this.nameEl.textContent = photo.filename;
    const camera = exif.model || exif.make || t('无 EXIF');
    this.cameraEl.textContent = exif.lens_model ? `${camera} · ${exif.lens_model}` : camera;

    const parts: { text: string; cls?: string }[] = [];
    for (const value of [exif.focal_length, exif.f_number, exif.exposure_time, exif.iso]) {
      if (value) parts.push({ text: value });
    }
    if (exif.width && exif.height) parts.push({ text: `${exif.width}×${exif.height}` });
    const date = formatExifDate(exif.datetime);
    if (date) parts.push({ text: date, cls: 'cap-date' });

    this.paramsEl.replaceChildren(
      ...parts.map((part) => {
        const span = document.createElement('span');
        span.textContent = part.text;
        if (part.cls) span.className = part.cls;
        return span;
      })
    );
  }
}

import { store } from '../state/store';
import { thumbnailSrc, isTauri } from '../types';
import { convertFileSrc } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { iconSvg } from './icons';

export class PhotoListController {
  private photoListEl: HTMLDivElement;
  private photoCountEl: HTMLSpanElement;
  private emptyQueueEl: HTMLDivElement;
  private dragFromIndex = -1;

  constructor() {
    this.photoListEl = document.getElementById('photo-list') as HTMLDivElement;
    this.photoCountEl = document.getElementById('photo-count') as HTMLSpanElement;
    this.emptyQueueEl = document.getElementById('empty-queue') as HTMLDivElement;

    this.bindEvents();
    store.subscribe((e) => {
      // Structural changes rebuild the list; a selection change only moves the
      // active highlight so hover/focus state and scroll position survive.
      if (e.type === 'photos_changed') {
        this.render();
      } else if (e.type === 'active_index_changed') {
        this.updateActiveHighlight();
      }
    });
    // Initial pass: with no store event pending, the empty-queue hint and the
    // hidden nav arrows must still be synchronised once at startup.
    this.render();
  }

  private bindEvents() {
    const navPrev = document.getElementById('btn-prev-photo');
    const navNext = document.getElementById('btn-next-photo');

    navPrev?.addEventListener('click', () => this.switchPhoto(-1));
    navNext?.addEventListener('click', () => this.switchPhoto(1));
  }

  public switchPhoto(dir: number) {
    if (store.photos.length <= 1) return;
    let next = store.activeIndex + dir;
    if (next < 0) next = store.photos.length - 1;
    if (next >= store.photos.length) next = 0;
    store.setActiveIndex(next);
  }

  public updateActiveHighlight() {
    const activeIndex = store.activeIndex;
    this.photoListEl.querySelectorAll<HTMLElement>('.photo-card').forEach((card) => {
      card.classList.toggle('active', Number(card.dataset.index) === activeIndex);
    });
  }

  public render() {
    const photos = store.photos;
    const activeIndex = store.activeIndex;

    this.photoCountEl.textContent = String(photos.length);
    this.emptyQueueEl.hidden = photos.length !== 0;

    const navPrev = document.getElementById('btn-prev-photo');
    const navNext = document.getElementById('btn-next-photo');
    const showNav = photos.length > 1;
    if (navPrev) navPrev.hidden = !showNav;
    if (navNext) navNext.hidden = !showNav;

    this.photoListEl.innerHTML = '';

    photos.forEach((photo, idx) => {
      const card = document.createElement('div');
      card.className = 'photo-card ' + (idx === activeIndex ? 'active' : '');
      card.draggable = true;
      card.dataset.index = String(idx);

      const thumb = document.createElement('img');
      thumb.className = 'photo-thumb';
      thumb.src = thumbnailSrc(photo, isTauri() ? convertFileSrc : undefined);
      thumb.alt = photo.filename;

      const meta = document.createElement('div');
      meta.className = 'photo-meta';

      const name = document.createElement('div');
      name.className = 'photo-name';
      name.textContent = photo.filename;

      const badge = document.createElement('div');
      badge.className = 'photo-exif-badge';
      const camera = photo.exif.model || photo.exif.make || t('无 EXIF');
      const lens = photo.exif.lens_model ? ' | ' + photo.exif.lens_model : '';
      const dims = photo.exif.width && photo.exif.height ? ' | ' + photo.exif.width + '×' + photo.exif.height : '';
      const overrideTag = photo.configOverride ? t(' [独立配置]') : '';
      badge.textContent = camera + lens + dims + overrideTag;

      meta.appendChild(name);
      meta.appendChild(badge);

      const delBtn = document.createElement('button');
      delBtn.className = 'photo-remove';
      delBtn.innerHTML = iconSvg('x', 13);
      delBtn.title = t('从列表移除当前照片');
      delBtn.setAttribute('aria-label', t('从列表移除当前照片'));
      delBtn.onclick = (e) => {
        e.stopPropagation();
        store.removePhoto(idx);
      };

      card.appendChild(thumb);
      card.appendChild(meta);
      card.appendChild(delBtn);

      card.addEventListener('dragstart', () => {
        this.dragFromIndex = idx;
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        card.classList.remove('drag-over');
        this.dragFromIndex = -1;
      });
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        card.classList.add('drag-over');
      });
      card.addEventListener('dragleave', () => card.classList.remove('drag-over'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('drag-over');
        if (this.dragFromIndex < 0 || this.dragFromIndex === idx) return;
        const from = this.dragFromIndex;
        this.dragFromIndex = -1;
        // Reorder through the store so photos_changed fires (session
        // persistence + list re-render) and the active photo stays selected.
        store.reorderPhotos(from, idx);
      });

      card.onclick = () => {
        store.setActiveIndex(idx);
      };

      this.photoListEl.appendChild(card);
    });
  }
}

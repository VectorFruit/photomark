import { store } from '../state/store';
import { thumbnailSrc, isTauri } from '../types';
import { convertFileSrc } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { iconSvg } from './icons';

/**
 * Filmstrip along the bottom of the stage. Each photo is one frame on a
 * strip of film: drag to reorder, click to select, hover to remove.
 */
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
      // Structural changes rebuild the strip; a selection change only moves the
      // active highlight so hover state and scroll position survive.
      if (e.type === 'photos_changed') {
        this.render();
      } else if (e.type === 'active_index_changed') {
        this.updateActiveHighlight();
      }
    });
    // Initial pass: with no store event pending, the empty-state hero and the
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
    this.photoListEl.querySelectorAll<HTMLElement>('.frame').forEach((card) => {
      const isActive = Number(card.dataset.index) === activeIndex;
      card.classList.toggle('active', isActive);
    });
    // Keep the selected frame on screen when stepping with ←/→ or the arrows.
    const activeCard = this.photoListEl.querySelector<HTMLElement>('.frame.active');
    activeCard?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }

  public render() {
    const photos = store.photos;
    const activeIndex = store.activeIndex;

    this.photoCountEl.textContent = String(photos.length);
    this.emptyQueueEl.hidden = photos.length !== 0;
    // The stage layout keys off this: with no photos the filmstrip slides away
    // and the hero drop target owns the whole stage.
    document.body.classList.toggle('has-photos', photos.length > 0);

    const navPrev = document.getElementById('btn-prev-photo');
    const navNext = document.getElementById('btn-next-photo');
    const showNav = photos.length > 1;
    if (navPrev) navPrev.hidden = !showNav;
    if (navNext) navNext.hidden = !showNav;

    this.photoListEl.innerHTML = '';

    photos.forEach((photo, idx) => {
      const card = document.createElement('div');
      card.className =
        'frame' + (idx === activeIndex ? ' active' : '') + (photo.configOverride ? ' has-override' : '');
      card.draggable = true;
      card.dataset.index = String(idx);

      const thumb = document.createElement('img');
      thumb.className = 'frame-thumb';
      thumb.src = thumbnailSrc(photo, isTauri() ? convertFileSrc : undefined);
      thumb.alt = photo.filename;
      thumb.draggable = false;

      const no = document.createElement('span');
      no.className = 'frame-no';
      no.textContent = String(idx + 1).padStart(2, '0');

      const camera = photo.exif.model || photo.exif.make || t('无 EXIF');
      const lens = photo.exif.lens_model ? ' · ' + photo.exif.lens_model : '';
      const dims =
        photo.exif.width && photo.exif.height ? ' · ' + photo.exif.width + '×' + photo.exif.height : '';
      const overrideTag = photo.configOverride ? t(' [独立配置]') : '';
      card.title = photo.filename + '\n' + camera + lens + dims + overrideTag;

      const delBtn = document.createElement('button');
      delBtn.className = 'frame-remove';
      delBtn.innerHTML = iconSvg('x', 11);
      delBtn.title = t('从列表移除照片');
      delBtn.setAttribute('aria-label', t('从列表移除照片'));
      delBtn.onclick = (e) => {
        e.stopPropagation();
        store.removePhoto(idx);
      };

      card.appendChild(thumb);
      card.appendChild(no);
      card.appendChild(delBtn);

      card.addEventListener('dragstart', (e) => {
        this.dragFromIndex = idx;
        e.dataTransfer?.setData('text/plain', String(idx));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => {
        card.classList.remove('dragging');
        card.classList.remove('drag-over');
        this.dragFromIndex = -1;
      });
      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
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
        // persistence + strip re-render) and the active photo stays selected.
        store.reorderPhotos(from, idx);
      });

      card.onclick = () => {
        store.setActiveIndex(idx);
      };

      this.photoListEl.appendChild(card);
    });

    if (activeIndex >= 0) {
      const activeCard = this.photoListEl.querySelector<HTMLElement>('.frame.active');
      activeCard?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
}

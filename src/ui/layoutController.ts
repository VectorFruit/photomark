import { t } from '../i18n';
import { store } from '../state/store';

const INSPECTOR_KEY = 'photomark_inspector_open';
const TAB_KEY = 'photomark_inspector_tab';
const TABS = ['frame', 'content', 'light', 'export'];

/**
 * Window chrome around the stage: the floating inspector (open/closed, which
 * page is showing) and focus mode, which slides every panel away so the photo
 * owns the window. Both are plain body classes — the layout itself lives in
 * CSS, and the stage refits through its ResizeObserver.
 */
export class LayoutController {
  private inspectorOpen = true;
  private focus = false;
  private tab = 'frame';
  private toggleBtn: HTMLElement | null;
  private restoreBtn: HTMLElement | null;
  private focusBtn: HTMLButtonElement | null;

  constructor() {
    this.inspectorOpen = localStorage.getItem(INSPECTOR_KEY) !== '0';
    const savedTab = localStorage.getItem(TAB_KEY);
    this.tab = savedTab && TABS.includes(savedTab) ? savedTab : 'frame';
    this.toggleBtn = document.getElementById('btn-toggle-inspector');
    this.restoreBtn = document.getElementById('btn-restore-right');
    this.focusBtn = document.getElementById('btn-focus-mode') as HTMLButtonElement | null;

    this.bindEvents();
    store.subscribe((e) => {
      if (e.type !== 'photos_changed') return;
      if (this.focusBtn) this.focusBtn.disabled = store.photos.length === 0;
      if (store.photos.length === 0 && this.focus) this.setFocus(false);
      this.applyInspector();
    });
    if (this.focusBtn) this.focusBtn.disabled = store.photos.length === 0;
    this.applyInspector();
    this.applyTab();
  }

  private bindEvents() {
    document.getElementById('btn-collapse-right')?.addEventListener('click', () => this.setInspectorOpen(false));
    this.restoreBtn?.addEventListener('click', () => this.setInspectorOpen(true));
    this.toggleBtn?.addEventListener('click', () => this.setInspectorOpen(!this.inspectorOpen));

    document.getElementById('btn-focus-mode')?.addEventListener('click', () => this.setFocus(true));
    document.getElementById('btn-exit-focus')?.addEventListener('click', () => this.setFocus(false));

    document.querySelector('.inspector-tabs')?.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>('.tab');
      if (btn?.dataset.tab) this.setTab(btn.dataset.tab);
    });

    // Capture phase: this runs before the shortcut handler, so Escape still
    // closes an open dialog first instead of also dropping out of focus mode.
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const target = e.target as HTMLElement | null;
        const tag = target?.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || target?.isContentEditable) return;
        if (this.isModalOpen()) return;
        if (e.repeat) return;
        if (e.key === 'z' || e.key === 'Z') {
          e.preventDefault();
          this.setFocus(!this.focus);
        } else if (e.key === 'Escape' && this.focus) {
          this.setFocus(false);
        }
      },
      { capture: true }
    );
  }

  private isModalOpen(): boolean {
    return Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay')).some((el) => !el.hidden);
  }

  public setInspectorOpen(open: boolean) {
    if (this.inspectorOpen === open) return;
    this.inspectorOpen = open;
    try {
      localStorage.setItem(INSPECTOR_KEY, open ? '1' : '0');
    } catch {
      // ignore
    }
    this.applyInspector();
  }

  public setFocus(on: boolean) {
    if (on && store.photos.length === 0) return;
    if (this.focus === on) return;
    this.focus = on;
    document.body.classList.toggle('focus-mode', on);
    this.applyInspector();
    if (on) {
      document.getElementById('btn-exit-focus')?.focus();
    } else if (this.focusBtn && !this.focusBtn.disabled) {
      this.focusBtn.focus();
    }
  }

  public isFocusMode(): boolean {
    return this.focus;
  }

  public setTab(tab: string) {
    if (!TABS.includes(tab) || tab === this.tab) return;
    this.tab = tab;
    try {
      localStorage.setItem(TAB_KEY, tab);
    } catch {
      // ignore
    }
    this.applyTab();
  }

  /** Re-apply everything that carries translated text (after a language switch). */
  public refresh() {
    this.applyInspector();
  }

  private applyInspector() {
    document.body.classList.toggle('inspector-closed', !this.inspectorOpen);
    if (this.restoreBtn) this.restoreBtn.hidden = this.inspectorOpen || this.focus;
    // Elements that slid out of sight must not stay in the tab order or be
    // reachable by screen readers.
    const topbar = document.querySelector<HTMLElement>('.topbar');
    if (topbar) topbar.inert = this.focus;
    const inspector = document.getElementById('inspector');
    if (inspector) inspector.inert = !this.inspectorOpen || this.focus;
    const filmstrip = document.querySelector<HTMLElement>('.filmstrip');
    if (filmstrip) filmstrip.inert = this.focus || store.photos.length === 0;
    document.querySelectorAll<HTMLElement>('.stage-nav').forEach((btn) => {
      btn.inert = this.focus;
    });
    if (this.toggleBtn) {
      const label = t(this.inspectorOpen ? '收起面板' : '展开设置面板');
      this.toggleBtn.title = label;
      this.toggleBtn.setAttribute('aria-label', label);
      this.toggleBtn.setAttribute('aria-pressed', this.inspectorOpen ? 'true' : 'false');
    }
  }

  private applyTab() {
    document.querySelectorAll<HTMLElement>('.inspector-tabs .tab').forEach((btn) => {
      const active = btn.dataset.tab === this.tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll<HTMLElement>('.tab-panel').forEach((panel) => {
      panel.hidden = panel.dataset.panel !== this.tab;
    });
    const body = document.querySelector<HTMLElement>('.inspector-body');
    if (body) body.scrollTop = 0;
  }
}

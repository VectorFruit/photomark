export class ShortcutsController {
  private modalEl: HTMLDivElement | null;
  private onExport: () => void;
  private onPrevPhoto: () => void;
  private onNextPhoto: () => void;
  private onDeleteCurrent: () => void;
  private onZoomIn: () => void;
  private onZoomOut: () => void;
  private onZoomFit: () => void;
  private onStartCompare: () => void;
  private onStopCompare: () => void;

  constructor(options: {
    onExport: () => void;
    onPrevPhoto: () => void;
    onNextPhoto: () => void;
    onDeleteCurrent: () => void;
    onZoomIn: () => void;
    onZoomOut: () => void;
    onZoomFit: () => void;
    onStartCompare: () => void;
    onStopCompare: () => void;
  }) {
    this.modalEl = document.getElementById('shortcuts-modal') as HTMLDivElement | null;
    this.onExport = options.onExport;
    this.onPrevPhoto = options.onPrevPhoto;
    this.onNextPhoto = options.onNextPhoto;
    this.onDeleteCurrent = options.onDeleteCurrent;
    this.onZoomIn = options.onZoomIn;
    this.onZoomOut = options.onZoomOut;
    this.onZoomFit = options.onZoomFit;
    this.onStartCompare = options.onStartCompare;
    this.onStopCompare = options.onStopCompare;

    this.bindEvents();
  }

  public toggleModal(show?: boolean) {
    if (!this.modalEl) return;
    const target = show !== undefined ? show : this.modalEl.hidden;
    this.modalEl.hidden = !target;
    const btn = document.getElementById('btn-shortcuts');
    btn?.setAttribute('aria-expanded', target ? 'true' : 'false');
    if (target) {
      document.getElementById('btn-shortcuts-close')?.focus();
    } else if (this.modalEl.contains(document.activeElement)) {
      btn?.focus();
    }
  }

  /** True while any modal overlay (confirm / progress / shortcuts) is open. */
  private isModalOpen(): boolean {
    return Array.from(document.querySelectorAll<HTMLElement>('.modal-overlay')).some(
      (el) => !el.hidden
    );
  }

  private bindEvents() {
    document.getElementById('btn-shortcuts')?.addEventListener('click', () => this.toggleModal());
    document.getElementById('btn-shortcuts-close')?.addEventListener('click', () => this.toggleModal(false));
    this.modalEl?.addEventListener('click', (e) => {
      if (e.target === this.modalEl) this.toggleModal(false);
    });

    window.addEventListener('keydown', (e) => {
      // Ignore shortcut if user is typing in an input
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable
      ) {
        return;
      }
      // Let browser/OS shortcuts (Ctrl+F, Cmd+E, ...) through untouched.
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      // While a modal is open only its own keys apply (Escape closes, ? toggles
      // the shortcut sheet); global actions like export or compare must not
      // fire behind a dialog.
      const isToggleHelp = e.key === '?' || (e.shiftKey && e.key === '/');
      const shortcutsOpen = !!this.modalEl && !this.modalEl.hidden;
      if (this.isModalOpen()) {
        if (shortcutsOpen && (isToggleHelp || e.key === 'Escape')) {
          e.preventDefault();
          this.toggleModal(false);
        }
        return;
      }

      if (isToggleHelp) {
        e.preventDefault();
        this.toggleModal(true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.onPrevPhoto();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.onNextPhoto();
      } else if (e.key === ' ' && !e.repeat) {
        // A focused button/link activates on Space by itself; hijacking the
        // key here (with preventDefault) would break pressing Space on e.g. a
        // just-clicked Export button.
        if (target.tagName === 'BUTTON' || target.tagName === 'A' || target.isContentEditable) {
          return;
        }
        e.preventDefault();
        this.onStartCompare();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        this.onZoomFit();
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        this.onZoomIn();
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        this.onZoomOut();
      } else if (e.key === 'e' || e.key === 'E') {
        if (!e.repeat) {
          e.preventDefault();
          this.onExport();
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (!e.repeat) {
          e.preventDefault();
          this.onDeleteCurrent();
        }
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.key !== ' ') return;
      const target = e.target as HTMLElement;
      // Same exclusion as keydown: a focused button fires its click on Space
      // keyup — swallowing that event would leave the button dead.
      if (target.tagName === 'BUTTON' || target.tagName === 'A' || target.isContentEditable) return;
      e.preventDefault();
      this.onStopCompare();
    });
  }
}

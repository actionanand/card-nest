import { DOCUMENT } from '@angular/common';
import {
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { APP_VERSION } from '../../core/app-version';
import androidVersion from '../../../../android-version.json';
import { lockDocumentScroll } from '../document-scroll-lock';
import { focusedElement, isTextEntry } from '../text-entry-focus';
import { AppIcon } from '../app-icon';
import { AnnouncementClient } from './announcement-client';
import { Candidate, localize } from './announcement-model';

/** Root-owned, read-only announcement renderer; never invokes remote navigation or mutations. */
@Component({
  selector: 'app-announcement-popup',
  imports: [AppIcon],
  template: `
    <dialog
      #dialog
      tabindex="-1"
      class="announcement-popup"
      aria-labelledby="announcement-title"
      aria-describedby="announcement-message"
      (cancel)="cancel($event)"
      (keydown)="key($event)"
    >
      @if (notice(); as item) {
        <span class="announcement-icon" aria-hidden="true"><app-icon name="message" /></span>
        <h2 id="announcement-title">{{ translate(item.notice.title) }}</h2>
        <p id="announcement-message">{{ translate(item.notice.message) }}</p>
        @if (item.notice.permanentAcknowledgement) {
          <p class="acknowledgement">
            OK acknowledges this announcement. It will not appear again for this revision.
          </p>
        }
        <button #ok type="button" class="btn btn-primary" (click)="acknowledge()">OK</button>
      }
    </dialog>
  `,
  styles: `
    :host {
      display: contents;
    }
    .announcement-popup {
      width: min(28rem, calc(100% - 2rem - env(safe-area-inset-left) - env(safe-area-inset-right)));
      max-height: calc(100vh - 2rem);
      max-height: calc(100dvh - 2rem - env(safe-area-inset-top) - env(safe-area-inset-bottom));
      margin: auto;
      padding: clamp(1rem, 5vw, 1.75rem);
      border: 1px solid var(--line);
      border-radius: 1rem;
      background: var(--surface);
      color: var(--ink);
      text-align: center;
      overflow: auto;
      overscroll-behavior: contain;
      overflow-wrap: anywhere;
      box-shadow: 0 1rem 4rem #0005;
    }
    .announcement-popup::backdrop {
      background: rgb(8 22 16 / 65%);
    }
    .announcement-icon {
      display: grid;
      width: 3.5rem;
      height: 3.5rem;
      margin: 0 auto 1rem;
      place-items: center;
      border-radius: 50%;
      color: var(--accent);
      background: var(--accent-soft);
    }
    .announcement-icon app-icon {
      width: 1.6rem;
      height: 1.6rem;
    }
    h2 {
      margin: 0 0 0.8rem;
      line-height: 1.25;
    }
    p {
      margin: 0 0 1rem;
      white-space: pre-wrap;
      line-height: 1.55;
      text-align: start;
    }
    .acknowledgement {
      color: var(--muted);
      font-size: 0.85rem;
    }
    .btn-primary {
      width: 100%;
      min-height: 44px;
      color: var(--on-accent);
    }
  `,
})
export class AnnouncementPopup {
  readonly available = input(false);
  readonly foreground = input(false);
  private readonly document = inject(DOCUMENT);
  private readonly destroy = inject(DestroyRef);
  private readonly config = inject(APP_ENVIRONMENT).announcements;
  private readonly dialog = viewChild<ElementRef<HTMLDialogElement>>('dialog');
  private readonly ok = viewChild<ElementRef<HTMLButtonElement>>('ok');
  protected readonly notice = signal<Candidate | null>(null);
  private readonly ready = signal(false);
  private readonly otherDialog = signal(false);
  private readonly tick = signal(0);
  private readonly platform = Capacitor.getPlatform();
  private readonly client = this.config
    ? new AnnouncementClient(
        this.config,
        {
          platform: this.platform,
          version: APP_VERSION,
          versionCode: this.platform === 'android' ? androidVersion.versionCode : undefined,
          language: this.config.language,
        },
        () => this.document.defaultView?.localStorage ?? null,
        undefined,
        undefined,
        this.document.defaultView?.navigator.locks,
      )
    : null;
  private shown = false;
  private opening = false;
  private suppressed = false;
  private releaseScroll: (() => void) | null = null;
  private previousFocus: HTMLElement | null = null;

  constructor() {
    afterNextRender(() => {
      if (!this.client?.enabled || this.destroy.destroyed) return;
      const win = this.document.defaultView;
      if (!win) return;
      const update = () => this.otherDialog.set(this.hasOtherDialog());
      const focusChanged = () => {
        update();
        this.tick.update((n) => n + 1);
      };
      const observer = new win.MutationObserver(update);
      observer.observe(this.document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['open', 'role', 'aria-modal', 'hidden'],
      });
      const back = (event: Event) => {
        if (!this.dialog()?.nativeElement.open || !this.safe()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close(true);
      };
      win.addEventListener('cardnest:back', back, true);
      this.document.addEventListener('focusin', focusChanged);
      this.document.addEventListener('focusout', focusChanged);
      this.destroy.onDestroy(() => {
        observer.disconnect();
        win.removeEventListener('cardnest:back', back, true);
        this.document.removeEventListener('focusin', focusChanged);
        this.document.removeEventListener('focusout', focusChanged);
      });
      update();
      this.ready.set(true);
    });
    this.destroy.onDestroy(() => {
      this.client?.stop();
      this.close(false);
    });

    effect(() => {
      if (!this.ready() || !this.foreground()) return;
      void this.client?.refresh().then(() => {
        if (!this.destroy.destroyed) this.tick.update((n) => n + 1);
      });
    });
    effect((cleanup) => {
      this.tick();
      if (!this.ready() || !this.foreground() || !this.client?.enabled) return;
      const timer = setTimeout(() => this.tick.update((n) => n + 1), this.client.nextCheckDelay());
      cleanup(() => clearTimeout(timer));
    });
    effect(() => {
      this.tick();
      const current = this.notice();
      if (!this.ready() || !this.safe()) {
        if (current) this.close(false);
        return;
      }
      if (current && !this.client?.stillCurrent(current)) {
        this.close(true);
        return;
      }
      if (!current && !this.shown && !this.suppressed) {
        const candidate = this.client?.candidate();
        if (candidate) this.notice.set(candidate);
      }
    });
    effect(() => {
      const current = this.notice(),
        dialog = this.dialog()?.nativeElement,
        button = this.ok()?.nativeElement;
      if (!current || !dialog || !button || this.shown || this.suppressed || !this.safe()) return;
      if (!this.client?.stillCurrent(current)) {
        this.notice.set(null);
        return;
      }
      if (this.opening) return;
      this.opening = true;
      void this.client
        .exclusive(() => {
          if (this.destroy.destroyed || current !== this.notice() || this.shown || !this.safe())
            return;
          // Recheck selection while holding the same-origin history lock.
          if (this.client?.candidate()?.notice !== current.notice) {
            this.notice.set(null);
            return;
          }
          // Native modal support is required; never degrade to a non-modal overlay that leaks focus.
          if (typeof dialog.showModal !== 'function') {
            this.suppressed = true;
            this.notice.set(null);
            return;
          }
          const previous = this.document.activeElement;
          this.previousFocus = previous instanceof HTMLElement ? previous : null;
          try {
            dialog.showModal();
            if (!dialog.open || !this.client.recordPresentation(current)) {
              this.suppressed = true;
              this.close(true);
              return;
            }
            this.shown = true;
            this.releaseScroll = lockDocumentScroll();
            button.focus({ preventScroll: true });
          } catch {
            this.suppressed = true;
            this.close(true);
          }
        })
        .finally(() => {
          this.opening = false;
          if (!this.destroy.destroyed) {
            if (!this.shown && current === this.notice() && !this.safe()) this.notice.set(null);
            else if (!this.shown && current === this.notice()) {
              this.suppressed = true;
              this.close(true);
            }
            this.tick.update((n) => n + 1);
          }
        });
    });
  }
  private hasOtherDialog(): boolean {
    const own = this.dialog()?.nativeElement;
    return [
      ...this.document.querySelectorAll(
        'dialog[open], [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]',
      ),
    ].some((dialog) => dialog !== own && !dialog.closest('[hidden]'));
  }
  private safe(): boolean {
    return (
      this.available() &&
      this.foreground() &&
      this.document.visibilityState !== 'hidden' &&
      !this.otherDialog() &&
      !this.hasOtherDialog() &&
      !isTextEntry(focusedElement(this.document))
    );
  }
  protected translate(value: Readonly<Record<string, string>>): string {
    return localize(value, this.config?.language ?? 'en');
  }
  protected acknowledge(): void {
    const current = this.notice();
    if (current && this.dialog()?.nativeElement.open && this.safe())
      void this.client?.exclusive(() => this.client?.acknowledge(current));
    this.close(true);
  }
  protected cancel(event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    this.close(true);
  }
  protected key(event: KeyboardEvent): void {
    if (event.key === 'Escape') this.cancel(event);
    if (event.key === 'Tab') {
      event.preventDefault();
      this.ok()?.nativeElement.focus();
    }
  }
  private close(restoreFocus: boolean): void {
    const dialog = this.dialog()?.nativeElement;
    if (dialog?.open) dialog.close();
    this.releaseScroll?.();
    this.releaseScroll = null;
    const previous = this.previousFocus;
    this.previousFocus = null;
    this.notice.set(null);
    if (restoreFocus && previous?.isConnected && this.safe())
      previous.focus({ preventScroll: true });
  }
}

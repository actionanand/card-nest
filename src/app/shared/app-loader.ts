import { lockDocumentScroll } from './document-scroll-lock';
import { Component, ElementRef, effect, inject, input, signal, viewChild } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { LoadingService } from '../core/services/loading.service';

const DISPLAY_THRESHOLD_MS = 75;

@Component({
  selector: 'app-loader',
  template: `
    <dialog
      #overlay
      class="loading-overlay"
      aria-label="CardNest is processing"
      (cancel)="$event.preventDefault()"
    >
      <div
        class="loading-center"
        tabindex="-1"
        (keydown.escape)="$event.preventDefault(); $event.stopPropagation()"
      >
        <span class="loader" aria-hidden="true"></span>
        <div class="loading-status">
          <p role="status" aria-live="polite">
            {{ loading.message() }}
            @if (loading.takingLonger()) {
              <span class="loading-detail">
                Still waiting for a response.
                @if (loading.blocksBack()) {
                  If this operation saves data, its outcome is unconfirmed.
                }
              </span>
            }
          </p>
          @if (loading.takingLonger()) {
            <div class="loading-actions">
              @if (loading.canCancelNavigation()) {
                <button type="button" class="btn" (click)="loading.cancelNavigation()">
                  Cancel navigation
                </button>
              }
              <button
                type="button"
                class="btn"
                aria-controls="loader-recovery"
                [attr.aria-expanded]="loading.recoveryOpen()"
                (click)="loading.recoveryOpen() ? loading.keepWaiting() : loading.showRecovery()"
              >
                {{ loading.recoveryOpen() ? 'Keep waiting' : 'Recovery options' }}
              </button>
            </div>
            <div id="loader-recovery" [hidden]="!loading.recoveryOpen()">
              @if (android) {
                Leave CardNest, then open Android Settings → Apps → CardNest → Force stop. Reopen
                CardNest and unlock if prompted.
              } @else {
                Close the CardNest tab, then reopen CardNest.
              }
              If you were saving a record, find it in the app before entering it again.
            </div>
          }
        </div>
      </div>
    </dialog>
  `,
  styleUrl: './app-loader.scss',
})
export class AppLoader {
  readonly loading = inject(LoadingService);
  readonly available = input(true);
  protected readonly android = Capacitor.getPlatform() === 'android';
  private readonly document = inject(DOCUMENT);
  private readonly overlay = viewChild<ElementRef<HTMLDialogElement>>('overlay');
  private readonly drawn = signal(false);

  constructor() {
    effect((cleanup) => {
      const win = this.document.defaultView;
      if (!this.available() || !this.loading.active() || !win) {
        this.drawn.set(false);
        return;
      }
      const timer = win.setTimeout(() => this.drawn.set(true), DISPLAY_THRESHOLD_MS);
      cleanup(() => win.clearTimeout(timer));
    });

    effect((cleanup) => {
      const dialog = this.overlay()?.nativeElement;
      if (!dialog || !this.drawn() || !this.available() || !this.loading.active()) return;
      const previous = this.document.activeElement;
      const releaseScroll = lockDocumentScroll();
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      dialog.querySelector<HTMLElement>('.loading-center')?.focus({ preventScroll: true });
      cleanup(() => {
        releaseScroll();
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        if (this.available() && previous instanceof HTMLElement && previous.isConnected)
          previous.focus({ preventScroll: true });
      });
    });
  }
}

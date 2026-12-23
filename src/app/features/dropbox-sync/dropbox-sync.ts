import { Component, effect, inject, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DropboxSyncPanel } from '@ng-ar/dropbox-sync';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { AppIcon } from '../../shared/app-icon';
import { CardNestDropboxSession } from './dropbox-session';

@Component({
  selector: 'app-dropbox-sync',
  imports: [RouterLink, DropboxSyncPanel, AppIcon],
  templateUrl: './dropbox-sync.html',
  styleUrl: './dropbox-sync.scss',
})
export class CardNestDropboxPage {
  readonly session = inject(CardNestDropboxSession);
  readonly appLock = inject(AppLockService);
  readonly pin = inject(ApplicationPinService);
  readonly appPin = signal('');
  readonly authorizing = signal(false);
  readonly accessError = signal('');
  private readonly panel = viewChild(DropboxSyncPanel);

  constructor() {
    effect(() => {
      if (!this.session.adapter.available()) {
        this.appPin.set('');
        this.accessError.set('');
      }
    });
  }

  async authorize(event: Event): Promise<void> {
    event.preventDefault();
    if (this.authorizing()) return;
    this.authorizing.set(true);
    this.accessError.set('');
    const pin = this.appPin();
    this.appPin.set('');
    try {
      await this.session.authorize(pin);
    } catch (error: unknown) {
      if (this.session.adapter.available()) {
        this.accessError.set(error instanceof Error ? error.message : 'Authorization failed.');
      }
    } finally {
      this.authorizing.set(false);
    }
  }

  dismissDialog(): void {
    this.panel()?.dismiss(true);
    this.appPin.set('');
    if (this.authorizing()) this.session.revoke();
  }

  endAccess(): void {
    this.dismissDialog();
    this.session.revoke();
  }
}

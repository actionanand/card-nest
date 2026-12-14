import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DropboxSyncPanel, DropboxSyncService, provideDropboxSync } from '@ng-ar/dropbox-sync';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { ThemeService } from '../../core/services/theme.service';
import { CardNestDropboxAdapter } from './dropbox-adapter';

@Component({
  selector: 'app-dropbox-sync',
  imports: [RouterLink, DropboxSyncPanel],
  providers: [
    CardNestDropboxAdapter,
    ...provideDropboxSync(() => {
      const config = inject(APP_ENVIRONMENT).dropboxSync!;
      const theme = inject(ThemeService);
      // Browser v22.0.0 deliberately has no pruning or managed-directory deletion.
      // Keep the intended two-backup Android policy in the environment, not here.
      return {
        appName: config.appName,
        appKey: config.appKey,
        enabled: config.enabled && config.webPilot,
        namespace: config.namespace,
        directory: config.directory,
        prefix: config.prefix,
        extension: config.extension,
        redirectUri: config.redirectUri,
        passwordProtection: true,
        initialSchedule: config.initialSchedule,
        theme: config.theme,
        hostTheme: () =>
          theme.theme() === 'DARK' ? 'dark' : theme.theme() === 'LIGHT' ? 'light' : 'system',
        adapter: inject(CardNestDropboxAdapter),
      };
    }),
  ],
  templateUrl: './dropbox-sync.html',
  styleUrl: './dropbox-sync.scss',
})
export class CardNestDropboxPage {
  readonly sync = inject(DropboxSyncService);
  readonly adapter = inject(CardNestDropboxAdapter);
  readonly database = inject(SqliteDatabase);
  readonly appLock = inject(AppLockService);
  readonly pin = inject(ApplicationPinService);
  readonly consent = signal(false);
  readonly appPin = signal('');
  readonly authorizing = signal(false);
  readonly accessError = signal('');

  constructor() {
    effect(() => {
      if (!this.database.ready() || this.appLock.locked() || !this.appLock.foreground()) {
        this.endAccess();
      }
    });
    inject(DestroyRef).onDestroy(() => this.adapter.revoke());
  }

  async authorize(event: Event): Promise<void> {
    event.preventDefault();
    if (this.authorizing()) return;
    this.authorizing.set(true);
    this.accessError.set('');
    try {
      await this.adapter.authorize(this.consent(), this.appPin());
    } catch (error: unknown) {
      this.accessError.set(error instanceof Error ? error.message : 'Authorization failed.');
    } finally {
      this.appPin.set('');
      this.authorizing.set(false);
    }
  }

  endAccess(): void {
    this.adapter.revoke();
    this.sync.cancel();
    this.sync.dismissRestore();
    // Do not retain a password callback from a destroyed panel.
    this.sync.setForegroundSchedule({
      ...this.sync.config.initialSchedule!,
      frequency: 'manual',
    });
    this.consent.set(false);
    this.appPin.set('');
  }
}

import { effect, inject, Injectable, signal } from '@angular/core';
import { DropboxSyncService, provideDropboxSync } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { ThemeService } from '../../core/services/theme.service';
import { CardNestDropboxAdapter } from './dropbox-adapter';

export function provideCardNestDropboxSession() {
  return [
    CardNestDropboxAdapter,
    ...provideDropboxSync(() => {
      const config = inject(APP_ENVIRONMENT).dropboxSync!;
      const theme = inject(ThemeService);
      return {
        appName: config.appName,
        appKey: config.appKey,
        enabled: config.enabled && config.webPilot,
        namespace: config.namespace,
        directory: config.directory,
        prefix: config.prefix,
        extension: config.extension,
        redirectUri: config.redirectUri,
        passwordProtection: config.passwordProtection,
        compressionEnabled: config.compressionEnabled,
        maximumBytes: config.maximumBytes,
        maxDecodedBackupBytes: config.maxDecodedBackupBytes,
        passwordPolicy: { minimumLength: 16, maximumLength: 128, rejectWeakPasswords: true },
        initialSchedule: config.initialSchedule,
        theme: config.theme,
        hostTheme: () =>
          theme.theme() === 'DARK' ? 'dark' : theme.theme() === 'LIGHT' ? 'light' : 'system',
        adapter: inject(CardNestDropboxAdapter),
      };
    }),
    CardNestDropboxSession,
  ];
}

@Injectable()
export class CardNestDropboxSession {
  readonly sync = inject(DropboxSyncService);
  readonly adapter = inject(CardNestDropboxAdapter);
  private readonly database = inject(SqliteDatabase);
  private readonly pin = inject(ApplicationPinService);
  readonly consent = signal(false);

  constructor() {
    this.sync.setHostAccess(false);
    let dataset = this.database.datasetGeneration();
    let connected = false;
    let hasPin = this.pin.hasPin();
    effect(() => {
      const current = this.database.datasetGeneration();
      const hasAccount = !!this.sync.account();
      const pinConfigured = this.pin.hasPin();
      if (current !== dataset) {
        dataset = current;
        this.consent.set(false);
        this.revoke();
      }
      if (!this.adapter.available() || hasPin !== pinConfigured || (connected && !hasAccount)) {
        this.revoke();
      }
      connected = hasAccount;
      hasPin = pinConfigured;
    });
  }

  async authorize(pin: string): Promise<void> {
    if (!this.sync.config.enabled) throw new Error('Dropbox is unavailable in this build.');
    await this.adapter.authorize(this.consent(), pin);
    if (!this.adapter.authorized()) throw new Error('CardNest authorization was interrupted.');
    this.sync.setHostAccess(true);
  }

  revoke(): void {
    this.adapter.revoke();
    if (this.sync.hostAccess()) this.sync.setHostAccess(false);
  }
}

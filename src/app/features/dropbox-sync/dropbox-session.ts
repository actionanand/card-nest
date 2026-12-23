import { effect, inject, Injectable, linkedSignal } from '@angular/core';
import { DropboxSyncService, provideDropboxSync, type DropboxTransport } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { ThemeService } from '../../core/services/theme.service';
import { CardNestDropboxAdapter } from './dropbox-adapter';

export function provideCardNestDropboxSession(transport?: DropboxTransport) {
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
        passwordPolicy: config.passwordPolicy,
        initialSchedule: config.initialSchedule,
        theme: config.theme,
        hostTheme: () =>
          theme.theme() === 'DARK' ? 'dark' : theme.theme() === 'LIGHT' ? 'light' : 'system',
        adapter: inject(CardNestDropboxAdapter),
      };
    }, transport),
    CardNestDropboxSession,
  ];
}

@Injectable()
export class CardNestDropboxSession {
  readonly sync = inject(DropboxSyncService);
  readonly adapter = inject(CardNestDropboxAdapter);
  private readonly database = inject(SqliteDatabase);
  private readonly pin = inject(ApplicationPinService);
  readonly consent = linkedSignal({
    source: this.database.datasetGeneration,
    computation: () => false,
  });

  constructor() {
    this.sync.setHostAccess(false);
    let dataset = this.database.datasetGeneration();
    let connected = false;
    let credential = this.pin.credentialRevision();
    effect(() => {
      const current = this.database.datasetGeneration();
      const hasAccount = !!this.sync.account();
      const pinRevision = this.pin.credentialRevision();
      if (
        current !== dataset ||
        pinRevision !== credential ||
        !this.adapter.available() ||
        (connected && !hasAccount)
      ) {
        this.revoke();
      }
      dataset = current;
      connected = hasAccount;
      credential = pinRevision;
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

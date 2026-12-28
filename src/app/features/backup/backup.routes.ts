import { inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import type { Routes } from '@angular/router';
import { provideBackup } from '@ng-ar/backup-ui';
import { CARDNEST_APP_NAME, backupFile } from '../../../environments/dropbox.config';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import { decodeLegacyBackup } from '../../core/services/legacy-backup-decode';
import { CardNestBackup } from './card-nest-backup';
import { BackupPage } from './backup';

export function backupRoutes(): Routes {
  const environment = inject(APP_ENVIRONMENT).dropboxSync;
  return [
    {
      path: '',
      providers: provideBackup({
        appName: CARDNEST_APP_NAME,
        namespace: environment?.namespace ?? 'cardnest',
        prefix: CARDNEST_APP_NAME,
        extension: backupFile.extension,
        adapter: inject(CardNestBackup),
        initialHostAccess: false,
        manual: {
          passwordPolicy: environment?.passwordPolicy,
          nativeFiles: {},
          legacyExtensions: backupFile.legacyExtensions,
          legacyDecode: decodeLegacyBackup,
        },
        dropbox:
          environment?.enabled && Capacitor.getPlatform() === 'web' ? environment : undefined,
      }),
      children: [
        { path: '', pathMatch: 'full', component: BackupPage },
        { path: 'callback', component: BackupPage },
      ],
    },
  ];
}

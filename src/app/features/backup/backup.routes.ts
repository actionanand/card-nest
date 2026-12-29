import { inject } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import type { Routes } from '@angular/router';
import { provideBackup } from '@ng-ar/backup-ui';
import {
  CARDNEST_APP_NAME,
  backupFile,
  backupPasswordPolicy,
} from '../../../environments/dropbox.config';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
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
          passwordPolicy: backupPasswordPolicy,
          passwordProtection: true,
          requireEncryptedRestore: true,
          compressionEnabled: true,
          restoreExtensions: [backupFile.extension],
          nativeFiles: {},
        },
        dropbox:
          environment?.enabled && ['web', 'android'].includes(Capacitor.getPlatform())
            ? environment
            : undefined,
      }),
      component: BackupPage,
    },
  ];
}

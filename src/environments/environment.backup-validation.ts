import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { createDropboxEnvironment } from './dropbox.config';

export const environment: AppEnvironment = {
  ...production,
  announcements: undefined,
  backupValidation: true,
  dropboxSync: createDropboxEnvironment({
    enabled: false,
    webPilot: false,
    appKey: '',
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

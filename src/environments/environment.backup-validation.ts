import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { CARDNEST_VALIDATION_DROPBOX_DIRECTORY, createDropboxEnvironment } from './dropbox.config';

export const environment: AppEnvironment = {
  ...production,
  announcements: undefined,
  backupValidation: true,
  dropboxSync: createDropboxEnvironment({
    enabled: false,
    webPilot: false,
    appKey: '',
    namespace: 'cardnest-test',
    directory: CARDNEST_VALIDATION_DROPBOX_DIRECTORY,
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

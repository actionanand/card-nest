import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { createDropboxEnvironment } from './dropbox.config';

/** Public GitHub Pages build; retain the existing hosted backup identity. */
export const environment = {
  ...production,
  backupValidation: false,
  dropboxSync: createDropboxEnvironment({
    // Inject the existing DROPBOX_APP_KEY in the Pages workflow.
    appKey: 'DROPBOX_APP_KEY_PLACEHOLDER',
    enabled: true,
    webPilot: false,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
} satisfies AppEnvironment;

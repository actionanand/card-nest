import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { createDropboxEnvironment } from './dropbox.config';

/** Public Pages build: inherit normal app features; isolate only Dropbox storage. */
export const environment: AppEnvironment = {
  ...production,
  dropboxSync: createDropboxEnvironment({
    // CI replaces this for Pages; replace locally for a hosted-test build.
    appKey: 'DROPBOX_APP_KEY_PLACEHOLDER',
    enabled: true,
    webPilot: true,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

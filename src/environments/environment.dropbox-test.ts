import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { createDropboxEnvironment } from './dropbox.config';

/** Explicitly selected browser validation build; never the public Pages deployment. */
export const environment: AppEnvironment = {
  ...production,
  dropboxSync: createDropboxEnvironment({
    // Inject the isolated test app key for an explicitly selected validation build.
    appKey: 'DROPBOX_APP_KEY_PLACEHOLDER',
    enabled: true,
    webPilot: true,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

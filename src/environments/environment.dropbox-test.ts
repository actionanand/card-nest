import type { AppEnvironment } from './environment.model';
import { environment as production } from './environment.production';
import { createDropboxEnvironment } from './dropbox.config';

/** Explicit Pages pilot: the real production dataset remains disabled. */
export const environment: AppEnvironment = {
  ...production,
  dropboxSync: createDropboxEnvironment({
    enabled: true,
    webPilot: true,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

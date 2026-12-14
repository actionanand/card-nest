import { AppEnvironment } from './environment.model';
import { createDropboxEnvironment } from './dropbox.config';
export const environment: AppEnvironment = {
  smsPageSize: 200,
  rescanOnParserUpgrade: false,
  maxWallets: 15,
  parkingHistoryLimit: 100,
  seedDemoData: false,
  dropboxSync: createDropboxEnvironment({
    // Keep disabled until the CardNest adapters and live tests are approved.
    enabled: false,
    webPilot: false,
    namespace: 'cardnest',
    directory: '/cardnest-managed-backups',
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

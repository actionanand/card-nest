import { AppEnvironment } from './environment.model';
import { createDropboxEnvironment } from './dropbox.config';
export const environment: AppEnvironment = {
  smsPageSize: 200,
  rescanOnParserUpgrade: false,
  maxWallets: 15,
  parkingHistoryLimit: 100,
  seedDemoData: false,
  dropboxSync: createDropboxEnvironment({
    // Development may opt in when a valid app key is supplied.
    enabled: true,
    webPilot: true,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'http://localhost:3028/dropbox/callback',
  }),
};

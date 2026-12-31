import { announcementConfig } from './announcements.config';
import { AppEnvironment } from './environment.model';
import { createDropboxEnvironment } from './dropbox.config';
export const environment: AppEnvironment = {
  announcements: announcementConfig,
  smsPageSize: 200,
  rescanOnParserUpgrade: false,
  maxWallets: 15,
  parkingHistoryLimit: 100,
  seedDemoData: false,
  dropboxSync: createDropboxEnvironment({
    // Replace locally with your Dropbox App key for npm run develop.
    appKey: 'DROPBOX_APP_KEY_PLACEHOLDER',
    // Development may opt in when a valid app key is supplied.
    enabled: true,
    webPilot: true,
    namespace: 'cardnest-test',
    directory: '/cardnest-managed-test-backups',
    redirectUri: 'http://localhost:3028/dropbox/callback',
  }),
};

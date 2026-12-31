import { announcementConfig } from './announcements.config';
import { AppEnvironment } from './environment.model';
import { CARDNEST_SHARED_DROPBOX_DIRECTORY, createDropboxEnvironment } from './dropbox.config';
export const environment: AppEnvironment = {
  announcements: announcementConfig,
  smsPageSize: 200,
  rescanOnParserUpgrade: false,
  maxWallets: 15,
  parkingHistoryLimit: 100,
  seedDemoData: false,
  dropboxSync: createDropboxEnvironment({
    // CI replaces this with the DROPBOX_APP_KEY repository secret before building.
    appKey: 'DROPBOX_APP_KEY_PLACEHOLDER',
    // Keep disabled until the CardNest adapters and live tests are approved.
    enabled: false,
    webPilot: false,
    namespace: 'cardnest',
    directory: CARDNEST_SHARED_DROPBOX_DIRECTORY,
    redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
  }),
};

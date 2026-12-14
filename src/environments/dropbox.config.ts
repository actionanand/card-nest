import { DROPBOX_APP_KEY } from './dropbox-key.generated';
import type { DropboxEnvironment } from './environment.model';

export const CARDNEST_APP_NAME = 'CardNest';

type DropboxTarget = Pick<
  DropboxEnvironment,
  'enabled' | 'webPilot' | 'namespace' | 'directory' | 'redirectUri'
>;

/**
 * The app key grants access to the registered App Folder. The display name
 * and filename prefix share the app name; dataset identities stay stable.
 * The directory is relative to that authorized root, not /Apps/CardNest.
 */
export function createDropboxEnvironment(target: DropboxTarget): DropboxEnvironment {
  return {
    ...target,
    enabled: target.enabled && !!DROPBOX_APP_KEY,
    appName: CARDNEST_APP_NAME,
    appKey: DROPBOX_APP_KEY,
    prefix: CARDNEST_APP_NAME,
    extension: 'bkcn',
    retentionCount: 2,
    retentionScope: 'managed-directory',
    passwordProtection: true,
    showAndroidSizeSettings: false,
    showAndroidRetentionSettings: false,
    initialSchedule: {
      frequency: 'manual',
      time: '03:00',
      weekday: 7,
      network: 'connected',
    },
    theme: 'host',
  };
}

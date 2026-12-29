import type { DropboxEnvironment } from './environment.model';

export const CARDNEST_APP_NAME = 'CardNest';

export const backupFile = {
  extension: 'bkcn',
} as const;

export const backupPasswordPolicy: DropboxEnvironment['passwordPolicy'] = {
  minimumLength: 16,
  maximumLength: 128,
  rejectWeakPasswords: true,
};

type DropboxTarget = Pick<
  DropboxEnvironment,
  'enabled' | 'webPilot' | 'appKey' | 'namespace' | 'directory' | 'redirectUri'
>;

/**
 * The app key identifies the registered Dropbox app. The display name
 * and filename prefix share the app name; dataset identities stay stable.
 * The directory is relative to that authorized root, not /Apps/CardNest.
 */
export function createDropboxEnvironment(target: DropboxTarget): DropboxEnvironment {
  const suppliedKey = target.appKey.trim();
  // Unreplaced placeholders, blank values and malformed keys must not enable OAuth.
  const appKey = /^[a-z0-9]{15}$/.test(suppliedKey) ? suppliedKey : '';
  return {
    ...target,
    enabled: target.enabled && !!appKey,
    appName: CARDNEST_APP_NAME,
    appKey,
    prefix: CARDNEST_APP_NAME,
    extension: backupFile.extension,
    retentionCount: 2,
    retentionScope: 'managed-directory',
    passwordProtection: true,
    passwordPolicy: backupPasswordPolicy,
    compressionEnabled: true,
    requireEncryptedRestore: true,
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

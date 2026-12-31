import type { AnnouncementEnvironment } from './announcements.config';
import type { BackupSuiteConfig } from '@ng-ar/backup-ui';

type DropboxSyncConfig = NonNullable<BackupSuiteConfig['dropbox']>;

type DropboxBrowserConfig = Required<
  Pick<
    DropboxSyncConfig,
    | 'enabled'
    | 'appKey'
    | 'namespace'
    | 'directory'
    | 'prefix'
    | 'extension'
    | 'redirectUri'
    | 'passwordProtection'
    | 'requireEncryptedRestore'
    | 'passwordPolicy'
    | 'compressionEnabled'
    | 'initialSchedule'
    | 'theme'
  >
>;

type DropboxNativeConfig = Required<
  Pick<
    DropboxSyncConfig,
    'retentionCount' | 'retentionScope' | 'showAndroidSizeSettings' | 'showAndroidRetentionSettings'
  >
>;

export interface DropboxEnvironment extends DropboxBrowserConfig, DropboxNativeConfig {
  readonly appName: string;
  /** Explicit, test-only browser integration; not native registration. */
  readonly webPilot: boolean;
}

export interface AppEnvironment {
  readonly announcements?: AnnouncementEnvironment;
  readonly smsPageSize: number;
  readonly rescanOnParserUpgrade: boolean;
  readonly maxWallets: number;
  readonly parkingHistoryLimit: number;
  /** Only eligible first-run initialization may consume this flag. Never a reset. */
  readonly seedDemoData: boolean;
  /** Optional for injected test environments; configured in both app builds. */
  readonly dropboxSync?: DropboxEnvironment;
  readonly backupValidation?: boolean;
}

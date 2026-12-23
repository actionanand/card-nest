import type { DropboxSyncConfig } from '@ng-ar/dropbox-sync';

type DropboxBrowserConfig = Required<
  Pick<
    DropboxSyncConfig,
    | 'enabled'
    | 'appName'
    | 'appKey'
    | 'namespace'
    | 'directory'
    | 'prefix'
    | 'extension'
    | 'redirectUri'
    | 'passwordProtection'
    | 'passwordPolicy'
    | 'compressionEnabled'
    | 'maximumBytes'
    | 'maxDecodedBackupBytes'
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
  /** Explicit, test-only browser integration; not native registration. */
  readonly webPilot: boolean;
}

export interface AppEnvironment {
  readonly smsPageSize: number;
  readonly rescanOnParserUpgrade: boolean;
  readonly maxWallets: number;
  readonly parkingHistoryLimit: number;
  /** Only eligible first-run initialization may consume this flag. Never a reset. */
  readonly seedDemoData: boolean;
  /** Optional for injected test environments; configured in both app builds. */
  readonly dropboxSync?: DropboxEnvironment;
}

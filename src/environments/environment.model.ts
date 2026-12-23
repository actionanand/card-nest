export interface DropboxEnvironment {
  readonly enabled: boolean;
  /** Explicit, test-only browser integration; not native registration. */
  readonly webPilot: boolean;
  readonly appName: string;
  readonly appKey: string;
  readonly namespace: string;
  readonly directory: string;
  readonly prefix: string;
  readonly extension: string;
  readonly redirectUri: string;
  readonly retentionCount: number;
  readonly retentionScope: 'owned-only' | 'managed-directory';
  readonly passwordProtection: boolean;
  readonly compressionEnabled: boolean;
  readonly maximumBytes: number;
  readonly maxDecodedBackupBytes: number;
  readonly showAndroidSizeSettings: boolean;
  readonly showAndroidRetentionSettings: boolean;
  readonly initialSchedule: {
    readonly frequency: 'off' | 'manual' | 'daily' | 'weekly';
    readonly time: string;
    readonly weekday: number;
    readonly network: 'connected' | 'unmetered' | 'wifi';
  };
  readonly theme: 'host' | 'system' | 'light' | 'dark';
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

/** Public, read-only announcement source. No app or user secrets belong here. */
export interface AnnouncementEnvironment {
  readonly enabled: boolean;
  readonly apiBaseUrl: string;
  readonly appId: string;
  readonly language: string;
  readonly includeShared: boolean;
  readonly requestTimeoutMs: number;
  readonly minimumRefreshIntervalMs: number;
  readonly maxCacheAgeDays: number;
}

export const announcementConfig: AnnouncementEnvironment = {
  enabled: true,
  apiBaseUrl: 'https://raw.githubusercontent.com/actionanand/ar-app-announcements/master/',
  appId: 'card-nest',
  language: 'en',
  includeShared: true,
  requestTimeoutMs: 10_000,
  minimumRefreshIntervalMs: 60_000,
  maxCacheAgeDays: 7,
};

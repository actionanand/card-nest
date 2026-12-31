import { announcementConfig } from './announcements.config';
import { environment as production } from './environment.production';
import { environment as development } from './environment.development';
import { environment as pages } from './environment.dropbox-test';
import { environment as backupValidation } from './environment.backup-validation';

describe('announcement build environments', () => {
  it('inherits the same announcement settings in production, development and the hosted Pages pilot', () => {
    expect(announcementConfig.enabled).toBe(true);
    for (const environment of [production, development, pages]) {
      expect(environment.announcements).toBe(announcementConfig);
      expect(environment.announcements).toMatchObject({
        appId: 'card-nest',
        includeShared: true,
      });
    }
    expect(pages.dropboxSync).toMatchObject({
      webPilot: true,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
    });
    expect(production.dropboxSync?.enabled).toBe(false);
  });

  it('does not consume the live feeds in the isolated backup-validation fixture', () => {
    expect(backupValidation.announcements).toBeUndefined();
  });
});

import { describe, expect, it } from 'vitest';
// Import the concrete files: Angular replaces ./environment during development tests.
import { environment as production } from './environment.production';
import { environment as development } from './environment.development';
import { environment as hostedTest } from './environment.dropbox-test';
import { CARDNEST_APP_NAME } from './dropbox.config';
import { DROPBOX_APP_KEY } from './dropbox-key.generated';

describe('Dropbox build environment', () => {
  it('shares the app identity and backup policy without a configured size cap', () => {
    for (const config of [production.dropboxSync!, development.dropboxSync!, hostedTest.dropboxSync!]) {
      expect(config.appName).toBe(CARDNEST_APP_NAME);
      expect(config.prefix).toBe(CARDNEST_APP_NAME);
      expect(config.extension).toBe('bkcn');
      expect(config.retentionCount).toBe(2);
      expect(config.retentionScope).toBe('managed-directory');
      expect(config.passwordProtection).toBe(true);
      expect(config.showAndroidSizeSettings).toBe(false);
      expect(config.showAndroidRetentionSettings).toBe(false);
      expect(config).not.toHaveProperty('maximumBytes');
    }
  });

  it('isolates test backups and keeps production gated', () => {
    expect(production.dropboxSync).toMatchObject({
      enabled: false,
      webPilot: false,
      namespace: 'cardnest',
      directory: '/cardnest-managed-backups',
      redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
    });
    expect(development.dropboxSync).toMatchObject({
      enabled: !!DROPBOX_APP_KEY,
      webPilot: true,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
      redirectUri: 'http://localhost:3028/dropbox/callback',
    });
    expect(hostedTest.dropboxSync).toMatchObject({
      enabled: !!DROPBOX_APP_KEY,
      webPilot: true,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
      redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
    });
  });
});

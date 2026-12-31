import { describe, expect, it } from 'vitest';
// Import the concrete files: Angular replaces ./environment during development tests.
import { environment as production } from './environment.production';
import { environment as development } from './environment.development';
import { environment as pages } from './environment.github-pages';
import { environment as hostedTest } from './environment.dropbox-test';
import { CARDNEST_APP_NAME, createDropboxEnvironment } from './dropbox.config';

const testTarget = {
  enabled: true,
  webPilot: true,
  appKey: 'abc123def456ghi',
  namespace: 'cardnest-test',
  directory: '/cardnest-managed-test-backups',
  redirectUri: 'http://localhost:3028/dropbox/callback',
};

describe('Dropbox app key configuration', () => {
  it.each(['', ' ', 'DROPBOX_APP_KEY_PLACEHOLDER', 'bad-value', 'a'.repeat(14), 'a'.repeat(16)])(
    'keeps Dropbox disabled with an unconfigured or malformed key: %s',
    (appKey) => {
      expect(createDropboxEnvironment({ ...testTarget, appKey })).toMatchObject({
        appKey: '',
        enabled: false,
      });
    },
  );

  it('uses the directly supplied environment key and trims surrounding whitespace', () => {
    expect(createDropboxEnvironment({ ...testTarget, appKey: ' abc123def456ghi ' })).toMatchObject({
      appKey: testTarget.appKey,
      enabled: true,
    });
  });

  it('does not enable a disabled environment when a valid key is supplied', () => {
    expect(createDropboxEnvironment({ ...testTarget, enabled: false })).toMatchObject({
      appKey: testTarget.appKey,
      enabled: false,
    });
  });
});

describe('Dropbox build environment', () => {
  it('shares app identity and compression policy without application-imposed size limits', () => {
    for (const config of [
      production.dropboxSync!,
      development.dropboxSync!,
      hostedTest.dropboxSync!,
      pages.dropboxSync,
    ]) {
      expect(config.appName).toBe(CARDNEST_APP_NAME);
      expect(config.prefix).toBe(CARDNEST_APP_NAME);
      expect(config.extension).toBe('bkcn');
      expect(config.retentionCount).toBe(2);
      expect(config.retentionScope).toBe('managed-directory');
      expect(config.passwordProtection).toBe(true);
      expect(config.showAndroidSizeSettings).toBe(false);
      expect(config.showAndroidRetentionSettings).toBe(false);
      expect(config.compressionEnabled).toBe(true);
      expect(config).not.toHaveProperty('maximumBytes');
      expect(config).not.toHaveProperty('maxDecodedBackupBytes');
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
      enabled: !!development.dropboxSync!.appKey,
      webPilot: true,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
      redirectUri: 'http://localhost:3028/dropbox/callback',
    });
    expect(hostedTest.dropboxSync).toMatchObject({
      enabled: !!hostedTest.dropboxSync!.appKey,
      webPilot: true,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
      redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
    });
  });
  it('keeps the public web Dropbox account and backup directory with no validation-only prompt', () => {
    expect(pages.backupValidation).toBe(false);
    expect(pages.dropboxSync).toMatchObject({
      enabled: !!pages.dropboxSync.appKey,
      webPilot: false,
      namespace: 'cardnest-test',
      directory: '/cardnest-managed-test-backups',
      redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
    });
    const configured = createDropboxEnvironment({
      ...pages.dropboxSync,
      enabled: true,
      appKey: testTarget.appKey,
    });
    expect(configured.enabled).toBe(true);
    expect(configured.webPilot).toBe(false);
    expect(configured.passwordProtection).toBe(true);
    expect(configured.requireEncryptedRestore).toBe(true);
    expect(hostedTest.backupValidation).toBe(true);
  });
});

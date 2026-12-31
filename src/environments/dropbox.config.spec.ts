import { describe, expect, it } from 'vitest';
// Import the concrete files: Angular replaces ./environment during development tests.
import { environment as production } from './environment.production';
import { environment as development } from './environment.development';
import { environment as pages } from './environment.github-pages';
import { environment as hostedTest } from './environment.dropbox-test';
import {
  CARDNEST_APP_NAME,
  CARDNEST_SHARED_DROPBOX_DIRECTORY,
  CARDNEST_VALIDATION_DROPBOX_DIRECTORY,
  createDropboxEnvironment,
  dropboxForPlatform,
} from './dropbox.config';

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
      directory: CARDNEST_SHARED_DROPBOX_DIRECTORY,
      redirectUri: 'https://actionanand.github.io/card-nest/dropbox/callback',
    });
    expect(development.dropboxSync).toMatchObject({
      enabled: !!development.dropboxSync!.appKey,
      webPilot: true,
      namespace: 'cardnest-validation',
      directory: CARDNEST_VALIDATION_DROPBOX_DIRECTORY,
      redirectUri: 'http://localhost:3028/dropbox/callback',
    });
    expect(hostedTest.dropboxSync).toMatchObject({
      enabled: !!hostedTest.dropboxSync!.appKey,
      webPilot: true,
      namespace: 'cardnest-validation',
      directory: CARDNEST_VALIDATION_DROPBOX_DIRECTORY,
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

describe('Dropbox platform settings', () => {
  const config = createDropboxEnvironment({ ...testTarget, webPilot: false });

  it('passes unlimited browser settings without the Android-only fields rejected by the published engine', () => {
    const web = dropboxForPlatform(config, 'web');
    expect(web).toMatchObject({
      enabled: true,
      directory: config.directory,
      passwordProtection: true,
      requireEncryptedRestore: true,
      extension: 'bkcn',
    });
    for (const key of [
      'retentionCount',
      'retentionScope',
      'showAndroidSizeSettings',
      'showAndroidRetentionSettings',
    ]) {
      expect(web).not.toHaveProperty(key);
    }
  });

  it('keeps the native two-backup policy and blocks unsupported or disabled platforms', () => {
    expect(dropboxForPlatform(config, 'android')).toEqual(config);
    expect(dropboxForPlatform(config, 'ios')).toBeUndefined();
    expect(dropboxForPlatform(undefined, 'web')).toBeUndefined();
    expect(dropboxForPlatform({ ...config, enabled: false }, 'android')).toBeUndefined();
    expect(dropboxForPlatform({ ...config, enabled: false }, 'web')).toBeUndefined();
  });

  it('shares the remote directory between public web and native production without changing local credential identities', () => {
    expect(production.dropboxSync!.directory).toBe(pages.dropboxSync.directory);
    expect(production.dropboxSync!.namespace).toBe('cardnest');
    expect(pages.dropboxSync.namespace).toBe('cardnest-test');
    expect(development.dropboxSync!.directory).not.toBe(pages.dropboxSync.directory);
    expect(hostedTest.dropboxSync!.directory).not.toBe(pages.dropboxSync.directory);
  });
});

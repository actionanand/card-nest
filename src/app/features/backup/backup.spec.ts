import { Capacitor } from '@capacitor/core';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BackupSuiteAccess, provideBackup } from '@ng-ar/backup-ui';
import { ManualBackupService } from '@ng-ar/manual-backup';
import { DropboxSyncService, MockDropboxTransport } from '@ng-ar/dropbox-sync';
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { CardNestBackup } from './card-nest-backup';
import { createDropboxEnvironment, dropboxForPlatform } from '../../../environments/dropbox.config';
import { PROTECTED_CARD_RESTORE_NOTICE } from '../../core/data/backup-schema';

// Angular can preload Capacitor in the clean CI runner. Give the browser
// integration and its imported adapters the same platform module before setup.
vi.hoisted(() => vi.resetModules());
describe('CardNest backup suite integration', () => {
  const currentPassword = 'CardNest synthetic cloud passphrase';
  const originalPassword = 'CardNest synthetic file passphrase';
  const newPassword = 'CardNest new synthetic file passphrase';
  const data = '{"synthetic":"CardNest receipt JPEG bytes"}';
  const lock = signal(false);
  const credential = signal(0);
  const hasPin = signal(false);
  const credentialLoaded = signal(true);
  const verifyPin = vi.fn<(pin: string) => Promise<boolean>>();
  const lockRevision = signal(0);
  const dataset = signal(0);
  const controller = new AbortController();
  const replace = vi.fn();
  const adapter: import('@ng-ar/backup-ui').BackupDataAdapter = {
    snapshot: (signal) => TestBed.inject(CardNestBackup).snapshot(signal),
    preview: (file, signal) => TestBed.inject(CardNestBackup).preview(file, signal),
    applyRestore: async (file, mode, revision, signal) => {
      const backup = TestBed.inject(CardNestBackup);
      // Observe the reviewed payload without reloading the test application.
      signal.throwIfAborted();
      if (!backup.authorized() || mode !== 'replace') throw new Error('Access denied');
      await replace(await file.text(), revision);
    },
  };
  let manual: ManualBackupService;
  let cloud: DropboxSyncService;
  let suite: BackupSuiteAccess;
  let backup: CardNestBackup;
  let delivered: Blob | undefined;
  let mockCloud: MockDropboxTransport;

  beforeEach(() => {
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('web');
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    lock.set(false);
    credential.set(0);
    hasPin.set(false);
    credentialLoaded.set(true);
    verifyPin.mockReset();
    lockRevision.set(0);
    dataset.set(0);
    replace.mockReset();
    delivered = undefined;
    mockCloud = new MockDropboxTransport('Synthetic Dropbox account');
    localStorage.clear();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('Blob', NodeBlob);
    vi.stubGlobal('File', NodeFile);
    vi.stubGlobal(
      'URL',
      class extends URL {
        static override createObjectURL(blob: Blob): string {
          delivered = blob;
          return 'blob:synthetic';
        }
        static override revokeObjectURL = vi.fn<(url: string) => void>();
      },
    );
    vi.stubGlobal('CompressionStream', undefined);
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    TestBed.configureTestingModule({
      providers: [
        ...provideBackup(
          {
            appName: 'CardNest',
            prefix: 'CardNest',
            adapter,
            extension: 'bkcn',
            initialHostAccess: false,
            manual: {
              requireEncryptedRestore: true,
              restoreExtensions: ['bkcn'],
              compressionEnabled: false,
            },
            dropbox: {
              ...dropboxForPlatform(
                createDropboxEnvironment({
                  enabled: true,
                  appKey: 'abc123def456ghi',
                  directory: '/cardnest-managed-test-backups',
                  namespace: 'cardnest-test',
                  redirectUri: 'http://localhost:3028/dropbox/callback',
                  webPilot: false,
                }),
                'web',
              )!,
              // Keep the synthetic byte-array fixtures compatible.
              compressionEnabled: false,
              passwordPolicy: undefined,
            },
          },
          mockCloud,
        ),
        {
          provide: SqliteDatabase,
          useValue: {
            ready: signal(true),
            replacingDataset: signal(false),
            datasetGeneration: dataset,
            exportBackupSnapshot: vi
              .fn()
              .mockResolvedValue({ bytes: new Blob([data]), revision: '42' }),
            inspectBackup: vi
              .fn()
              .mockResolvedValue({ tables: 4, cards: 1, transactions: 1, receipts: 1 }),
          },
        },
        { provide: AppLockService, useValue: { locked: lock, lockRevision } },
        {
          provide: ApplicationPinService,
          useValue: { hasPin, verifyPin, credentialLoaded, credentialRevision: credential },
        },
      ],
    });
    backup = TestBed.inject(CardNestBackup);
    manual = TestBed.inject(ManualBackupService);
    cloud = TestBed.inject(DropboxSyncService);
    suite = TestBed.inject(BackupSuiteAccess);
  });

  afterEach(() => {
    suite.setHostAccess(false);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts both engines closed and retires captured host grants when CardNest locks or changes PIN', async () => {
    expect(manual.hostAccess()).toBe(false);
    expect(cloud.hostAccess()).toBe(false);
    await expect(backup.snapshot(controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    await backup.authorize('');
    suite.setHostAccess(true);
    expect(manual.hostAccess()).toBe(true);
    lock.set(true);
    lockRevision.update((value) => value + 1);
    lock.set(false);
    await expect(backup.snapshot(controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    await backup.authorize('');
    credential.update((value) => value + 1);
    await expect(backup.snapshot(controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    await backup.authorize('');
    dataset.update((value) => value + 1);
    await expect(backup.snapshot(controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('fails closed if PIN preferences have not been read successfully', async () => {
    credentialLoaded.set(false);
    expect(backup.available()).toBe(false);
    await expect(backup.authorize('')).rejects.toMatchObject({ code: 'permission' });
    expect(backup.authorized()).toBe(false);
    credentialLoaded.set(true);
    await backup.authorize('');
    expect(backup.authorized()).toBe(true);
  });

  it('remembers validation consent across route retirement without retaining host access', async () => {
    expect(backup.validationConfirmed()).toBe(false);
    await backup.authorize('', true);
    expect(backup.validationConfirmed()).toBe(true);
    backup.revoke(true);
    expect(backup.validationConfirmed()).toBe(true);
    expect(backup.authorized()).toBe(false);
    await expect(backup.snapshot(controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    await backup.authorize('');
    expect(backup.authorized()).toBe(true);
    expect(backup.validationConfirmed()).toBe(true);
  });

  it.each([dataset, credential, lockRevision])(
    'invalidates validation consent when its dataset or security scope changes',
    async (revision) => {
      await backup.authorize('', true);
      expect(backup.validationConfirmed()).toBe(true);
      revision.update((value) => value + 1);
      expect(backup.validationConfirmed()).toBe(false);
      expect(backup.authorized()).toBe(false);
    },
  );

  it('does not remember test consent after a failed PIN check', async () => {
    hasPin.set(true);
    verifyPin.mockResolvedValue(false);
    await expect(backup.authorize('synthetic-invalid-pin', true)).rejects.toThrow('incorrect');
    expect(backup.validationConfirmed()).toBe(false);
    expect(backup.authorized()).toBe(false);
  });

  it('retires a delayed PIN response on route exit without cancelling a newer grant', async () => {
    hasPin.set(true);
    let finishVerification!: (verified: boolean) => void;
    const firstVerification = new Promise<boolean>((resolve) => {
      finishVerification = resolve;
    });
    verifyPin.mockReturnValueOnce(firstVerification).mockResolvedValueOnce(true);
    const pending = backup.authorize('synthetic-old-pin');

    backup.revoke(true);
    await backup.authorize('synthetic-current-pin');
    finishVerification(true);

    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(backup.authorized()).toBe(true);
  });

  it('adds the protected card warning to the existing restore review', async () => {
    await backup.authorize('');
    const result = await backup.preview(new Blob([data]), controller.signal);
    expect(result.details).toContain(PROTECTED_CARD_RESTORE_NOTICE);
    expect(result.canReplace).toBe(true);
    expect(replace).not.toHaveBeenCalled();
  });

  it('creates encrypted .bkcn and retries an older password without changing the saved credential', async () => {
    await backup.authorize('');
    suite.setHostAccess(true);
    await manual.setPassword(originalPassword, originalPassword);
    const prepared = await manual.prepare();
    expect(prepared.filename).toMatch(/\.bkcn$/);
    expect(prepared.encrypted).toBe(true);
    expect(delivered).toBeUndefined();
    await expect(manual.save(prepared.id)).resolves.toBe('download-started');
    expect(await delivered?.text()).not.toContain(data);
    const file = new File([delivered!], prepared.filename);
    const current = await manual.preview(file);
    expect(current).toMatchObject({ canReplace: true, canMerge: false });
    await manual.changePassword(originalPassword, newPassword, newPassword);
    await expect(manual.preview(file)).rejects.toMatchObject({ code: 'wrong-password' });
    await expect(manual.retryPreview('Incorrect synthetic password')).rejects.toMatchObject({
      code: 'wrong-password',
    });
    const historical = await manual.retryPreview(originalPassword);
    await manual.restore(historical.id, 'replace', true);
    expect(replace).toHaveBeenCalledWith(data, '42');
    const next = await manual.prepare();
    await manual.save(next.id);
    await expect(manual.preview(new File([delivered!], next.filename))).resolves.toMatchObject({
      canReplace: true,
    });
  });

  it('rejects plaintext and a disallowed extension before CardNest receives the data', async () => {
    await backup.authorize('');
    suite.setHostAccess(true);
    await manual.setPassword(originalPassword, originalPassword);
    const inspect = TestBed.inject(SqliteDatabase).inspectBackup;
    const prepared = await manual.prepare();
    await manual.save(prepared.id);
    await expect(manual.preview(new File([data], 'renamed.bkcn'))).rejects.toMatchObject({
      code: 'invalid-backup',
    });
    await expect(manual.preview(new File([delivered!], 'unsupported.cnbak'))).rejects.toMatchObject(
      {
        code: 'invalid-backup',
      },
    );
    expect(inspect).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('rejects plaintext Dropbox files before preview or application', async () => {
    await backup.authorize('');
    suite.setHostAccess(true);
    await cloud.connect();
    await cloud.setBrowserSessionPassword(currentPassword, currentPassword);
    const plaintext = await mockCloud.create(
      '/cardnest-managed-test-backups/CardNest.bkcn',
      new Blob([data]),
      controller.signal,
    );
    await expect(cloud.previewRestore(plaintext, currentPassword)).rejects.toMatchObject({
      code: 'invalid-backup',
    });
    expect(TestBed.inject(SqliteDatabase).inspectBackup).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('keeps more than two separately verified encrypted web backups in the shared directory', async () => {
    await backup.authorize('');
    suite.setHostAccess(true);
    await cloud.connect();
    await cloud.setBrowserSessionPassword(currentPassword, currentPassword);
    const upload = vi.spyOn(mockCloud, 'create');
    for (let index = 0; index < 4; index++) {
      await cloud.createBackup();
    }
    expect(upload).toHaveBeenCalledTimes(4);
    const history = await mockCloud.list('/cardnest-managed-test-backups', controller.signal);
    expect(history).toHaveLength(4);
    expect(new Set(history.map((entry) => entry.path)).size).toBe(4);
    for (const [path, bytes] of upload.mock.calls) {
      expect(path).toMatch(/^\/cardnest-managed-test-backups\/.+\.bkcn$/);
      expect(await bytes.text()).not.toContain(data);
    }
  });

  it('cross-restores browser Manual and Dropbox files without mixing saved passwords', async () => {
    await backup.authorize('');
    suite.setHostAccess(true);
    await manual.setPassword(originalPassword, originalPassword);
    await cloud.connect();
    expect(cloud.account()?.name).toBe('Synthetic Dropbox account');
    await cloud.setBrowserSessionPassword(currentPassword, currentPassword);
    const upload = vi.spyOn(mockCloud, 'create');
    await cloud.createBackup();
    expect(upload).toHaveBeenCalledOnce();
    const [path, bytes] = upload.mock.calls[0];
    expect(path).toMatch(/^\/cardnest-managed-test-backups\/.+\.bkcn$/);
    expect(await bytes.text()).not.toContain(data);
    const [entry] = await mockCloud.list('/cardnest-managed-test-backups', controller.signal);
    expect(entry).toBeDefined();
    await cloud.previewRestore(entry, currentPassword);
    await cloud.restore('replace');
    expect(replace).toHaveBeenCalledWith(data, '42');
    const received = await manual.preview(
      new File([bytes], 'CardNest-cloud.bkcn'),
      currentPassword,
    );
    await manual.restore(received.id, 'replace', true);
    expect(replace).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenLastCalledWith(data, '42');

    const prepared = await manual.prepare();
    await manual.save(prepared.id);
    await expect(
      manual.preview(new File([delivered!], prepared.filename), currentPassword),
    ).rejects.toMatchObject({ code: 'wrong-password' });
    const manualEntry = await mockCloud.create(
      '/cardnest-managed-test-backups/CardNest.bkcn',
      delivered!,
      controller.signal,
    );
    await cloud.previewRestore(manualEntry, originalPassword);
    await cloud.restore('replace');
    expect(replace).toHaveBeenCalledTimes(3);
    expect(replace).toHaveBeenLastCalledWith(data, '42');
  });
});

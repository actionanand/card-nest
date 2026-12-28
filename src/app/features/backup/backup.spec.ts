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
import { decodeLegacyBackup } from '../../core/services/legacy-backup-decode';
import { CardNestBackup } from './card-nest-backup';
import { historicalBackups } from './testing/legacy-fixtures';

describe('CardNest backup suite integration', () => {
  const currentPassword = 'CardNest synthetic cloud passphrase';
  const originalPassword = 'CardNest synthetic file passphrase';
  const newPassword = 'CardNest new synthetic file passphrase';
  const data = '{"synthetic":"CardNest receipt JPEG bytes"}';
  const lock = signal(false);
  const credential = signal(0);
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
    lock.set(false);
    credential.set(0);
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
            adapter,
            extension: 'bkcn',
            initialHostAccess: false,
            manual: {
              compressionEnabled: false,
              legacyExtensions: ['cnbak'],
              legacyDecode: decodeLegacyBackup,
            },
            dropbox: {
              enabled: true,
              directory: '/cardnest-managed-test-backups',
              passwordProtection: true,
              compressionEnabled: false,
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
            exportBackupSnapshot: vi.fn().mockResolvedValue({ json: data, revision: '42' }),
            inspectBackup: vi
              .fn()
              .mockResolvedValue({ tables: 4, cards: 1, transactions: 1, receipts: 1 }),
          },
        },
        { provide: AppLockService, useValue: { locked: lock, lockRevision } },
        {
          provide: ApplicationPinService,
          useValue: { hasPin: signal(false), credentialRevision: credential },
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

  it.each(historicalBackups)(
    'uses the original .cnbak passwords for historical version $version',
    async (envelope) => {
      await backup.authorize('');
      suite.setHostAccess(true);
      vi.stubGlobal('DecompressionStream', globalDecompressionStream);
      const file = new File([JSON.stringify(envelope)], 'historical.cnbak');
      await expect(manual.preview(file)).rejects.toMatchObject({ code: 'password-required' });
      const review = await manual.retryPreview('OldSynthetic9!');
      await manual.restore(review.id, 'replace', true);
      expect(replace).toHaveBeenCalledWith(expect.stringContaining('"version":1'), '42');
    },
  );

  it('uses a separate cloud password and sends encrypted data to the isolated Dropbox transport', async () => {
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
    const prepared = await manual.prepare();
    await manual.save(prepared.id);
    await expect(
      manual.preview(new File([delivered!], prepared.filename), currentPassword),
    ).rejects.toMatchObject({ code: 'wrong-password' });
  });
});

const globalDecompressionStream = globalThis.DecompressionStream;

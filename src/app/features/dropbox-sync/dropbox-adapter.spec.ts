import { inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { DropboxSyncService, MockDropboxTransport, provideDropboxSync } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { CardNestDropboxAdapter } from './dropbox-adapter';

describe('CardNest encrypted Dropbox browser pilot', () => {
  const json = '{"format":"cardnest-portable-sqlite","synthetic":"Test merchant only"}';
  const db = {
    ready: signal(true),
    exportDropboxSnapshot: vi.fn(),
    inspectDropboxBackup: vi.fn(),
    restoreBackupJson: vi.fn(),
  };
  const lock = { locked: signal(false), foreground: signal(true) };
  const pin = { hasPin: signal(true), verifyPin: vi.fn() };
  let adapter: CardNestDropboxAdapter;
  let sync: DropboxSyncService;
  let remote: MockDropboxTransport;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('Blob', NodeBlob);
    db.ready.set(true);
    lock.locked.set(false);
    lock.foreground.set(true);
    pin.hasPin.set(true);
    pin.verifyPin.mockImplementation(async (value: string) => value === '1234');
    db.exportDropboxSnapshot.mockResolvedValue({ json, revision: '1' });
    db.inspectDropboxBackup.mockResolvedValue({ tables: 45, cards: 1, transactions: 1 });
    remote = new MockDropboxTransport('Synthetic CardNest account');
    TestBed.configureTestingModule({
      providers: [
        { provide: SqliteDatabase, useValue: db },
        { provide: AppLockService, useValue: lock },
        { provide: ApplicationPinService, useValue: pin },
        CardNestDropboxAdapter,
        ...provideDropboxSync(() => ({
          appName: 'CardNest',
          namespace: 'cardnest-test',
          directory: '/cardnest-managed-test-backups',
          prefix: 'CardNest',
          extension: 'bkcn',
          passwordProtection: true,
          adapter: inject(CardNestDropboxAdapter),
        }), () => remote),
      ],
    });
    adapter = TestBed.inject(CardNestDropboxAdapter);
    sync = TestBed.inject(DropboxSyncService);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });
  it('requires isolated data consent, PIN and a foreground unlocked app', async () => {
    const signal = new AbortController().signal;
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    await expect(adapter.authorize(false, '1234')).rejects.toThrow('Confirm');
    await expect(adapter.authorize(true, '0000')).rejects.toThrow('incorrect');
    await adapter.authorize(true, '1234');
    lock.locked.set(true);
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(db.exportDropboxSnapshot).not.toHaveBeenCalled();
  });
  it('rejects an authorization completing after revocation', async () => {
    let complete!: (value: boolean) => void;
    pin.verifyPin.mockReturnValue(new Promise<boolean>((resolve) => { complete = resolve; }));
    const pending = adapter.authorize(true, '1234');
    adapter.revoke();
    complete(true);
    await expect(pending).rejects.toThrow('interrupted');
    expect(adapter.authorized()).toBe(false);
  });
  it('creates an encrypted bkcn, skips unchanged sync, and previews without replacing data', async () => {
    const password = 'synthetic-long-passphrase';
    await adapter.authorize(true, '1234');
    await sync.connect();
    await expect(sync.createBackup()).rejects.toMatchObject({ code: 'password-required' });
    await sync.createBackup(password, password);
    const file = sync.history()[0];
    expect(file.path).toMatch(/^\/cardnest-managed-test-backups\/CardNest-.*\.bkcn$/);
    const bytes = await remote.download(file, 1024 * 1024, new AbortController().signal);
    expect(await bytes.text()).not.toContain('Test merchant only');
    await sync.syncNow(password, password);
    expect(sync.history()).toHaveLength(1);
    await expect(sync.previewRestore(file, 'wrong-passphrase')).rejects.toBeDefined();
    expect(db.inspectDropboxBackup).not.toHaveBeenCalled();
    await sync.previewRestore(file, password);
    expect(db.inspectDropboxBackup).toHaveBeenCalledWith(json, expect.any(AbortSignal));
    expect(sync.restoreReview()).toMatchObject({ canReplace: false, canMerge: false });
    await expect(sync.restore('replace')).rejects.toMatchObject({ code: 'conflict' });
    expect(db.restoreBackupJson).not.toHaveBeenCalled();
  });
});

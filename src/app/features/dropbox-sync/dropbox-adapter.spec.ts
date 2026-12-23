import { inject, Injector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Blob as NodeBlob } from 'node:buffer';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DropboxSyncService, MockDropboxTransport, provideDropboxSync } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';
import { CardNestDropboxAdapter } from './dropbox-adapter';
import { CardNestDropboxSession } from './dropbox-session';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe('CardNest encrypted Dropbox browser pilot', () => {
  const json = '{"format":"cardnest-portable-sqlite","synthetic":"Test merchant only"}';
  const db = {
    ready: signal(true),
    datasetGeneration: signal(0),
    replacingDataset: signal(false),
    exportDropboxSnapshot: vi.fn(),
    inspectDropboxBackup: vi.fn(),
    restoreBackupJson: vi.fn(),
  };
  const lock = { locked: signal(false), foreground: signal(true) };
  const pin = { hasPin: signal(true), credentialRevision: signal(0), verifyPin: vi.fn() };
  let adapter: CardNestDropboxAdapter;
  let sync: DropboxSyncService;
  let remote: MockDropboxTransport;
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    vi.stubGlobal('Blob', NodeBlob);
    db.ready.set(true);
    db.datasetGeneration.set(0);
    db.replacingDataset.set(false);
    lock.locked.set(false);
    lock.foreground.set(true);
    pin.hasPin.set(true);
    pin.credentialRevision.set(0);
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
        CardNestDropboxSession,
        ...provideDropboxSync(
          () => ({
            appName: 'CardNest',
            namespace: 'cardnest-test',
            directory: '/cardnest-managed-test-backups',
            prefix: 'CardNest',
            extension: 'bkcn',
            enabled: true,
            passwordProtection: true,
            adapter: inject(CardNestDropboxAdapter),
          }),
          () => remote,
        ),
      ],
    });
    adapter = TestBed.inject(CardNestDropboxAdapter);
    sync = TestBed.inject(DropboxSyncService);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
  });
  it('requires isolated data consent, PIN and an unlocked app', async () => {
    const signal = new AbortController().signal;
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    await expect(adapter.authorize(false, '1234')).rejects.toThrow('Confirm');
    await expect(adapter.authorize(true, '0000')).rejects.toThrow('incorrect');
    await adapter.authorize(true, '1234');
    lock.locked.set(true);
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(db.exportDropboxSnapshot).not.toHaveBeenCalled();
  });
  it('allows ordinary tab switching but rejects access after replacement or shutdown', async () => {
    const signal = new AbortController().signal;
    await adapter.authorize(true, '1234');
    lock.foreground.set(false);
    await expect(adapter.snapshot(signal)).resolves.toMatchObject({
      fingerprint: expect.any(String),
    });
    db.replacingDataset.set(true);
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    db.datasetGeneration.update((generation) => generation + 1);
    db.replacingDataset.set(false);
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
    await adapter.authorize(true, '1234');
    db.ready.set(false);
    await expect(adapter.snapshot(signal)).rejects.toMatchObject({ code: 'cancelled' });
  });
  it('rejects an authorization completing after revocation', async () => {
    let complete!: (value: boolean) => void;
    pin.verifyPin.mockReturnValue(
      new Promise<boolean>((resolve) => {
        complete = resolve;
      }),
    );
    const pending = adapter.authorize(true, '1234');
    adapter.revoke();
    complete(true);
    await expect(pending).rejects.toThrow('interrupted');
    expect(adapter.authorized()).toBe(false);
  });
  it.each(['credential', 'dataset'])(
    'rejects PIN verification that outlives its %s',
    async (boundary) => {
      const verification = deferred<boolean>();
      pin.verifyPin.mockReturnValueOnce(verification.promise);
      const pending = adapter.authorize(true, '1234');
      const revision = boundary === 'credential' ? pin.credentialRevision : db.datasetGeneration;
      revision.update((value) => value + 1);
      verification.resolve(true);
      await expect(pending).rejects.toThrow('interrupted');
      expect(adapter.authorized()).toBe(false);
    },
  );

  it('rejects a preview whose Blob read completes after revocation and reauthorization', async () => {
    const read = deferred<string>();
    const blob = new Blob([json]);
    vi.spyOn(blob, 'text').mockReturnValueOnce(read.promise);
    await adapter.authorize(true, '1234');
    const pending = adapter.preview(blob, new AbortController().signal);
    await adapter.authorize(true, '1234');
    read.resolve(json);
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(db.inspectDropboxBackup).not.toHaveBeenCalled();
  });

  it('drops a pending snapshot after dataset replacement even when new access is granted', async () => {
    const read = deferred<{ json: string; revision: string }>();
    db.exportDropboxSnapshot.mockReturnValueOnce(read.promise);
    await adapter.authorize(true, '1234');
    const pending = adapter.snapshot(new AbortController().signal);
    db.datasetGeneration.update((value) => value + 1);
    await adapter.authorize(true, '1234');
    read.resolve({ json, revision: 'old' });
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
  });
  it('starts closed and separates visibility, lock and dataset consent', async () => {
    const session = TestBed.inject(CardNestDropboxSession);
    expect(sync.hostAccess()).toBe(false);
    session.consent.set(true);
    await session.authorize('1234');
    await sync.connect();
    TestBed.tick();
    const schedule = {
      frequency: 'weekly',
      time: '03:00',
      weekday: 6,
      network: 'connected',
    } as const;
    sync.setForegroundSchedule(schedule);
    lock.foreground.set(false);
    TestBed.tick();
    expect(sync.account()?.name).toBe('Synthetic CardNest account');
    expect(sync.hostAccess()).toBe(true);
    lock.locked.set(true);
    TestBed.tick();
    expect(sync.hostAccess()).toBe(false);
    expect(sync.account()).toBeNull();
    expect(sync.schedule()).toEqual(schedule);
    expect(session.consent()).toBe(true);
    lock.locked.set(false);
    await session.authorize('1234');
    db.datasetGeneration.update((generation) => generation + 1);
    TestBed.tick();
    expect(session.consent()).toBe(false);
    expect(adapter.authorized()).toBe(false);
    expect(sync.hostAccess()).toBe(false);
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

  it('rejects a stale file revision before reaching SQLite and cancels a pending download', async () => {
    const password = 'Synthetic Rainy Harbor 86!';
    await adapter.authorize(true, '1234');
    await sync.connect();
    await sync.createBackup(password, password);
    const file = sync.history()[0];
    await expect(
      sync.previewRestore({ ...file, revision: 'stale' }, password),
    ).rejects.toMatchObject({ code: 'conflict' });
    const started = deferred<void>();
    const download = deferred<Blob>();
    const bytes = await remote.download(file, 1024 * 1024, new AbortController().signal);
    vi.spyOn(remote, 'download').mockImplementationOnce(() => {
      started.resolve();
      return download.promise;
    });
    const preview = sync.previewRestore(file, password);
    const failure = expect(preview).rejects.toMatchObject({ code: 'cancelled' });
    await started.promise;
    sync.setHostAccess(false);
    download.resolve(bytes);
    await failure;
    expect(sync.restoreReview()).toBeNull();
    expect(db.inspectDropboxBackup).not.toHaveBeenCalled();
    expect(db.restoreBackupJson).not.toHaveBeenCalled();
  });

  it('round-trips JPEG receipts and rejects over-limit media before upload', async () => {
    const password = 'Synthetic Rainy Harbor 86!';
    const images = ['receipt-scan.jpg', 'receipt-photo.jpg'].map((name) =>
      readFileSync(`src/app/features/dropbox-sync/testing/${name}`),
    );
    const receipts = images.map((image) => `data:image/jpeg;base64,${image.toString('base64')}`);
    const fixture = (copies: number) =>
      JSON.stringify({
        format: 'cardnest-portable-sqlite',
        tables: [
          {
            name: 'card_transactions',
            rows: Array.from({ length: copies }, (_, id) => ({
              id: `fixture-${id}`,
              payload: JSON.stringify({ attachmentIds: receipts }),
            })),
          },
        ],
      });
    const snapshot = fixture(3);
    const current = new MockDropboxTransport('Receipt fixture');
    const context = Injector.create({
      providers: provideDropboxSync(
        {
          ...sync.config,
          compressionEnabled: true,
          maximumBytes: 8 * 1024 * 1024,
          maxDecodedBackupBytes: 32 * 1024 * 1024,
        },
        current,
      ),
      parent: TestBed.inject(Injector),
    });
    try {
      const service = context.get(DropboxSyncService);
      const create = vi.spyOn(current, 'create');
      db.exportDropboxSnapshot.mockResolvedValue({ json: snapshot, revision: 'receipts' });
      await adapter.authorize(true, '1234');
      await service.connect();
      await service.createBackup(password, password);
      const file = service.history()[0];
      await service.previewRestore(file, password);
      expect(db.inspectDropboxBackup).toHaveBeenCalledWith(snapshot, expect.any(AbortSignal));
      expect(service.restoreReview()).toMatchObject({ canReplace: false, canMerge: false });
      for (const copies of [10, 26]) {
        const oversized = fixture(copies);
        db.exportDropboxSnapshot.mockResolvedValue({ json: oversized, revision: String(copies) });
        await expect(service.createBackup(password, password)).rejects.toMatchObject({
          code: 'too-large',
        });
        console.info('Dropbox media limit fixture', { copies, raw: Buffer.byteLength(oversized) });
      }
      expect(create).toHaveBeenCalledOnce();
      console.info('Dropbox media measurement', {
        jpegBytes: images.map((image) => image.length),
        raw: Buffer.byteLength(snapshot),
        compressedEncrypted: file.size,
        decoded: Buffer.byteLength(snapshot),
      });
    } finally {
      context.destroy();
    }
  }, 20_000);

  it('measures a synthetic portable snapshot and reads old raw and encrypted files with compression enabled', async () => {
    const password = 'Synthetic Rainy Harbor 86!';
    const stamp = '2026-10-15T12:00:00.000Z';
    const cards = Array.from({ length: 12 }, (_, id) => ({
      id: `test-card-${id}`,
      nickname: `Fixture card ${id}`,
      issuer_name: 'Fictional Credit Union',
      last_digits: String(1000 + id),
      network: 'VISA',
      payload: '{"currencyCode":"INR","statementDay":15,"creditLimitMinor":2000000}',
      created_at: stamp,
      updated_at: stamp,
    }));
    const transactions = Array.from({ length: 10_000 }, (_, id) => ({
      id: `test-purchase-${id}`,
      card_id: cards[id % cards.length].id,
      category_id: 'groceries',
      currency_code: 'INR',
      type: 'PURCHASE',
      amount_minor: 1500 + ((id * 3171) % 24_931),
      transaction_date: `2026-${String((id % 12) + 1).padStart(2, '0')}-15`,
      payload: JSON.stringify({
        merchant: `Mock Merchant ${id % 180}`,
        note: 'Synthetic grocery purchase',
      }),
      created_at: stamp,
      updated_at: stamp,
    }));
    const tables = [
      { name: 'credit_cards', rows: cards },
      { name: 'card_transactions', rows: transactions },
      { name: 'categories', rows: [{ id: 'groceries', name: 'Groceries', applies_to: 'ALL' }] },
      {
        name: 'consumer_wallets',
        rows: [
          {
            id: 'fixture-wallet',
            provider_id: 'milk-basket',
            wallet_kind: 'STANDARD',
            payload: '{}',
          },
        ],
      },
      {
        name: 'app_preferences',
        rows: [
          { key: 'theme', encrypted_value: 'LIGHT' },
          {
            key: 'utility_reminders',
            encrypted_value: '[{"id":"mock-reminder","title":"Test water bill"}]',
          },
        ],
      },
      {
        name: 'parking_vehicles',
        rows: [{ id: 'fixture-car', normalized_registration: 'MOCK01', payload: '{}' }],
      },
      {
        name: 'parking_sessions',
        rows: [
          {
            id: 'fixture-visit',
            vehicle_id: 'fixture-car',
            start_timestamp: stamp,
            payload: '{"placeName":"Fictional car park"}',
          },
        ],
      },
    ];
    const snapshot = JSON.stringify({ format: 'cardnest-portable-sqlite', tables });
    db.exportDropboxSnapshot.mockResolvedValue({ json: snapshot, revision: '1' });
    db.inspectDropboxBackup.mockImplementation(async (decoded: string) => {
      expect(decoded).toBe(snapshot);
      return { tables: tables.length, cards: cards.length, transactions: transactions.length };
    });
    await adapter.authorize(true, '1234');
    const signal = new AbortController().signal;
    const target = remote;
    const createReader = (
      compressionEnabled: boolean,
      passwordProtection: boolean,
      transport = target,
    ) =>
      Injector.create({
        providers: provideDropboxSync(
          {
            ...sync.config,
            compressionEnabled,
            passwordProtection,
            maximumBytes: 8 * 1024 * 1024,
            maxDecodedBackupBytes: 32 * 1024 * 1024,
          },
          transport,
        ),
        parent: TestBed.inject(Injector),
      });
    const rawRemote = new MockDropboxTransport('Synthetic raw backup');
    const compressedRemote = new MockDropboxTransport('Synthetic compressed backup');
    const legacy = createReader(false, false, rawRemote);
    const compressed = createReader(true, true, compressedRemote);
    const compatibility = createReader(true, true);
    try {
      const reader = compressed.get(DropboxSyncService);
      const rawWriter = legacy.get(DropboxSyncService);
      await rawWriter.connect();
      await rawWriter.createBackup();
      const raw = rawWriter.history()[0];
      const rawBytes = await rawRemote.download(raw, 8 * 1024 * 1024, signal);
      expect(await rawBytes.text()).toBe(snapshot);
      await sync.connect();
      await sync.createBackup(password, password);
      const old = sync.history()[0];
      const before = await adapter.snapshot(signal);
      const legacyReader = compatibility.get(DropboxSyncService);
      await legacyReader.refresh();
      await legacyReader.previewRestore(old, password);
      expect(legacyReader.restoreReview()).toMatchObject({ canReplace: false, canMerge: false });
      legacyReader.dismissRestore();
      await reader.connect();
      await reader.createBackup(password, password);
      const latest = reader.history()[0];
      const packed = await compressedRemote.download(latest, 8 * 1024 * 1024, signal);
      expect(new Uint8Array(await packed.slice(0, 9).arrayBuffer())[8]).toBe(3);
      expect(latest.size).toBeLessThan(old.size / 2);
      expect((await adapter.snapshot(signal)).fingerprint).toBe(before.fingerprint);
      await reader.previewRestore(latest, password);
      expect(reader.restoreReview()).toMatchObject({ canReplace: false, canMerge: false });
      const rawEntry = await target.create(
        '/cardnest-managed-test-backups/CardNest.bkcn',
        rawBytes,
        signal,
      );
      await legacyReader.refresh();
      await legacyReader.previewRestore(rawEntry);
      expect(legacyReader.restoreReview()).toMatchObject({ canReplace: false, canMerge: false });
      expect(db.restoreBackupJson).not.toHaveBeenCalled();
      console.info('Dropbox synthetic measurement', {
        raw: before.bytes.size,
        encrypted: old.size,
        compressedEncrypted: latest.size,
        decoded: Buffer.byteLength(snapshot),
      });
    } finally {
      legacy.destroy();
      compressed.destroy();
      compatibility.destroy();
    }
  }, 20_000);
});

import { readBackupSnapshot } from './backup-fixture.testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';

// Angular's test setup may pre-import the SQLite plugin before this spec's
// hoisted mock is registered (observed in clean GitHub Actions builds).
// Clear preloaded modules *before* static imports so this spec and SqliteDatabase
// both receive the same mocked CapacitorSQLite implementation.
vi.hoisted(() => {
  vi.resetModules();
});
import { Capacitor } from '@capacitor/core';
import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { DATABASE_MIGRATIONS } from './migrations';
import { SqliteDatabase } from './sqlite-database';

vi.mock('@capacitor-community/sqlite', () => ({
  CapacitorSQLite: {
    createConnection: vi.fn(),
    open: vi.fn(),
    beginTransaction: vi.fn(),
    commitTransaction: vi.fn(),
    rollbackTransaction: vi.fn(),
    run: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    saveToStore: vi.fn(),
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe('SQLite shared write queue', () => {
  const currentSchemaVersion = DATABASE_MIGRATIONS.at(-1)!.version;
  let database: SqliteDatabase;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
    TestBed.configureTestingModule({ providers: [SqliteDatabase] });
    database = TestBed.inject(SqliteDatabase);
    database.ready.set(true);
    vi.mocked(CapacitorSQLite.run).mockResolvedValue({ changes: { changes: 1 } });
    vi.mocked(CapacitorSQLite.query).mockResolvedValue({ values: [] });
  });
  afterEach(() => vi.restoreAllMocks());

  it('invalidates access on full deletion and keeps replacement active across a queued failed restore', async () => {
    const original = database.datasetGeneration();
    const commitStarted = deferred<void>();
    const commit = deferred<{ changes: { changes: number } }>();
    vi.mocked(CapacitorSQLite.commitTransaction).mockImplementationOnce(() => {
      commitStarted.resolve();
      return commit.promise;
    });
    const deletion = database.deleteAllData();
    expect(database.datasetGeneration()).toBe(original + 1);
    expect(database.replacingDataset()).toBe(true);
    await commitStarted.promise;
    const signal = new AbortController().signal;
    const replacement = database.replaceBackup('invalid JSON', 'stale', () => undefined, signal);
    const rejected = expect(replacement).rejects.toMatchObject({ code: 'local-changed' });
    commit.resolve({ changes: { changes: 0 } });
    await deletion;
    await rejected;
    expect(database.replacingDataset()).toBe(false);
    expect(database.datasetGeneration()).toBe(original + 1);
  });

  it('ends the replacement state after a failed deletion without reviving the prior generation', async () => {
    const original = database.datasetGeneration();
    const error = new Error('Synthetic delete commit failure');
    vi.mocked(CapacitorSQLite.commitTransaction).mockRejectedValueOnce(error);
    const deletion = database.deleteAllData();
    expect(database.replacingDataset()).toBe(true);
    await expect(deletion).rejects.toBe(error);
    expect(CapacitorSQLite.rollbackTransaction).toHaveBeenCalledOnce();
    expect(database.replacingDataset()).toBe(false);
    expect(database.datasetGeneration()).toBe(original + 1);
  });
  it('upgrades a version-6 Android database through every additive migration without dropping user data', async () => {
    database.ready.set(false);
    vi.mocked(CapacitorSQLite.query).mockResolvedValue({ values: [{ user_version: 6 }] });
    await database.initialise();
    expect(CapacitorSQLite.createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        database: 'cardnest',
        version: currentSchemaVersion,
        readonly: false,
      }),
    );
    expect(CapacitorSQLite.open).toHaveBeenCalledOnce();
    const migrations = vi
      .mocked(CapacitorSQLite.execute)
      .mock.calls.map(([options]) => options)
      .filter((options) => options.transaction);
    const pendingMigrations = DATABASE_MIGRATIONS.filter((migration) => migration.version > 6);
    expect(migrations).toHaveLength(pendingMigrations.length);
    for (const [index, migration] of pendingMigrations.entries()) {
      expect(migrations[index].statements).toContain(`PRAGMA user_version = ${migration.version}`);
      for (const statement of migration.statements)
        expect(migrations[index].statements).toContain(statement);
      expect(migrations[index].statements).not.toMatch(/\bDROP\s+TABLE\b/i);
      const deletedTables = [
        ...(migrations[index].statements ?? '').matchAll(/\bDELETE\s+FROM\s+(\w+)/gi),
      ].map((match) => match[1]);
      expect(deletedTables).toEqual(migration.version === 14 ? ['bank_activity_events'] : []);
    }
    expect(pendingMigrations.map((migration) => migration.version)).toEqual(
      Array.from({ length: currentSchemaVersion - 6 }, (_, index) => index + 7),
    );
    expect(database.ready()).toBe(true);
  });
  it('does not expose a ready database after an SMS migration failure', async () => {
    database.ready.set(false);
    vi.mocked(CapacitorSQLite.query).mockResolvedValue({ values: [{ user_version: 6 }] });
    vi.mocked(CapacitorSQLite.execute).mockImplementation(async (options) => {
      if (options.transaction) throw new Error('Synthetic migration failure');
      return { changes: { changes: 0 } };
    });
    await database.initialise();
    expect(database.ready()).toBe(false);
    expect(database.unavailableReason()).toContain('Synthetic migration failure');
    vi.mocked(CapacitorSQLite.execute).mockReset();
  });
  it('serializes standalone writes after an entire import transaction', async () => {
    const events: string[] = [];
    vi.mocked(CapacitorSQLite.beginTransaction).mockImplementation(async () => {
      events.push('begin');
      return { changes: { changes: 0 } };
    });
    vi.mocked(CapacitorSQLite.commitTransaction).mockImplementation(async () => {
      events.push('commit');
      return { changes: { changes: 0 } };
    });
    vi.mocked(CapacitorSQLite.run).mockImplementation(async (options) => {
      events.push(options.statement ?? '');
      return { changes: { changes: 1 } };
    });
    let release: () => void = () => {
      throw new Error('Gate was not initialized');
    };
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const importWork = database.atomic(async (tx) => {
      await tx.run('import-ledger');
      await gate;
      await tx.run('import-binding');
    });
    const manualWrite = database.run('manual-write');
    await Promise.resolve();
    await Promise.resolve();
    expect(events).not.toContain('manual-write');
    release();
    await Promise.all([importWork, manualWrite]);
    expect(events).toEqual(['begin', 'import-ledger', 'import-binding', 'commit', 'manual-write']);
  });
  it('abandons a stalled standalone Android read and ignores its late result', async () => {
    vi.useFakeTimers();
    try {
      const response = deferred<{ values: { result: string }[] }>();
      vi.mocked(CapacitorSQLite.query)
        .mockReturnValueOnce(response.promise)
        .mockReturnValueOnce(
          new Promise(() => {
            /* Simulate an unresolved bridge call. */
          }),
        )
        .mockResolvedValueOnce({ values: [{ result: 'new response' }] });
      const lateRead = expect(database.query('late-read')).rejects.toThrow('could not read');
      const missingRead = expect(database.query('missing-read')).rejects.toThrow('could not read');
      await vi.advanceTimersByTimeAsync(30_000);
      await Promise.all([lateRead, missingRead]);
      response.resolve({ values: [{ result: 'retired response' }] });
      await expect(database.query('new-read')).resolves.toEqual([{ result: 'new response' }]);
      expect(database.writeRecoveryNeeded()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not time out a native commit or execute the next write before it settles', async () => {
    vi.useFakeTimers();
    try {
      const started = deferred<void>();
      const response = deferred<{ changes: { changes: number } }>();
      vi.mocked(CapacitorSQLite.commitTransaction).mockImplementationOnce(() => {
        started.resolve();
        return response.promise;
      });
      const attempt = database.atomic((tx) => tx.run('synthetic-financial-write'));
      await started.promise;
      const following = database.run('distinct-later-write');
      await vi.advanceTimersByTimeAsync(90_000);
      expect(CapacitorSQLite.run).toHaveBeenCalledTimes(1);
      expect(CapacitorSQLite.rollbackTransaction).not.toHaveBeenCalled();
      response.resolve({ changes: { changes: 0 } });
      await expect(attempt).resolves.toBe(1);
      await expect(following).resolves.toBe(1);
      expect(CapacitorSQLite.run).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('blocks queued writes when commit and rollback cannot establish an outcome', async () => {
    vi.mocked(CapacitorSQLite.commitTransaction).mockRejectedValueOnce(
      new Error('commit response lost'),
    );
    vi.mocked(CapacitorSQLite.rollbackTransaction).mockRejectedValueOnce(
      new Error('rollback unavailable'),
    );
    const nativeWrites = vi.mocked(CapacitorSQLite.run).mock.calls.length;
    const attempt = database.atomic((tx) => tx.run('insert-synthetic-transaction'));
    const duplicate = database.run('retry-synthetic-transaction');
    const outcomes = await Promise.allSettled([attempt, duplicate]);
    expect(outcomes).toEqual([
      {
        status: 'rejected',
        reason: expect.objectContaining({ message: expect.stringContaining('could not confirm') }),
      },
      {
        status: 'rejected',
        reason: expect.objectContaining({ message: expect.stringContaining('could not confirm') }),
      },
    ]);
    expect(database.writeRecoveryNeeded()).toBe(true);
    expect(CapacitorSQLite.run).toHaveBeenCalledTimes(nativeWrites + 1);
  });

  it('rolls back on failure and keeps the queue usable', async () => {
    await expect(
      database.atomic(async (tx) => {
        await tx.run('ledger');
        throw new Error('synthetic failure');
      }),
    ).rejects.toThrow('synthetic failure');
    expect(CapacitorSQLite.rollbackTransaction).toHaveBeenCalledOnce();
    expect(CapacitorSQLite.commitTransaction).not.toHaveBeenCalled();
    await expect(database.run('next-write')).resolves.toBe(1);
  });
  it('keeps the SMS schema slot empty without selecting local evidence', async () => {
    vi.mocked(CapacitorSQLite.query).mockImplementation(async ({ statement }) => {
      if (statement?.includes('user_version'))
        return { values: [{ user_version: currentSchemaVersion }] };
      if (statement === 'PRAGMA table_info(sms_candidates)')
        return { values: [{ name: 'payload' }] };
      if (statement?.startsWith('PRAGMA table_info(')) return { values: [{ name: 'id' }] };
      return { values: [] };
    });
    const value = JSON.parse(
      (await readBackupSnapshot(database, new AbortController().signal)).json,
    ) as { tables: { name: string; rows: unknown[] }[] };
    expect(value.tables.find((t) => t.name === 'sms_candidates')?.rows).toEqual([]);
    expect(value.tables.map((table) => table.name)).toEqual(
      expect.arrayContaining([
        'consumer_wallets',
        'consumer_wallet_events',
        'consumer_wallet_event_allocations',
      ]),
    );
    expect(value.tables.findIndex((table) => table.name === 'consumer_wallets')).toBeLessThan(
      value.tables.findIndex((table) => table.name === 'consumer_wallet_events'),
    );
    expect(value.tables.findIndex((table) => table.name === 'consumer_wallet_events')).toBeLessThan(
      value.tables.findIndex((table) => table.name === 'consumer_wallet_event_allocations'),
    );
    expect(
      vi
        .mocked(CapacitorSQLite.query)
        .mock.calls.some(([options]) => options.statement?.includes('sms_candidates')),
    ).toBe(false);
  });
  it('deletes all new review and reconciliation tables and rejects invalid retention dates', async () => {
    vi.mocked(CapacitorSQLite.query).mockResolvedValueOnce({
      values: [
        {
          id: 'synthetic-wallet-event',
          reversal_of_event_id: null,
          payload: JSON.stringify({
            id: 'synthetic-wallet-event',
            eventType: 'MANUAL_CREDIT',
          }),
        },
      ],
    });
    await database.deleteAllData();
    const statement = [
      ...vi.mocked(CapacitorSQLite.execute).mock.calls.map(([options]) => options.statements ?? ''),
      ...vi.mocked(CapacitorSQLite.run).mock.calls.map(([options]) => options.statement ?? ''),
    ].join('\n');
    expect(statement).toContain('DELETE FROM sms_reconciliation');
    expect(statement).toContain('DELETE FROM sms_candidates');
    expect(statement).toContain('DELETE FROM sms_sync_state');
    expect(statement).toContain('DELETE FROM consumer_wallet_event_allocations');
    expect(statement).toContain('DELETE FROM consumer_wallet_events');
    expect(statement).toContain('DELETE FROM consumer_wallets');
    await expect(database.deleteDataOlderThan("bad-date' OR 1=1")).rejects.toThrow(
      'Invalid retention date',
    );
  });
});

import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { Capacitor } from '@capacitor/core';
import { computed, inject, Service, signal } from '@angular/core';
import {
  CLASSIFY_LEGACY_ADJUSTMENTS,
  DATABASE_MIGRATIONS,
  PARKING_RETENTION_SQL,
} from './migrations';
import {
  BACKUP_DATASET_EPOCH,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_ROW_CHAR_LIMIT,
  BACKUP_TABLES,
  CLASSIFY_BACKUP_WALLET,
  DEVICE_BACKUP_PREFERENCES,
  LOCAL_BACKUP_PREFERENCE_PREFIX,
  LOCAL_BACKUP_PREFERENCE_SQL,
  LOCAL_BACKUP_TABLES,
  RECONCILE_SPLIT_GROUPS,
} from './backup-schema';
import { STAGE_LOCAL_SMS_BINDINGS, RECONCILE_LOCAL_SMS_BINDINGS } from './backup-local-sms';
import { BackupReceipts } from './backup-receipts';
import { clearPlatformDiscovery, prunePlatformDiscovery } from './platform-data';
import { INITIAL_DATA_KEY } from './app-initialization';
import { reconcileCategoryCatalog } from './category-catalog';
import { RECONCILE_BANK_ACTIVITY_LATEST } from './bank-activity-latest';
import { APP_ENVIRONMENT } from '../services/app-environment';
import {
  releaseNativeBackupAccess,
  revokeNativeBackupAccess,
} from '../services/native-backup-access';

interface JeepSqliteElement extends HTMLElement {
  wasmPath: string;
}

export interface DatabaseSession {
  query<T extends Record<string, unknown>>(
    statement: string,
    values?: readonly unknown[],
  ): Promise<readonly T[]>;
  run(statement: string, values?: readonly unknown[]): Promise<number>;
}

const DELETE_TABLES = [
  'parking_sessions',
  'parking_vehicles',
  'category_catalog_state',
  'category_catalog_conflicts',
  'bank_activity_candidates',
  'bank_activity_events',
  'bank_activity_profiles',
  'tv_recharges',
  'tv_profiles',
  'lpg_events',
  'mobile_recharges',
  'utility_profiles',
  'source_balance_adjustments',
  'source_transfers',
  'sms_reconciliation',
  'sms_candidates',
  'sms_sync_state',
  'transaction_links',
  'transaction_split_members',
  'transaction_split_groups',
  'attachments',
  'emi_installments',
  'emi_plans',
  'loan_commitments',
  'statements',
  'recurring_rules',
  'card_transactions',
  'card_benefits',
  'card_important_links',
  'card_relationship_members',
  'card_relationship_groups',
  'card_secrets',
  'credit_cards',
  'category_limits',
  'categories',
  'monthly_income',
  'app_preferences',
] as const;

const NATIVE_READ_DEADLINE_MS = 30_000;

export class BackupRevisionConflict extends Error {
  readonly code = 'local-changed';

  constructor() {
    super('The local database changed after the restore review.');
  }
}

export class SqliteWriteOutcomeUnknown extends Error {
  constructor(cause: unknown) {
    super(
      'CardNest could not confirm whether a change was saved. Restart CardNest and check the saved record before trying again.',
      { cause },
    );
  }
}

/** SQLite gateway. The web build uses the jeep-sqlite WASM database, never key/value app storage. */
@Service()
export class SqliteDatabase {
  private readonly databaseName = 'cardnest';
  private readonly isWeb = Capacitor.getPlatform() === 'web';
  private readonly isAndroid = Capacitor.getPlatform() === 'android';
  private readonly environment = inject(APP_ENVIRONMENT);
  private writeQueue: Promise<void> = Promise.resolve();
  // Session-local mutation fence for reviewed replacements.
  private backupRevision = 0;
  private restoredRevision = 0;
  private uncertainWrite: SqliteWriteOutcomeUnknown | undefined;
  readonly writeRecoveryNeeded = signal(false);

  private requireVerifiedWriteState(): void {
    if (this.uncertainWrite) throw this.uncertainWrite;
  }

  private blockUncertainWrite(cause: unknown): never {
    this.uncertainWrite = new SqliteWriteOutcomeUnknown(cause);
    this.writeRecoveryNeeded.set(true);
    throw this.uncertainWrite;
  }

  private async persistWebWrite(): Promise<void> {
    if (!this.isWeb) return;
    try {
      await CapacitorSQLite.saveToStore({ database: this.databaseName });
    } catch (error: unknown) {
      this.blockUncertainWrite(error);
    }
  }

  readonly ready = signal(false);
  /** Invalidates cloud access when the database is reopened or a replacement is attempted. */
  private readonly datasetGenerationState = signal(0);
  readonly datasetGeneration = this.datasetGenerationState.asReadonly();
  private readonly datasetReplacements = signal(0);
  readonly replacingDataset = computed(() => this.datasetReplacements() > 0);
  readonly unavailableReason = signal<string | null>(null);
  private nativeDatasetEpoch: unknown = null;

  async initialise(): Promise<void> {
    const finishReplacement = this.beginDatasetReplacement(true);
    this.backupRevision++;
    try {
      if (this.isWeb) await this.initialiseWebStore();
      const version = DATABASE_MIGRATIONS.at(-1)?.version ?? 1;

      // On a warm restart the native layer can still hold the connection from a previous
      // activity instance, making a plain createConnection() throw. Treat that as success
      // and continue to open/migrate with the existing connection.
      try {
        await CapacitorSQLite.createConnection({
          database: this.databaseName,
          version,
          encrypted: false,
          mode: 'no-encryption',
          readonly: false,
        });
      } catch (createError: unknown) {
        const msg = createError instanceof Error ? createError.message : String(createError);
        // Ignore "connection already exists" — reuse the live connection.
        if (!msg.toLowerCase().includes('already')) throw createError;
      }

      try {
        await CapacitorSQLite.open({ database: this.databaseName, readonly: false });
      } catch (openError: unknown) {
        const msg = openError instanceof Error ? openError.message : String(openError);
        // Ignore "database already open" on a warm restart.
        if (!msg.toLowerCase().includes('already')) throw openError;
      }

      await CapacitorSQLite.execute({
        database: this.databaseName,
        statements: 'PRAGMA foreign_keys = ON;',
        transaction: false,
      });
      const result = await CapacitorSQLite.query({
        database: this.databaseName,
        statement: 'PRAGMA user_version;',
        values: [],
      });
      const currentVersion = Number(result.values?.[0]?.['user_version'] ?? 0);
      const existingSchema =
        currentVersion === 0
          ? await CapacitorSQLite.query({
              database: this.databaseName,
              statement: `SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN (${BACKUP_TABLES.map((name) => `'${name}'`).join(',')})`,
              values: [],
            })
          : null;
      const noPreviousAppSchema = Number(existingSchema?.values?.[0]?.['count'] ?? -1) === 0;
      for (const migration of DATABASE_MIGRATIONS.filter((item) => item.version > currentVersion)) {
        await CapacitorSQLite.execute({
          database: this.databaseName,
          statements: [...migration.statements, `PRAGMA user_version = ${migration.version};`].join(
            ';\n',
          ),
          transaction: true,
        });
      }
      // Versioned/partially populated installations are never eligible, even when cards are empty.
      let pristine = false;
      if (currentVersion === 0 && noPreviousAppSchema) {
        const rows = await CapacitorSQLite.query({
          database: this.databaseName,
          statement: `SELECT ${BACKUP_TABLES.map((name) => `(SELECT COUNT(*) FROM ${name})`).join('+')} AS count`,
          values: [],
        });
        pristine = Number(rows.values?.[0]?.['count'] ?? -1) === 0;
      }
      await CapacitorSQLite.run({
        database: this.databaseName,
        statement: 'INSERT OR IGNORE INTO app_preferences(key,encrypted_value) VALUES(?,?)',
        values: [INITIAL_DATA_KEY, pristine ? 'PENDING' : 'EXISTING'],
        transaction: false,
      });
      await CapacitorSQLite.run({
        database: this.databaseName,
        statement: PARKING_RETENTION_SQL,
        values: [this.environment.parkingHistoryLimit ?? 100],
        transaction: false,
      });
      if (this.nativeDropboxEnabled) this.nativeDatasetEpoch = await this.readNativeDatasetEpoch();
      this.ready.set(true);
      this.unavailableReason.set(null);
    } catch (error: unknown) {
      this.ready.set(false);
      const detail = error instanceof Error ? error.message : String(error);
      this.unavailableReason.set(
        detail.includes('WebAssembly')
          ? 'The installed SQLite WebAssembly file is incompatible.'
          : `The local SQLite database could not be opened. (${detail})`,
      );
    } finally {
      finishReplacement();
    }
  }

  async query<T extends Record<string, unknown>>(
    statement: string,
    values: readonly unknown[] = [],
  ): Promise<readonly T[]> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const read = CapacitorSQLite.query({
      database: this.databaseName,
      statement,
      values: [...values],
    });
    if (!this.isAndroid) return ((await read).values ?? []) as readonly T[];

    // This is a standalone read. The native call may finish later, but its result
    // must no longer reach the caller. Reads inside a transaction keep its fence.
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        read,
        new Promise<never>((_, reject) => {
          deadline = setTimeout(
            () =>
              reject(new Error('CardNest could not read storage. Try opening this screen again.')),
            NATIVE_READ_DEADLINE_MS,
          );
        }),
      ]);
      return (result.values ?? []) as readonly T[];
    } finally {
      clearTimeout(deadline);
    }
  }

  async run(statement: string, values: readonly unknown[] = []): Promise<number> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const restoredRevision = this.restoredRevision;
    const operation = this.writeQueue.then(async () => {
      this.requireVerifiedWriteState();
      if (restoredRevision !== this.restoredRevision) throw new BackupRevisionConflict();
      this.backupRevision++;
      const result = await this.guardNativeWrite(() =>
        CapacitorSQLite.run({
          database: this.databaseName,
          statement,
          values: [...values],
          // A single SQLite statement is already atomic. jeep-sqlite cannot begin several
          // explicit transactions concurrently when signal effects persist in parallel.
          transaction: false,
        }),
      );
      await this.persistWebWrite();
      return result.changes?.changes ?? 0;
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private get nativeDropboxEnabled(): boolean {
    return this.isAndroid && this.environment.dropboxSync?.enabled === true;
  }

  private async readNativeDatasetEpoch(): Promise<unknown> {
    const result = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'SELECT encrypted_value FROM app_preferences WHERE key=?',
      values: [BACKUP_DATASET_EPOCH],
    });
    return result.values?.[0]?.['encrypted_value'] ?? null;
  }

  private async requireCurrentNativeDataset(): Promise<void> {
    if (
      this.nativeDropboxEnabled &&
      (await this.readNativeDatasetEpoch()) !== this.nativeDatasetEpoch
    )
      throw new BackupRevisionConflict();
  }

  private async guardNativeWrite<T>(write: () => Promise<T>): Promise<T> {
    if (!this.nativeDropboxEnabled) return write();
    await CapacitorSQLite.beginTransaction({ database: this.databaseName });
    try {
      await this.requireCurrentNativeDataset();
      const value = await write();
      await CapacitorSQLite.commitTransaction({ database: this.databaseName });
      return value;
    } catch (error: unknown) {
      return this.rollbackWrite(error);
    }
  }

  private async rollbackWrite(error: unknown): Promise<never> {
    try {
      await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
    } catch (rollbackError: unknown) {
      this.blockUncertainWrite(new AggregateError([error, rollbackError]));
    }
    throw error;
  }

  /** Keep receipt-heavy ledger reads under the SQLite bridge and CursorWindow limits. */
  async readTransactionPayloads(
    session?: DatabaseSession,
  ): Promise<readonly { payload: string }[]> {
    const read = async (reader: Pick<DatabaseSession, 'query'>) => {
      const select =
        'SELECT payload FROM card_transactions ORDER BY transaction_date DESC, created_at DESC';
      if (!this.isAndroid) return reader.query<{ payload: string }>(select);
      const [size] = await reader.query<{ total: number; widest: number }>(
        'SELECT SUM(length(payload)) AS total, MAX(length(payload)) AS widest FROM card_transactions',
      );
      if ((size?.total ?? 0) <= 8 * 1024 * 1024 && (size?.widest ?? 0) <= 256 * 1024)
        return reader.query<{ payload: string }>(select);

      if (!session) await CapacitorSQLite.beginTransaction({ database: this.databaseName });
      const rows: { date: string; created: string; payload: string }[] = [];
      try {
        const signal = new AbortController().signal;
        for await (const row of this.portableRows('card_transactions', signal)) {
          rows.push({
            date: String(row['transaction_date']),
            created: String(row['created_at']),
            payload: String(row['payload']),
          });
        }
        if (!session) await CapacitorSQLite.commitTransaction({ database: this.databaseName });
      } catch (error: unknown) {
        if (!session) await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
        throw error;
      }
      const descending = (left: string, right: string) =>
        left > right ? -1 : left < right ? 1 : 0;
      return rows.sort(
        (left, right) =>
          descending(left.date, right.date) || descending(left.created, right.created),
      );
    };
    return session ? read(session) : this.exclusive(() => read(this));
  }

  /** Consistent snapshot, serialized with ledger writes on both platforms. */
  async exportBackupSnapshot(signal: AbortSignal): Promise<{ bytes: Blob; revision: string }> {
    if (!this.ready()) throw new Error('SQLite storage is unavailable.');
    return this.exclusive(async () => {
      signal.throwIfAborted();
      if (!this.ready()) throw new Error('SQLite storage is unavailable.');
      await CapacitorSQLite.beginTransaction({ database: this.databaseName });
      try {
        await this.requireCurrentNativeDataset();
        const revision = await this.backupRevisionToken();
        const bytes = await this.exportPortableBackup(signal);
        signal.throwIfAborted();
        await CapacitorSQLite.commitTransaction({ database: this.databaseName });
        return { bytes, revision };
      } catch (error: unknown) {
        await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
        throw error;
      }
    });
  }

  /** Validate the portable payload and report counts without touching the live ledger. */
  async inspectBackup(
    json: string,
    signal: AbortSignal,
  ): Promise<{ tables: number; cards: number; transactions: number; receipts: number }> {
    if (!this.ready()) throw new Error('SQLite storage is unavailable.');
    return this.exclusive(async () => {
      const tables = await this.validateBackup(json, signal);
      return {
        tables: tables.size,
        cards: tables.get('credit_cards')?.length ?? 0,
        transactions: tables.get('card_transactions')?.length ?? 0,
        receipts: this.countBackupReceipts(tables),
      };
    });
  }

  async replaceBackup(
    json: string,
    expectedRevision: string,
    checkAccess: () => void,
    signal: AbortSignal,
    commit?: () => Promise<void>,
  ): Promise<void> {
    await this.exclusive(async () => {
      const verify = () => {
        signal.throwIfAborted();
        checkAccess();
        if (
          !expectedRevision.startsWith(String(this.backupRevision) + ':') ||
          this.replacingDataset()
        ) {
          throw new BackupRevisionConflict();
        }
      };
      verify();
      const tables = await this.validateBackup(json, signal);
      this.countBackupReceipts(tables);
      await this.restorePortableBackup(tables, expectedRevision, verify, commit);
      this.restoredRevision++;
      this.backupRevision++;
      const finishReplacement = this.beginDatasetReplacement();
      finishReplacement();
      if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
    });
  }

  private async backupRevisionToken(): Promise<string> {
    // data_version changes when the native Dropbox adapter commits on another connection.
    const data = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'PRAGMA data_version',
      values: [],
    });
    return String(this.backupRevision) + ':' + String(data.values?.[0]?.['data_version'] ?? 0);
  }

  private async validateBackup(
    json: string,
    signal: AbortSignal,
  ): Promise<Map<string, readonly Record<string, unknown>[]>> {
    signal.throwIfAborted();
    const value: unknown = JSON.parse(json);
    const latest = DATABASE_MIGRATIONS.at(-1)?.version ?? 1;
    if (
      !this.isRecord(value) ||
      value['format'] !== BACKUP_FORMAT ||
      value['version'] !== BACKUP_FORMAT_VERSION ||
      typeof value['databaseVersion'] !== 'number' ||
      !Number.isInteger(value['databaseVersion']) ||
      value['databaseVersion'] < 1 ||
      value['databaseVersion'] > latest ||
      !Array.isArray(value['tables'])
    ) {
      throw new Error('Unsupported CardNest backup format or database version.');
    }
    const tables = new Map<string, readonly Record<string, unknown>[]>();
    for (const table of value['tables'] as unknown[]) {
      signal.throwIfAborted();
      if (
        !this.isRecord(table) ||
        typeof table['name'] !== 'string' ||
        !BACKUP_TABLES.some((name) => name === table['name']) ||
        tables.has(table['name']) ||
        !Array.isArray(table['rows'])
      ) {
        throw new Error('Invalid CardNest backup table.');
      }
      const name = table['name'];
      const rows: unknown[] = table['rows'];
      const schema = await CapacitorSQLite.query({
        database: this.databaseName,
        statement: 'PRAGMA table_info(' + name + ')',
        values: [],
      });
      const columns = new Set((schema.values ?? []).map((column) => String(column['name'])));
      if (
        !columns.size ||
        !rows.every(
          (row): row is Record<string, unknown> =>
            this.isRecord(row) &&
            Object.keys(row).length > 0 &&
            (value['databaseVersion'] !== latest || Object.keys(row).length === columns.size) &&
            Object.keys(row).every((column) => columns.has(column)) &&
            Object.values(row).every(
              (cell) =>
                cell === null ||
                typeof cell === 'string' ||
                typeof cell === 'boolean' ||
                (typeof cell === 'number' && Number.isFinite(cell)),
            ),
        )
      ) {
        throw new Error('Invalid CardNest backup row schema.');
      }
      tables.set(name, LOCAL_BACKUP_TABLES.has(name) || name === 'card_secrets' ? [] : rows);
    }
    if (
      !tables.has('credit_cards') ||
      !tables.has('card_transactions') ||
      (value['databaseVersion'] === latest && tables.size !== BACKUP_TABLES.length)
    ) {
      throw new Error('Incomplete CardNest backup.');
    }
    await this.assertBackupWalletLimit(tables.get('consumer_wallets') ?? [], signal);
    signal.throwIfAborted();
    return tables;
  }

  private countBackupReceipts(
    tables: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  ): number {
    const receipts = new BackupReceipts();
    for (const table of ['card_transactions', 'consumer_wallet_events', 'attachments']) {
      for (const row of tables.get(table) ?? []) receipts.accept(table, row);
    }
    return receipts.finish();
  }

  /** Shares the ledger write queue. Use only the supplied session inside work. */
  async atomic<T>(work: (session: DatabaseSession) => Promise<T>): Promise<T> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const restoredRevision = this.restoredRevision;
    const operation = this.writeQueue.then(async () => {
      this.requireVerifiedWriteState();
      if (restoredRevision !== this.restoredRevision) throw new BackupRevisionConflict();
      this.backupRevision++;
      await CapacitorSQLite.beginTransaction({ database: this.databaseName });
      const session: DatabaseSession = {
        query: async <R extends Record<string, unknown>>(
          statement: string,
          values: readonly unknown[] = [],
        ) => {
          const result = await CapacitorSQLite.query({
            database: this.databaseName,
            statement,
            values: [...values],
          });
          return (result.values ?? []) as readonly R[];
        },
        run: async (statement, values = []) => {
          const result = await CapacitorSQLite.run({
            database: this.databaseName,
            statement,
            values: [...values],
            transaction: false,
          });
          return result.changes?.changes ?? 0;
        },
      };
      let value: T;
      try {
        await this.requireCurrentNativeDataset();
        value = await work(session);
        await CapacitorSQLite.commitTransaction({ database: this.databaseName });
      } catch (error: unknown) {
        return this.rollbackWrite(error);
      }
      await this.persistWebWrite();
      return value;
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private beginDatasetReplacement(reopening = false): () => void {
    if (reopening) releaseNativeBackupAccess();
    else revokeNativeBackupAccess();
    this.datasetGenerationState.update((generation) => generation + 1);
    this.datasetReplacements.update((count) => count + 1);
    return () => this.datasetReplacements.update((count) => count - 1);
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.writeQueue.then(() => {
      this.requireVerifiedWriteState();
      return work();
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async deleteWalletDataInTransaction(): Promise<void> {
    await CapacitorSQLite.execute({
      database: this.databaseName,
      transaction: false,
      statements: [
        'DELETE FROM consumer_wallet_split_members',
        'DELETE FROM consumer_wallet_expense_reversals',
        'DELETE FROM consumer_wallet_credit_provenance_segments',
        'DELETE FROM consumer_wallet_credit_provenance',
        'DELETE FROM consumer_wallet_return_links',
        'DELETE FROM consumer_wallet_event_allocations',
      ].join(';\n'),
    });
    const eventRows = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'SELECT id,reversal_of_event_id FROM consumer_wallet_events',
      values: [],
    });
    const orderedEvents = this.orderWalletEventsForRestore(
      (eventRows.values ?? []) as Record<string, unknown>[],
    );
    if (orderedEvents.length) {
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: orderedEvents
          .slice()
          .reverse()
          .map(
            (event) =>
              `DELETE FROM consumer_wallet_events WHERE id='${String(event['id']).replaceAll("'", "''")}'`,
          )
          .join(';\n'),
      });
    }
    await CapacitorSQLite.run({
      database: this.databaseName,
      statement: 'DELETE FROM consumer_wallets',
      values: [],
      transaction: false,
    });
  }

  async deleteAllData(): Promise<void> {
    const finishReplacement = this.beginDatasetReplacement();
    try {
      await this.exclusive(async () => {
        this.backupRevision++;
        await clearPlatformDiscovery();
        await this.deleteAllDataUnqueued();
      });
    } finally {
      finishReplacement();
    }
  }

  private async deleteAllDataUnqueued(): Promise<void> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    await CapacitorSQLite.beginTransaction({ database: this.databaseName });
    try {
      await this.requireCurrentNativeDataset();
      await this.deleteWalletDataInTransaction();
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: [
          ...DELETE_TABLES.map((table) =>
            table === 'app_preferences'
              ? "DELETE FROM app_preferences WHERE key<>'" + BACKUP_DATASET_EPOCH + "'"
              : 'DELETE FROM ' + table,
          ),
          `INSERT INTO app_preferences VALUES ('${INITIAL_DATA_KEY}','CLEARED')`,
        ].join(';\n'),
      });
      await CapacitorSQLite.commitTransaction({ database: this.databaseName });
    } catch (error: unknown) {
      await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
      throw error;
    }
    if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
  }

  async deleteDataOlderThan(cutoffIso: string): Promise<number> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoffIso)) throw new Error('Invalid retention date.');
    return this.exclusive(() => {
      this.backupRevision++;
      return this.deleteDataOlderThanUnqueued(cutoffIso);
    });
  }

  private async deleteDataOlderThanUnqueued(cutoffIso: string): Promise<number> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    await prunePlatformDiscovery(cutoffIso);
    const protectedMixedPayments = `SELECT m.transaction_id FROM transaction_split_members m
      WHERE m.group_id IN (SELECT group_id FROM consumer_wallet_split_members)`;
    const prunable = `transaction_date < '${cutoffIso}' AND id NOT IN (${protectedMixedPayments})`;
    const countResult = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: `SELECT COUNT(*) AS count FROM card_transactions WHERE transaction_date < ? AND id NOT IN (${protectedMixedPayments})`,
      values: [cutoffIso],
    });
    const removed = Number(countResult.values?.[0]?.['count'] ?? 0);
    await this.guardNativeWrite(() =>
      CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: !this.nativeDropboxEnabled,
        statements: `
        UPDATE sms_candidates SET payload = NULL WHERE event_at < '${cutoffIso}';
        UPDATE consumer_wallet_events
           SET debit_amount_minor=COALESCE(debit_amount_minor,(
                 SELECT amount_minor FROM card_transactions WHERE id=consumer_wallet_events.source_transaction_id
               )),
               source_transaction_id=NULL,
               payload=CASE WHEN json_valid(payload)
                 THEN json_set(
                   json_remove(payload,'$.sourceTransactionId','$.merchant','$.memo','$.notes'),
                   '$.debitAmountMinor',
                   COALESCE(json_extract(payload,'$.debitAmountMinor'),(
                     SELECT amount_minor FROM card_transactions WHERE id=consumer_wallet_events.source_transaction_id
                   ))
                 )
                 ELSE payload END
         WHERE source_transaction_id IN (
           SELECT id FROM card_transactions WHERE ${prunable}
         );
        INSERT INTO sms_sync_state(key,value) VALUES ('retention_cutoff','${cutoffIso}') ON CONFLICT(key) DO UPDATE SET value=excluded.value;
        DELETE FROM transaction_links
        WHERE transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable})
          OR related_transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable});
        DELETE FROM transaction_split_members
         WHERE transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable});
        DELETE FROM emi_installments
         WHERE emi_plan_id IN (
           SELECT id FROM emi_plans
            WHERE transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable})
         );
        DELETE FROM emi_plans
         WHERE transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable});
        DELETE FROM attachments
         WHERE transaction_id IN (SELECT id FROM card_transactions WHERE ${prunable});
        DELETE FROM source_transfers WHERE transfer_date < '${cutoffIso}';
        DELETE FROM card_transactions WHERE ${prunable};
        DELETE FROM transaction_split_groups
         WHERE id NOT IN (SELECT DISTINCT group_id FROM transaction_split_members)
           AND id NOT IN (SELECT DISTINCT group_id FROM consumer_wallet_split_members);
        DELETE FROM statements WHERE cycle_end_date < '${cutoffIso}';
        DELETE FROM monthly_income WHERE cycle_end_date < '${cutoffIso}';
      `,
      }),
    );
    if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
    return removed;
  }

  private async exportPortableBackup(signal: AbortSignal): Promise<Blob> {
    const versionResult = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'PRAGMA user_version;',
      values: [],
    });
    const version = Number(versionResult.values?.[0]?.['user_version'] ?? 0);
    if (version !== DATABASE_MIGRATIONS.at(-1)?.version)
      throw new Error('Unsupported CardNest database version.');
    const parts: Blob[] = [];
    let strings: string[] = [];
    let characters = 0;
    const flush = () => {
      if (!strings.length) return;
      parts.push(new Blob(strings));
      strings = [];
      characters = 0;
    };
    const append = (part: string) => {
      strings.push(part);
      characters += part.length;
      if (characters >= 1024 * 1024) flush();
    };
    append(
      '{"format":' +
        JSON.stringify(BACKUP_FORMAT) +
        ',"version":' +
        BACKUP_FORMAT_VERSION +
        ',"databaseVersion":' +
        version +
        ',"tables":[',
    );
    const receipts = new BackupReceipts();
    for (const [index, table] of BACKUP_TABLES.entries()) {
      signal.throwIfAborted();
      append((index === 0 ? '' : ',') + '{"name":' + JSON.stringify(table) + ',"rows":[');
      if (table !== 'card_secrets' && !LOCAL_BACKUP_TABLES.has(table)) {
        const wallets: Record<string, unknown>[] = [];
        let first = true;
        for await (const original of this.portableRows(table, signal)) {
          if (table === 'app_preferences' && this.isLocalBackupPreference(original['key']))
            continue;
          let row = original;
          if (table === 'credit_cards') row = this.withoutCardCredentials(row);
          if (table === 'consumer_wallets') wallets.push(row);
          if (table === 'card_transactions' || table === 'consumer_wallet_events')
            row = await this.embedReceiptMedia(row, signal);
          if (table === 'attachments' && typeof row['private_path'] === 'string')
            row = {
              ...row,
              private_path: await this.embedReceiptReference(row['private_path'], signal),
            };
          receipts.accept(table, row);
          const serialized = JSON.stringify(row);
          if (serialized.length > BACKUP_ROW_CHAR_LIMIT)
            throw new Error('A CardNest backup row exceeds the portable size limit.');
          append(first ? serialized : ',' + serialized);
          first = false;
        }
        await this.assertBackupWalletLimit(wallets, signal);
      }
      append(']}');
    }
    receipts.finish();
    signal.throwIfAborted();
    append(']}');
    flush();
    return new Blob(parts, { type: 'application/json' });
  }

  private async *portableRows(
    table: (typeof BACKUP_TABLES)[number],
    signal: AbortSignal,
  ): AsyncGenerator<Record<string, unknown>> {
    const info = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'PRAGMA table_info(' + table + ')',
      values: [],
    });
    const wideColumn = table === 'attachments' ? 'private_path' : 'payload';
    const wideLength = 'length(CAST(' + wideColumn + ' AS BLOB))';
    const columns = (info.values ?? []).map(({ name }) => String(name));
    const canBeWide = columns.includes(wideColumn);
    const projection = columns.map((name) => {
      if (canBeWide && name === wideColumn)
        return (
          'CASE WHEN ' +
          wideLength +
          '>65536 THEN NULL ELSE ' +
          wideColumn +
          ' END AS ' +
          wideColumn
        );
      return name;
    });
    if (canBeWide)
      projection.push('CASE WHEN ' + wideLength + '>65536 THEN 1 ELSE 0 END AS backup_wide');
    let cursor: number | null = null;
    const pageSize = 32;
    while (true) {
      signal.throwIfAborted();
      const result = await CapacitorSQLite.query({
        database: this.databaseName,
        statement:
          'SELECT rowid AS backup_rowid,' +
          projection.join(',') +
          ' FROM ' +
          table +
          (cursor === null ? '' : ' WHERE rowid>?') +
          ' ORDER BY rowid LIMIT ' +
          pageSize,
        values: cursor === null ? [] : [cursor],
      });
      for (const { backup_rowid, backup_wide, ...row } of result.values ?? []) {
        signal.throwIfAborted();
        cursor = Number(backup_rowid);
        if (backup_wide === 1) {
          const fragments: string[] = [];
          const chunk = 65536;
          for (let offset = 1; ; offset += chunk) {
            signal.throwIfAborted();
            if (offset > BACKUP_ROW_CHAR_LIMIT + 1)
              throw new Error('A CardNest backup row exceeds the portable size limit.');
            const value = await CapacitorSQLite.query({
              database: this.databaseName,
              statement:
                'SELECT substr(' +
                wideColumn +
                ',?,?) AS fragment FROM ' +
                table +
                ' WHERE rowid=?',
              values: [offset, chunk, cursor],
            });
            const fragment = value.values?.[0]?.['fragment'];
            if (typeof fragment !== 'string')
              throw new Error('A CardNest backup row changed unexpectedly.');
            fragments.push(fragment);
            if (fragment.length < chunk) break;
          }
          row[wideColumn] = fragments.join('');
        }
        yield row;
      }
      if ((result.values?.length ?? 0) < pageSize) return;
    }
  }

  private isLocalBackupPreference(key: unknown): boolean {
    return (
      typeof key === 'string' &&
      (DEVICE_BACKUP_PREFERENCES.has(key) || key.startsWith(LOCAL_BACKUP_PREFERENCE_PREFIX))
    );
  }

  private withoutCardCredentials(row: Record<string, unknown>): Record<string, unknown> {
    if (typeof row['payload'] !== 'string') throw new Error('Invalid CardNest card record.');
    const card: unknown = JSON.parse(row['payload']);
    if (!this.isRecord(card)) throw new Error('Invalid CardNest card record.');
    delete card['encryptedFullNumber'];
    delete card['encryptedCvv'];
    return { ...row, encrypted_full_number: null, payload: JSON.stringify(card) };
  }

  private async embedReceiptMedia(
    row: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (typeof row['payload'] !== 'string') return row;
    let transaction: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(row['payload']);
      if (!this.isRecord(parsed) || !Array.isArray(parsed['attachmentIds'])) return row;
      transaction = parsed;
    } catch {
      return row;
    }
    const storedAttachmentIds = transaction['attachmentIds'] as unknown[];
    let attachmentIds: unknown[] | undefined;
    for (const [index, attachment] of storedAttachmentIds.entries()) {
      if (typeof attachment !== 'string' || attachment.startsWith('data:')) continue;
      if (!attachment.startsWith('blob:') && !/^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i.test(attachment))
        continue;
      signal?.throwIfAborted();
      try {
        attachmentIds ??= [...storedAttachmentIds];
        attachmentIds[index] = await this.embedReceiptReference(attachment, signal);
      } catch (error: unknown) {
        throw new Error(
          `Receipt ${index + 1} for transaction ${String(transaction['id'] ?? row['id'])} could not be embedded. Restore the receipt on this device before creating a portable backup.`,
          { cause: error },
        );
      }
    }
    return attachmentIds
      ? { ...row, payload: JSON.stringify({ ...transaction, attachmentIds }) }
      : row;
  }

  private async embedReceiptReference(attachment: string, signal?: AbortSignal): Promise<string> {
    if (attachment.startsWith('data:')) return attachment;
    const response = await fetch(attachment, signal ? { signal } : undefined);
    if (!response.ok) throw new Error('The receipt file could not be read.');
    const blob = await response.blob();
    if (!blob.size) throw new Error('The receipt file is empty.');
    return this.blobToDataUrl(blob);
  }

  private async blobToDataUrl(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000)
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    return `data:${blob.type || 'application/octet-stream'};base64,${btoa(binary)}`;
  }

  private async restorePortableBackup(
    backupTables: ReadonlyMap<string, readonly Record<string, unknown>[]>,
    revision: string,
    verify: () => void,
    commit?: () => Promise<void>,
  ): Promise<void> {
    await CapacitorSQLite.beginTransaction({ database: this.databaseName });
    try {
      verify();
      await this.requireCurrentNativeDataset();
      if ((await this.backupRevisionToken()) !== revision) throw new BackupRevisionConflict();
      verify();
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: STAGE_LOCAL_SMS_BINDINGS.join(';\n'),
      });
      await this.deleteWalletDataInTransaction();
      // Keep local discovery state, and retain only device-owned preferences.
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: DELETE_TABLES.filter((table) => !LOCAL_BACKUP_TABLES.has(table))
          .map((table) =>
            table === 'app_preferences'
              ? 'DELETE FROM app_preferences WHERE NOT (' + LOCAL_BACKUP_PREFERENCE_SQL + ')'
              : 'DELETE FROM ' + table,
          )
          .join(';\n'),
      });
      let pendingInserts: { statement: string; values: unknown[] }[] = [];
      let pendingTable = '';
      let pendingChars = 0;
      const flushInserts = async () => {
        if (!pendingInserts.length) return;
        verify();
        try {
          await CapacitorSQLite.executeSet({
            database: this.databaseName,
            set: pendingInserts,
            transaction: false,
          });
        } catch (error: unknown) {
          const detail = error instanceof Error ? error.message : String(error);
          throw new Error(`The backup table ${pendingTable} could not be restored. (${detail})`, {
            cause: error,
          });
        }
        pendingInserts = [];
        pendingChars = 0;
      };
      for (const table of BACKUP_TABLES) {
        pendingTable = table;
        const tableRows = backupTables.get(table) ?? [];
        const orderedRows =
          table === 'consumer_wallet_events'
            ? this.orderWalletEventsForRestore(tableRows)
            : tableRows;
        for (const original of orderedRows) {
          if (
            table === 'card_secrets' ||
            LOCAL_BACKUP_TABLES.has(table) ||
            (table === 'app_preferences' && this.isLocalBackupPreference(original['key']))
          ) {
            continue;
          }
          let row = original;
          if (table === 'credit_cards') {
            row = this.withoutCardCredentials(row);
          }
          if (table === 'consumer_wallets' && typeof row['payload'] === 'string') {
            const wallet: unknown = JSON.parse(row['payload']);
            if (
              this.isRecord(wallet) &&
              ((typeof wallet['fastagSourceId'] === 'string' && wallet['fastagSourceId'] !== '') ||
                wallet['kind'] === 'UPI_LITE' ||
                wallet['providerId'] === 'upi-lite') &&
              wallet['allowMealCouponFunding'] === true
            )
              row = {
                ...row,
                payload: JSON.stringify({ ...wallet, allowMealCouponFunding: false }),
              };
          }
          const columns = Object.keys(row);
          if (!columns.length || columns.some((column) => !/^[a-z][a-z0-9_]*$/i.test(column))) {
            throw new Error('The backup database contains invalid columns.');
          }
          const values = columns.map((column) => row[column]);
          const chars = values.reduce<number>(
            (total, cell) => total + (typeof cell === 'string' ? cell.length : 0),
            0,
          );
          if (pendingChars + chars > 512 * 1024) await flushInserts();
          pendingChars += chars;
          pendingInserts.push({
            statement: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
            values,
          });
          if (pendingInserts.length >= 250) await flushInserts();
        }
        await flushInserts();
      }
      await flushInserts();
      await CapacitorSQLite.run({
        database: this.databaseName,
        statement: PARKING_RETENTION_SQL,
        values: [this.environment.parkingHistoryLimit ?? 100],
        transaction: false,
      });
      for (const statement of RECONCILE_BANK_ACTIVITY_LATEST) {
        await CapacitorSQLite.run({
          database: this.databaseName,
          statement,
          values: [],
          transaction: false,
        });
      }
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: RECONCILE_LOCAL_SMS_BINDINGS.join(';\n'),
      });
      await reconcileCategoryCatalog({
        query: async <T extends Record<string, unknown>>(
          statement: string,
          values: readonly unknown[] = [],
        ) => {
          const result = await CapacitorSQLite.query({
            database: this.databaseName,
            statement,
            values: [...values],
          });
          return (result.values ?? []) as T[];
        },
        run: async (statement, values = []) => {
          const result = await CapacitorSQLite.run({
            database: this.databaseName,
            statement,
            values: [...values],
            transaction: false,
          });
          return result.changes?.changes ?? 0;
        },
      });
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: [CLASSIFY_LEGACY_ADJUSTMENTS, ...RECONCILE_SPLIT_GROUPS].join(';\n'),
      });
      await CapacitorSQLite.run({
        database: this.databaseName,
        statement: `INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
        values: [INITIAL_DATA_KEY, 'RESTORED'],
        transaction: false,
      });
      {
        const violations = await CapacitorSQLite.query({
          database: this.databaseName,
          statement: 'PRAGMA foreign_key_check',
          values: [],
        });
        if (violations.values?.length) throw new Error('The backup has invalid record references.');
      }
      verify();
      if (commit) {
        await commit();
      } else {
        if (this.isAndroid) throw new Error('Native backup authorization is required.');
        await CapacitorSQLite.commitTransaction({ database: this.databaseName });
      }
    } catch (error: unknown) {
      await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
      throw error;
    }
  }

  private async assertBackupWalletLimit(
    rows: readonly Record<string, unknown>[],
    signal: AbortSignal,
  ): Promise<void> {
    let active = 0;
    for (const row of rows) {
      signal.throwIfAborted();
      const archived = row['archived'];
      const result = await CapacitorSQLite.query({
        database: this.databaseName,
        statement: CLASSIFY_BACKUP_WALLET,
        values: [
          typeof archived === 'boolean' ? String(Number(archived)) : String(archived),
          row['payload'] ?? null,
        ],
      });
      const count = Number(result.values?.[0]?.['active_regular'] ?? -1);
      if (count < 0) throw new Error('Invalid CardNest consumer wallet.');
      active += count;
    }
    if (active > this.environment.maxWallets)
      throw new Error(
        'This backup exceeds the configured limit of ' +
          this.environment.maxWallets +
          ' active consumer wallets.',
      );
  }

  private orderWalletEventsForRestore(
    rows: readonly Record<string, unknown>[],
  ): readonly Record<string, unknown>[] {
    const byId = new Map(
      rows.filter((row) => typeof row['id'] === 'string').map((row) => [String(row['id']), row]),
    );
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const ordered: Record<string, unknown>[] = [];
    const visit = (row: Record<string, unknown>): void => {
      const id = String(row['id'] ?? '');
      if (visited.has(id)) return;
      if (visiting.has(id))
        throw new Error('The backup contains cyclic wallet event relationships.');
      visiting.add(id);
      let payload: Record<string, unknown> | null = null;
      if (typeof row['payload'] === 'string') {
        try {
          const parsed: unknown = JSON.parse(row['payload']);
          if (this.isRecord(parsed)) payload = parsed;
        } catch {
          throw new Error('The backup contains an invalid consumer-wallet event.');
        }
      }
      const parentId =
        (typeof row['reversal_of_event_id'] === 'string' && row['reversal_of_event_id']) ||
        (typeof payload?.['reversalOfEventId'] === 'string' ? payload['reversalOfEventId'] : '');
      const parent = parentId ? byId.get(parentId) : undefined;
      if (parent) visit(parent);
      visiting.delete(id);
      visited.add(id);
      ordered.push(row);
    };
    for (const row of rows) visit(row);
    return ordered;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }

  private async initialiseWebStore(): Promise<void> {
    await customElements.whenDefined('jeep-sqlite');
    const element = document.querySelector<JeepSqliteElement>('jeep-sqlite');
    if (!element) throw new Error('The jeep-sqlite host element is missing.');
    element.wasmPath = new URL('assets', document.baseURI).pathname.replace(/\/$/, '');
    await CapacitorSQLite.initWebStore();
  }
}

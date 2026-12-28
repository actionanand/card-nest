import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { Capacitor } from '@capacitor/core';
import { DropboxSyncError } from '@ng-ar/backup-core';
import { computed, inject, Service, signal } from '@angular/core';
import {
  CLASSIFY_LEGACY_ADJUSTMENTS,
  DATABASE_MIGRATIONS,
  PARKING_RETENTION_SQL,
} from './migrations';
import { clearPlatformDiscovery, prunePlatformDiscovery } from './platform-data';
import { INITIAL_DATA_KEY } from './app-initialization';
import { reconcileCategoryCatalog } from './category-catalog';
import { RECONCILE_BANK_ACTIVITY_LATEST } from './bank-activity-latest';
import { APP_ENVIRONMENT } from '../services/app-environment';
import { revokeNativeBackupAccess } from '../services/native-backup-access';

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

// The Android SQLite JSON exporter fails when a newer migration makes the SQL text
// longer than the table definition it cached. Exporting the application tables directly
// avoids that native substring bug and also gives CardNest a stable, plugin-independent
// backup format.
const BACKUP_TABLES = [
  'app_preferences',
  'categories',
  'credit_cards',
  'card_relationship_groups',
  'card_relationship_members',
  'card_benefits',
  'card_important_links',
  'card_secrets',
  'card_transactions',
  'transaction_links',
  'transaction_split_groups',
  'transaction_split_members',
  'statements',
  'recurring_rules',
  'attachments',
  'emi_plans',
  'emi_installments',
  'loan_commitments',
  'monthly_income',
  'category_limits',
  'category_catalog_state',
  'category_catalog_conflicts',
  'utility_profiles',
  'mobile_recharges',
  'tv_profiles',
  'tv_recharges',
  'lpg_events',
  'bank_activity_profiles',
  'bank_activity_events',
  'bank_activity_candidates',
  'sms_candidates',
  'sms_reconciliation',
  'sms_sync_state',
  'source_transfers',
  'source_balance_adjustments',
  'consumer_wallets',
  'consumer_wallet_events',
  'consumer_wallet_event_allocations',
  'consumer_wallet_return_links',
  'consumer_wallet_credit_provenance',
  'consumer_wallet_credit_provenance_segments',
  'consumer_wallet_expense_reversals',
  'consumer_wallet_split_members',
  'parking_vehicles',
  'parking_sessions',
] as const;

// These credentials and security controls belong to the device receiving a restore.
const DEVICE_BACKUP_PREFERENCES = new Set([
  'security_pin_hash',
  'security_lock_on_background',
  'security_biometric_unlock',
  'card_secret_master_key_v1',
]);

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

/** SQLite gateway. The web build uses the jeep-sqlite WASM database, never key/value app storage. */
@Service()
export class SqliteDatabase {
  private readonly databaseName = 'cardnest';
  private readonly isWeb = Capacitor.getPlatform() === 'web';
  private readonly environment = inject(APP_ENVIRONMENT);
  private writeQueue: Promise<void> = Promise.resolve();
  // Session-local mutation fence for reviewed replacements.
  private backupRevision = 0;
  readonly ready = signal(false);
  /** Invalidates cloud access when the database is reopened or a replacement is attempted. */
  private readonly datasetGenerationState = signal(0);
  readonly datasetGeneration = this.datasetGenerationState.asReadonly();
  private readonly datasetReplacements = signal(0);
  readonly replacingDataset = computed(() => this.datasetReplacements() > 0);
  readonly unavailableReason = signal<string | null>(null);
  readonly discoveryCleanupWarning = signal<string | null>(null);

  async initialise(): Promise<void> {
    const finishReplacement = this.beginDatasetReplacement();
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
    const result = await CapacitorSQLite.query({
      database: this.databaseName,
      statement,
      values: [...values],
    });
    return (result.values ?? []) as readonly T[];
  }

  async run(statement: string, values: readonly unknown[] = []): Promise<number> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const operation = this.writeQueue.then(async () => {
      this.backupRevision++;
      const result = await CapacitorSQLite.run({
        database: this.databaseName,
        statement,
        values: [...values],
        // A single SQLite statement is already atomic. jeep-sqlite cannot begin several
        // explicit transactions concurrently when signal effects persist in parallel.
        transaction: false,
      });
      if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
      return result.changes?.changes ?? 0;
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async exportBackupJson(): Promise<string> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    // The plugin's schema parser treats commas inside CHECK constraints as column
    // separators on web. Export rows directly so backups have the same stable format
    // on every platform and do not depend on re-parsing CREATE TABLE SQL.
    return this.exclusive(() => this.exportPortableBackupJson());
  }

  /** Consistent snapshot, serialized with ledger writes on both platforms. */
  async exportBackupSnapshot(signal: AbortSignal): Promise<{ json: string; revision: string }> {
    if (!this.ready()) throw new Error('SQLite storage is unavailable.');
    return this.exclusive(async () => {
      signal.throwIfAborted();
      if (!this.ready()) throw new Error('SQLite storage is unavailable.');
      const revision = String(this.backupRevision);
      await CapacitorSQLite.beginTransaction({ database: this.databaseName });
      try {
        const json = await this.exportPortableBackupJson(false, signal);
        signal.throwIfAborted();
        await CapacitorSQLite.commitTransaction({ database: this.databaseName });
        return { json, revision };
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
  ): Promise<void> {
    await this.exclusive(async () => {
      const verify = () => {
        signal.throwIfAborted();
        checkAccess();
        if (String(this.backupRevision) !== expectedRevision || this.replacingDataset()) {
          throw new DropboxSyncError('local-changed');
        }
      };
      verify();
      const tables = await this.validateBackup(json, signal);
      this.countBackupReceipts(tables);
      const value = {
        version: 1,
        tables: Array.from(tables, ([name, rows]) => ({ name, rows })),
      };
      await this.restorePortableBackup(value, {
        verify,
        preserveDevicePreferences: true,
        onCommit: () => {
          this.backupRevision++;
          const finishReplacement = this.beginDatasetReplacement();
          finishReplacement();
        },
      });
    });
  }

  private async validateBackup(
    json: string,
    signal: AbortSignal,
  ): Promise<Map<string, readonly Record<string, unknown>[]>> {
    signal.throwIfAborted();
    const parsed: unknown = JSON.parse(json);
    const value =
      this.isRecord(parsed) && parsed['format'] !== 'cardnest-portable-sqlite'
        ? this.convertLegacyBackup(parsed)
        : parsed;
    const latest = DATABASE_MIGRATIONS.at(-1)?.version ?? 1;
    if (
      !this.isRecord(value) ||
      value['format'] !== 'cardnest-portable-sqlite' ||
      value['version'] !== 1 ||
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
      tables.set(name, rows);
    }
    if (
      !tables.has('credit_cards') ||
      !tables.has('card_transactions') ||
      (value['databaseVersion'] === latest && tables.size !== BACKUP_TABLES.length)
    ) {
      throw new Error('Incomplete CardNest backup.');
    }
    this.assertBackupWalletLimit(tables);
    signal.throwIfAborted();
    return tables;
  }

  private convertLegacyBackup(value: Record<string, unknown>): Record<string, unknown> {
    if (
      typeof value['database'] !== 'string' ||
      value['mode'] !== 'full' ||
      value['encrypted'] === true ||
      !Array.isArray(value['tables'])
    ) {
      throw new Error('Unsupported historical CardNest database export.');
    }
    this.repairLegacyPluginExport(value);
    const tables = (value['tables'] as unknown[]).map((table) => {
      if (
        !this.isRecord(table) ||
        !Array.isArray(table['schema']) ||
        (table['values'] !== undefined && !Array.isArray(table['values']))
      ) {
        throw new Error('Invalid historical CardNest backup table.');
      }
      // The plugin includes table constraints in the same list as column definitions.
      const columns = (table['schema'] as unknown[])
        .filter((field) => this.isRecord(field) && typeof field['column'] === 'string')
        .map((field) => String((field as Record<string, unknown>)['column']));
      if (columns.length === 0 || new Set(columns).size !== columns.length) {
        throw new Error('Invalid historical CardNest backup columns.');
      }
      const rows = ((table['values'] ?? []) as unknown[]).map((row) => {
        if (!Array.isArray(row) || row.length !== columns.length) {
          throw new Error('Invalid historical CardNest backup row.');
        }
        return Object.fromEntries(columns.map((column, index) => [column, row[index]]));
      });
      return { name: table['name'], rows };
    });
    return {
      format: 'cardnest-portable-sqlite',
      version: 1,
      databaseVersion: value['version'],
      tables,
    };
  }

  private countBackupReceipts(
    tables: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  ): number {
    let count = 0;
    const attachments = new Map(
      (tables.get('attachments') ?? []).map((attachment) => [attachment['id'], attachment]),
    );
    for (const name of ['card_transactions', 'consumer_wallet_events']) {
      for (const row of tables.get(name) ?? []) {
        if (typeof row['payload'] !== 'string') throw new Error('Invalid CardNest backup record.');
        const payload: unknown = JSON.parse(row['payload']);
        if (!this.isRecord(payload)) throw new Error('Invalid CardNest backup record.');
        const receipts = payload['attachmentIds'];
        if (receipts === undefined) continue;
        if (!Array.isArray(receipts)) throw new Error('Invalid CardNest receipt references.');
        for (const receipt of receipts as unknown[]) {
          if (typeof receipt !== 'string' || !receipt) {
            throw new Error('Invalid CardNest receipt reference.');
          }
          const attachment = attachments.get(receipt);
          const source =
            attachment?.['transaction_id'] === row['id'] ? attachment?.['private_path'] : receipt;
          if (typeof source !== 'string' || !source.startsWith('data:')) {
            throw new Error('This backup references a receipt without including its bytes.');
          }
          const separator = source.indexOf(',');
          if (
            separator < 0 ||
            !source.slice(0, separator).endsWith(';base64') ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(source.slice(separator + 1)) ||
            (source.length - separator - 1) % 4 !== 0
          ) {
            throw new Error('Invalid CardNest receipt bytes.');
          }
          count++;
        }
      }
    }
    return count;
  }

  /** Shares the ledger write queue. Use only the supplied session inside work. */
  async atomic<T>(work: (session: DatabaseSession) => Promise<T>): Promise<T> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const operation = this.writeQueue.then(async () => {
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
        value = await work(session);
        await CapacitorSQLite.commitTransaction({ database: this.databaseName });
      } catch (error: unknown) {
        await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
        throw error;
      }
      if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
      return value;
    });
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  async restoreBackupJson(json: string): Promise<void> {
    const finishReplacement = this.beginDatasetReplacement();
    this.discoveryCleanupWarning.set(null);
    try {
      await this.exclusive(async () => {
        this.backupRevision++;
        await this.restoreBackupJsonUnqueued(json);
      });
    } finally {
      finishReplacement();
    }
  }

  private beginDatasetReplacement(): () => void {
    revokeNativeBackupAccess();
    this.datasetGenerationState.update((generation) => generation + 1);
    this.datasetReplacements.update((count) => count + 1);
    return () => this.datasetReplacements.update((count) => count - 1);
  }

  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const operation = this.writeQueue.then(work);
    this.writeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async restoreBackupJsonUnqueued(json: string): Promise<void> {
    if (!this.ready()) throw new Error('SQLite database is unavailable.');
    const parsed = JSON.parse(json) as Record<string, unknown>;
    if (parsed['format'] === 'cardnest-portable-sqlite') {
      await this.restorePortableBackup(parsed);
      return;
    }
    this.repairLegacyPluginExport(parsed);
    parsed['database'] = this.databaseName;
    parsed['overwrite'] = true;
    parsed['encrypted'] = false;
    parsed['mode'] = 'full';
    const jsonstring = JSON.stringify(parsed);
    const validation = await CapacitorSQLite.isJsonValid({ jsonstring });
    if (!validation.result) throw new Error('The backup database is invalid.');
    const originalDatabase = await this.exportPortableBackupJson(true);
    try {
      await this.closeCurrentDatabase();
      this.ready.set(false);
      await CapacitorSQLite.importFromJson({ jsonstring });
      // The legacy importer closes its temporary connection. Reopen and migrate before
      // persisting the restore marker or saving the web store.
      await this.initialise();
      if (!this.ready()) throw new Error('The restored database could not be opened.');
      await this.assertConsumerWalletLimit();
      await CapacitorSQLite.run({
        database: this.databaseName,
        statement: `INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
        values: [INITIAL_DATA_KEY, 'RESTORED'],
        transaction: false,
      });
      if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
    } catch (error: unknown) {
      try {
        await this.restoreOriginalDatabase(originalDatabase);
      } catch (rollbackError: unknown) {
        this.ready.set(false);
        throw new Error(
          'The legacy backup could not be restored, and CardNest could not fully recover the original database.',
          { cause: rollbackError },
        );
      }
      throw error;
    }
    await this.clearPlatformDiscoveryAfterCommit();
  }

  private async closeCurrentDatabase(): Promise<void> {
    try {
      await CapacitorSQLite.close({ database: this.databaseName });
    } catch {
      // A closed connection is safe to continue with.
    }
    try {
      await CapacitorSQLite.closeConnection({ database: this.databaseName, readonly: false });
    } catch {
      // The importer can continue when no retained connection exists.
    }
  }

  private async restoreOriginalDatabase(json: string): Promise<void> {
    await this.closeCurrentDatabase();
    this.ready.set(false);
    await this.initialise();
    if (!this.ready()) throw new Error('The original database could not be reopened.');
    await this.restorePortableBackup(JSON.parse(json) as Record<string, unknown>, {
      clearDiscovery: false,
      reconcile: false,
      markRestored: false,
    });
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

  private repairLegacyPluginExport(value: Record<string, unknown>): void {
    if (!Array.isArray(value['tables'])) return;

    for (const table of value['tables']) {
      if (!this.isRecord(table) || table['name'] !== 'credit_cards') continue;
      if (!Array.isArray(table['schema']) || !Array.isArray(table['values'])) continue;

      const schema = table['schema'];
      const lastDigitsIndex = schema.findIndex(
        (entry) => this.isRecord(entry) && entry['column'] === 'last_digits',
      );
      const phantomColumnIndex = schema.findIndex(
        (entry) => this.isRecord(entry) && entry['column'] === '5' && entry['value'] === '(4, 5))',
      );
      const rowsHaveExpectedLength = table['values'].every(
        (row) => Array.isArray(row) && row.length === schema.length - 1,
      );
      if (lastDigitsIndex < 0 || phantomColumnIndex < 0 || !rowsHaveExpectedLength) continue;

      const lastDigitsSchema = schema[lastDigitsIndex];
      if (!this.isRecord(lastDigitsSchema)) continue;
      lastDigitsSchema['value'] = 'TEXT NOT NULL CHECK(length(last_digits) IN (4, 5))';
      table['schema'] = schema.filter((_, index) => index !== phantomColumnIndex);
    }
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
      await this.deleteWalletDataInTransaction();
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: [
          ...DELETE_TABLES.map((table) => `DELETE FROM ${table}`),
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
    await CapacitorSQLite.execute({
      database: this.databaseName,
      transaction: true,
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
    });
    if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
    return removed;
  }

  private async exportPortableBackupJson(
    includePendingSmsPayload = false,
    suiteSignal?: AbortSignal,
  ): Promise<string> {
    const versionResult = await CapacitorSQLite.query({
      database: this.databaseName,
      statement: 'PRAGMA user_version;',
      values: [],
    });
    const tables: string[] = [];
    for (const name of BACKUP_TABLES) {
      suiteSignal?.throwIfAborted();
      if (suiteSignal && name === 'card_secrets') {
        tables.push(JSON.stringify({ name, rows: [] }));
        continue;
      }
      const result = await CapacitorSQLite.query({
        database: this.databaseName,
        statement:
          name === 'sms_candidates' && !includePendingSmsPayload
            ? `SELECT id, provider_id, event_at, kind, state, NULL AS payload, transaction_id, updated_at, decision, read_at, received_at FROM sms_candidates`
            : `SELECT * FROM ${name}`,
        values: [],
      });
      const rows = (result.values ?? []) as Record<string, unknown>[];
      const portableRows: Record<string, unknown>[] = [];
      for (const row of rows) {
        suiteSignal?.throwIfAborted();
        if (
          suiteSignal &&
          name === 'app_preferences' &&
          DEVICE_BACKUP_PREFERENCES.has(String(row['key']))
        )
          continue;
        if (suiteSignal && name === 'credit_cards') {
          portableRows.push(this.withoutCardCredentials(row));
          continue;
        }
        portableRows.push(
          name === 'card_transactions' || (suiteSignal && name === 'consumer_wallet_events')
            ? await this.embedReceiptMedia(row, suiteSignal)
            : suiteSignal && name === 'attachments' && typeof row['private_path'] === 'string'
              ? {
                  ...row,
                  private_path: await this.embedReceiptReference(row['private_path'], suiteSignal),
                }
              : row,
        );
      }
      const serializedRows = suiteSignal
        ? portableRows
            .map((row) =>
              JSON.stringify(
                Object.fromEntries(
                  Object.keys(row)
                    .sort()
                    .map((key) => [key, row[key]]),
                ),
              ),
            )
            .sort()
        : portableRows.map((row) => JSON.stringify(row));
      tables.push(
        '{"name":' + JSON.stringify(name) + ',"rows":[' + serializedRows.join(',') + ']}',
      );
    }
    const version = Number(versionResult.values?.[0]?.['user_version'] ?? 0);
    return (
      '{"format":"cardnest-portable-sqlite","version":1,"databaseVersion":' +
      version +
      ',"tables":[' +
      tables.join(',') +
      ']}'
    );
  }

  private withoutCardCredentials(row: Record<string, unknown>): Record<string, unknown> {
    if (typeof row['payload'] !== 'string') throw new DropboxSyncError('invalid-backup');
    const card: unknown = JSON.parse(row['payload']);
    if (!this.isRecord(card)) throw new DropboxSyncError('invalid-backup');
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
    const attachmentIds = await Promise.all(
      storedAttachmentIds.map(async (attachment: unknown, index: number) => {
        if (typeof attachment !== 'string' || attachment.startsWith('data:')) return attachment;
        if (!attachment.startsWith('blob:') && !/^(?:[a-z][a-z0-9+.-]*:\/\/|\/)/i.test(attachment))
          return attachment;
        try {
          return await this.embedReceiptReference(attachment, signal);
        } catch (error: unknown) {
          throw new Error(
            `Receipt ${index + 1} for transaction ${String(transaction['id'] ?? row['id'])} could not be embedded. Restore the receipt on this device before creating a portable backup.`,
            { cause: error },
          );
        }
      }),
    );
    return { ...row, payload: JSON.stringify({ ...transaction, attachmentIds }) };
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
    value: Record<string, unknown>,
    options: {
      clearDiscovery?: boolean;
      reconcile?: boolean;
      markRestored?: boolean;
      verify?: () => void;
      onCommit?: () => void;
      preserveDevicePreferences?: boolean;
    } = {},
  ): Promise<void> {
    if (value['version'] !== 1 || !Array.isArray(value['tables'])) {
      throw new Error('The backup database is invalid.');
    }
    const allowedTables = new Set<string>(BACKUP_TABLES);
    const backupTables = new Map<string, readonly Record<string, unknown>[]>();
    for (const item of value['tables']) {
      if (
        !this.isRecord(item) ||
        typeof item['name'] !== 'string' ||
        !Array.isArray(item['rows'])
      ) {
        throw new Error('The backup database is invalid.');
      }
      if (!allowedTables.has(item['name']) || !item['rows'].every((row) => this.isRecord(row))) {
        throw new Error('The backup database contains an unsupported table.');
      }
      backupTables.set(item['name'], item['rows'] as readonly Record<string, unknown>[]);
    }
    this.assertBackupWalletLimit(backupTables);

    await CapacitorSQLite.beginTransaction({ database: this.databaseName });
    try {
      options.verify?.();
      const preferences = options.preserveDevicePreferences
        ? await CapacitorSQLite.query({
            database: this.databaseName,
            statement: 'SELECT key, encrypted_value FROM app_preferences WHERE key IN (?, ?, ?, ?)',
            values: [...DEVICE_BACKUP_PREFERENCES],
          })
        : undefined;
      await this.deleteWalletDataInTransaction();
      await CapacitorSQLite.execute({
        database: this.databaseName,
        transaction: false,
        statements: DELETE_TABLES.map((table) => `DELETE FROM ${table}`).join(';\n'),
      });
      let pendingInserts: { statement: string; values: unknown[] }[] = [];
      let pendingTable = '';
      const flushInserts = async () => {
        if (!pendingInserts.length) return;
        options.verify?.();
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
            options.preserveDevicePreferences &&
            (table === 'card_secrets' ||
              (table === 'app_preferences' &&
                DEVICE_BACKUP_PREFERENCES.has(String(original['key']))))
          ) {
            continue;
          }
          let row =
            table === 'sms_candidates' && !('read_at' in original)
              ? {
                  ...original,
                  read_at: ['IMPORTED', 'MATCHED_EXISTING', 'REJECTED', 'IGNORED'].includes(
                    String(original['state']),
                  )
                    ? original['updated_at']
                    : null,
                }
              : original;
          if (options.preserveDevicePreferences && table === 'credit_cards') {
            row = this.withoutCardCredentials(row);
          }
          if (table === 'consumer_wallets' && typeof row['payload'] === 'string') {
            const wallet: unknown = JSON.parse(row['payload']);
            if (
              this.isRecord(wallet) &&
              (wallet['fastagSourceId'] ||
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
          pendingInserts.push({
            statement: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
            values: columns.map((column) => row[column]),
          });
          if (pendingInserts.length >= 250) await flushInserts();
        }
        await flushInserts();
      }
      await flushInserts();
      if (options.reconcile !== false) {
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
        // Portable imports rebuild rowids. Pending evidence stays durable, but its local replay cursor must restart.
        await CapacitorSQLite.run({
          database: this.databaseName,
          statement: "DELETE FROM app_preferences WHERE key='bank_activity_discovery_cursor'",
          values: [],
          transaction: false,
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
          statements: `${CLASSIFY_LEGACY_ADJUSTMENTS};
        UPDATE transaction_split_groups SET anchor_transaction_id=(SELECT transaction_id FROM transaction_split_members WHERE group_id=transaction_split_groups.id ORDER BY transaction_id LIMIT 1) WHERE anchor_transaction_id IS NULL;
        UPDATE transaction_split_groups SET currency_code=COALESCE((SELECT currency_code FROM card_transactions WHERE id=anchor_transaction_id),'INR'),updated_at=created_at WHERE updated_at='';`,
        });
      }
      if (options.markRestored !== false)
        await CapacitorSQLite.run({
          database: this.databaseName,
          statement: `INSERT INTO app_preferences(key,encrypted_value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET encrypted_value=excluded.encrypted_value`,
          values: [INITIAL_DATA_KEY, 'RESTORED'],
          transaction: false,
        });
      for (const preference of preferences?.values ?? []) {
        await CapacitorSQLite.run({
          database: this.databaseName,
          statement: 'INSERT INTO app_preferences(key, encrypted_value) VALUES (?, ?)',
          values: [preference['key'], preference['encrypted_value']],
          transaction: false,
        });
      }
      if (options.verify) {
        const violations = await CapacitorSQLite.query({
          database: this.databaseName,
          statement: 'PRAGMA foreign_key_check',
          values: [],
        });
        if (violations.values?.length) throw new Error('The backup has invalid record references.');
      }
      options.verify?.();
      await CapacitorSQLite.commitTransaction({ database: this.databaseName });
    } catch (error: unknown) {
      await CapacitorSQLite.rollbackTransaction({ database: this.databaseName });
      throw error;
    }
    options.onCommit?.();
    if (this.isWeb) await CapacitorSQLite.saveToStore({ database: this.databaseName });
    if (options.clearDiscovery !== false) await this.clearPlatformDiscoveryAfterCommit();
  }

  private assertBackupWalletLimit(
    tables: ReadonlyMap<string, readonly Record<string, unknown>[]>,
  ): void {
    const activeWallets = (tables.get('consumer_wallets') ?? []).filter((row) => {
      const active = row['archived'] === 0 || row['archived'] === '0' || row['archived'] === false;
      let isFastag: boolean;
      try {
        isFastag = !!(JSON.parse(String(row['payload'] ?? '{}')) as { fastagSourceId?: string })
          .fastagSourceId;
      } catch {
        isFastag = false;
      }
      return active && !isFastag;
    });
    if (activeWallets.length > this.environment.maxWallets)
      throw new Error(
        `This backup exceeds the configured limit of ${this.environment.maxWallets} active consumer wallets.`,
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

  private async assertConsumerWalletLimit(): Promise<void> {
    const result = await CapacitorSQLite.query({
      database: this.databaseName,
      statement:
        "SELECT COUNT(*) AS count FROM consumer_wallets WHERE archived=0 AND json_extract(payload,'$.fastagSourceId') IS NULL",
      values: [],
    });
    const count = Number(result.values?.[0]?.['count'] ?? 0);
    if (count > this.environment.maxWallets)
      throw new Error(
        `This backup exceeds the configured limit of ${this.environment.maxWallets} active consumer wallets.`,
      );
  }

  private async clearPlatformDiscoveryAfterCommit(): Promise<void> {
    try {
      await clearPlatformDiscovery();
      this.discoveryCleanupWarning.set(null);
    } catch (error: unknown) {
      const detail = error instanceof Error ? ` (${error.message})` : '';
      this.discoveryCleanupWarning.set(
        `Backup data was restored, but pending Android SMS discovery evidence could not be cleared and remains available.${detail}`,
      );
    }
  }

  private async initialiseWebStore(): Promise<void> {
    await customElements.whenDefined('jeep-sqlite');
    const element = document.querySelector<JeepSqliteElement>('jeep-sqlite');
    if (!element) throw new Error('The jeep-sqlite host element is missing.');
    element.wasmPath = new URL('assets', document.baseURI).pathname.replace(/\/$/, '');
    await CapacitorSQLite.initWebStore();
  }
}

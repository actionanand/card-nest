import { CapacitorSQLite } from '@capacitor-community/sqlite';
import { encodeBackup, openBackup } from '@ng-ar/backup-core';
import type { SqliteDatabase } from './sqlite-database';

const limit = 64 * 1024 * 1024;

export async function createBackupFixture(database: SqliteDatabase, password: string) {
  const signal = new AbortController().signal;
  const { bytes } = await database.exportBackupSnapshot(signal);
  const contents = await encodeBackup(bytes, limit, limit, password, false, signal);
  return { contents, fileName: 'synthetic.bkcn' };
}

export async function commitRestoreFixture(): Promise<void> {
  // These tests exercise a native-shaped SQLite mock. The actual host generation
  // and cancellation guard runs in the isolated Android application.
  await CapacitorSQLite.commitTransaction({ database: 'cardnest' });
}

export async function replaceBackupFixture(database: SqliteDatabase, json: string) {
  const signal = new AbortController().signal;
  const { revision } = await database.exportBackupSnapshot(signal);
  await database.replaceBackup(json, revision, () => undefined, signal, commitRestoreFixture);
}

export async function restoreBackupFixture(
  database: SqliteDatabase,
  contents: Blob,
  password: string,
) {
  const decoded = await openBackup(contents, limit, password, true);
  await replaceBackupFixture(database, await decoded.text());
}

export async function readBackupSnapshot(database: SqliteDatabase, signal: AbortSignal) {
  const { bytes, revision } = await database.exportBackupSnapshot(signal);
  const json =
    typeof bytes.text === 'function'
      ? await bytes.text()
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(bytes);
        });
  return { json, revision };
}

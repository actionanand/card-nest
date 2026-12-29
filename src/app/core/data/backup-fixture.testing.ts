import { encodeBackup, openBackup } from '@ng-ar/backup-core';
import type { SqliteDatabase } from './sqlite-database';

const limit = 64 * 1024 * 1024;

export async function createBackupFixture(database: SqliteDatabase, password: string) {
  const signal = new AbortController().signal;
  const { json } = await database.exportBackupSnapshot(signal);
  const contents = await encodeBackup(new Blob([json]), limit, limit, password, false, signal);
  return { contents, fileName: 'synthetic.bkcn' };
}

export async function replaceBackupFixture(database: SqliteDatabase, json: string) {
  const signal = new AbortController().signal;
  const { revision } = await database.exportBackupSnapshot(signal);
  await database.replaceBackup(json, revision, () => undefined, signal);
}

export async function restoreBackupFixture(
  database: SqliteDatabase,
  contents: Blob,
  password: string,
) {
  const decoded = await openBackup(contents, limit, password, true);
  await replaceBackupFixture(database, await decoded.text());
}

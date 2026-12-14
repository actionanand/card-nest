import { inject, Injectable, signal } from '@angular/core';
import { DropboxSyncError } from '@ng-ar/dropbox-sync';
import type { DropboxDataAdapter, RestoreReview, SyncSnapshot } from '@ng-ar/dropbox-sync';
import { SqliteDatabase } from '../../core/data/sqlite-database';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';

/** Cloud backup pilot: never writes or replaces the local financial database. */
@Injectable()
export class CardNestDropboxAdapter implements DropboxDataAdapter {
  private readonly database = inject(SqliteDatabase);
  private readonly lock = inject(AppLockService);
  private readonly pin = inject(ApplicationPinService);
  private readonly access = signal(false);
  private authorizationGeneration = 0;
  readonly authorized = this.access.asReadonly();

  async authorize(confirmed: boolean, pin: string): Promise<void> {
    this.revoke();
    const generation = this.authorizationGeneration;
    if (!confirmed || !this.available()) {
      throw new Error('Confirm test data and unlock CardNest first.');
    }
    if (this.pin.hasPin() && !(await this.pin.verifyPin(pin))) {
      throw new Error('The application PIN is incorrect.');
    }
    if (generation !== this.authorizationGeneration || !this.available()) {
      throw new Error('CardNest authorization was interrupted.');
    }
    this.access.set(true);
  }

  revoke(): void {
    this.authorizationGeneration++;
    this.access.set(false);
  }

  private available(): boolean {
    return this.database.ready() && !this.lock.locked() && this.lock.foreground();
  }

  private requireAccess(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (!this.authorized() || !this.available()) throw new DropboxSyncError('cancelled');
  }

  async snapshot(signal: AbortSignal): Promise<SyncSnapshot> {
    this.requireAccess(signal);
    const { json, revision } = await this.database.exportDropboxSnapshot(signal);
    this.requireAccess(signal);
    const bytes = new TextEncoder().encode(json);
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const fingerprint = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.requireAccess(signal);
    return { revision: revision + ':' + fingerprint, fingerprint, bytes: new Blob([bytes]) };
  }

  async preview(bytes: Blob, signal: AbortSignal): Promise<RestoreReview> {
    this.requireAccess(signal);
    const json = await bytes.text();
    this.requireAccess(signal);
    const counts = await this.database.inspectDropboxBackup(json, signal).catch(() => {
      this.requireAccess(signal);
      throw new DropboxSyncError('invalid-backup');
    });
    this.requireAccess(signal);
    return {
      summary: 'Encrypted CardNest backup opened and its table schema verified.',
      details: [
        `${counts.tables} tables; ${counts.cards} cards; ${counts.transactions} transactions.`,
        'Read-only preview. Replacing or merging your database is not enabled in this pilot.',
      ],
      canReplace: false,
      canMerge: false,
    };
  }

  async applyRestore(): Promise<void> {
    throw new DropboxSyncError('unsupported-platform');
  }
}

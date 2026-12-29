import { DOCUMENT } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { Service, computed, inject, signal } from '@angular/core';
import { type BackupDataAdapter, DropboxSyncError } from '@ng-ar/backup-ui';
import { BackupRevisionConflict, SqliteDatabase } from '../../core/data/sqlite-database';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import {
  authorizeNativeBackup,
  hasNativeBackupAccess,
  revokeNativeBackupAccess,
  releaseNativeBackupAccess,
} from '../../core/services/native-backup-access';
import { AppLockService } from '../../core/services/app-lock.service';
import { ApplicationPinService } from '../../core/services/application-pin.service';

@Service()
export class CardNestBackup implements BackupDataAdapter {
  private readonly database = inject(SqliteDatabase);
  private readonly lock = inject(AppLockService);
  private readonly pin = inject(ApplicationPinService);
  private readonly document = inject(DOCUMENT);
  private readonly namespace = inject(APP_ENVIRONMENT).dropboxSync?.namespace ?? 'cardnest';
  private readonly grant = signal<{
    readonly dataset: number;
    readonly credential: number;
    readonly lock: number;
  } | null>(null);
  private generation = 0;

  readonly available = computed(
    () => this.database.ready() && !this.database.replacingDataset() && !this.lock.locked(),
  );
  readonly authorized = computed(() => {
    const grant = this.grant();
    return (
      this.available() &&
      grant?.dataset === this.database.datasetGeneration() &&
      grant.credential === this.pin.credentialRevision() &&
      grant.lock === this.lock.lockRevision()
    );
  });

  async authorize(pin: string): Promise<void> {
    this.revoke();
    const generation = this.generation;
    const dataset = this.database.datasetGeneration();
    const credential = this.pin.credentialRevision();
    const lock = this.lock.lockRevision();
    if (!this.available()) throw new DropboxSyncError('permission');
    if (Capacitor.getPlatform() === 'android') {
      await authorizeNativeBackup(this.namespace, pin);
    } else if (this.pin.hasPin() && !(await this.pin.verifyPin(pin))) {
      throw new Error('The application PIN is incorrect.');
    }
    if (
      generation !== this.generation ||
      dataset !== this.database.datasetGeneration() ||
      credential !== this.pin.credentialRevision() ||
      lock !== this.lock.lockRevision() ||
      !this.available() ||
      !hasNativeBackupAccess()
    ) {
      throw new DropboxSyncError('cancelled');
    }
    this.grant.set({ dataset, credential, lock });
  }

  revoke(release = false): void {
    if (release) releaseNativeBackupAccess();
    else revokeNativeBackupAccess();
    this.generation++;
    this.grant.set(null);
  }

  private requireAccess(signal: AbortSignal, generation: number): void {
    signal.throwIfAborted();
    if (!this.authorized() || generation !== this.generation || !hasNativeBackupAccess()) {
      throw new DropboxSyncError('cancelled');
    }
  }

  async snapshot(signal: AbortSignal) {
    const generation = this.generation;
    this.requireAccess(signal, generation);
    const { json, revision } = await this.database.exportBackupSnapshot(signal);
    this.requireAccess(signal, generation);
    const payload = new TextEncoder().encode(json);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', payload));
    const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.requireAccess(signal, generation);
    return { revision, fingerprint, bytes: new Blob([payload]) };
  }

  async preview(bytes: Blob, signal: AbortSignal) {
    const generation = this.generation;
    this.requireAccess(signal, generation);
    try {
      const payload = await bytes.text();
      this.requireAccess(signal, generation);
      const counts = await this.database.inspectBackup(payload, signal);
      this.requireAccess(signal, generation);
      return {
        summary: 'Replace the CardNest data currently stored on this device.',
        details: [
          counts.cards +
            ' cards, ' +
            counts.transactions +
            ' transactions and ' +
            counts.receipts +
            ' receipt references across ' +
            counts.tables +
            ' tables.',
        ],
        canReplace: true,
        canMerge: false,
      };
    } catch {
      this.requireAccess(signal, generation);
      throw new DropboxSyncError('invalid-backup');
    }
  }

  async applyRestore(
    bytes: Blob,
    mode: 'replace' | 'merge',
    expectedRevision: string,
    signal: AbortSignal,
  ): Promise<void> {
    const generation = this.generation;
    const checkAccess = () => this.requireAccess(signal, generation);
    checkAccess();
    if (mode !== 'replace') throw new DropboxSyncError('conflict');
    try {
      await this.database.replaceBackup(await bytes.text(), expectedRevision, checkAccess, signal);
    } catch (error) {
      if (error instanceof BackupRevisionConflict) throw new DropboxSyncError('local-changed');
      throw error;
    }
    this.revoke();
    // Re-run the startup sequence so all ledger, preference, and notification state is reloaded.
    this.document.defaultView?.setTimeout(() => this.document.defaultView?.location.reload(), 0);
  }
}

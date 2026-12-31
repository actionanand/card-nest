import { DOCUMENT } from '@angular/common';
import { Capacitor } from '@capacitor/core';
import { Service, computed, inject, signal } from '@angular/core';
import { type BackupDataAdapter, DropboxSyncError } from '@ng-ar/backup-ui';
import { BackupRevisionConflict, SqliteDatabase } from '../../core/data/sqlite-database';
import { PROTECTED_CARD_RESTORE_NOTICE } from '../../core/data/backup-schema';
import { APP_ENVIRONMENT } from '../../core/services/app-environment';
import {
  requestNativeBackupAccess,
  commitNativeBackupRestore,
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
    readonly nativeGeneration: string | null;
  } | null>(null);
  // Acknowledgement is memory-only, tied to the test dataset and security
  // state. It is not a host-access grant and survives only ordinary navigation.
  private readonly validationConsent = signal<{
    readonly dataset: number;
    readonly credential: number;
    readonly lock: number;
  } | null>(null);
  private generation = 0;

  readonly available = computed(
    () =>
      this.database.ready() &&
      !this.database.replacingDataset() &&
      this.pin.credentialLoaded() &&
      !this.lock.locked(),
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

  readonly validationContext = computed(() => ({
    dataset: this.database.datasetGeneration(),
    credential: this.pin.credentialRevision(),
    lock: this.lock.lockRevision(),
  }));
  readonly validationConfirmed = computed(
    () => this.available() && this.validationConsent() === this.validationContext(),
  );

  async authorize(pin: string, confirmedValidation = false): Promise<void> {
    this.revoke();
    const generation = this.generation;
    const dataset = this.database.datasetGeneration();
    const credential = this.pin.credentialRevision();
    const lock = this.lock.lockRevision();
    if (!this.available()) throw new DropboxSyncError('permission');
    const native = Capacitor.getPlatform() === 'android';
    const request = native ? requestNativeBackupAccess(this.namespace, pin) : null;
    try {
      const nativeGeneration = request ? await request.result : null;
      if (!request && this.pin.hasPin() && !(await this.pin.verifyPin(pin))) {
        throw new Error('The application PIN is incorrect.');
      }
      if (
        generation !== this.generation ||
        dataset !== this.database.datasetGeneration() ||
        credential !== this.pin.credentialRevision() ||
        lock !== this.lock.lockRevision() ||
        !this.available() ||
        (nativeGeneration !== null && !hasNativeBackupAccess(nativeGeneration))
      ) {
        throw new DropboxSyncError('cancelled');
      }
      this.grant.set({ dataset, credential, lock, nativeGeneration });
      if (confirmedValidation) this.validationConsent.set(this.validationContext());
    } catch (error: unknown) {
      request?.cancel();
      throw error;
    }
  }

  revoke(release = false): void {
    if (release) releaseNativeBackupAccess();
    else revokeNativeBackupAccess();
    this.generation++;
    this.grant.set(null);
  }

  private requireAccess(signal: AbortSignal, generation: number): void {
    signal.throwIfAborted();
    const nativeGeneration = this.grant()?.nativeGeneration;
    if (
      !this.authorized() ||
      generation !== this.generation ||
      (nativeGeneration && !hasNativeBackupAccess(nativeGeneration))
    ) {
      throw new DropboxSyncError('cancelled');
    }
  }

  async snapshot(signal: AbortSignal) {
    const generation = this.generation;
    this.requireAccess(signal, generation);
    const { bytes, revision } = await this.database.exportBackupSnapshot(signal);
    // The published adapter fingerprint is opaque. Hash fixed-size slices so
    // identifying a snapshot does not allocate a second copy of the ledger.
    const chunkBytes = 4 * 1024 * 1024;
    const hashes = new Uint8Array(32 * Math.ceil(bytes.size / chunkBytes));
    for (let offset = 0; offset < bytes.size; offset += chunkBytes) {
      this.requireAccess(signal, generation);
      const chunk = await bytes.slice(offset, offset + chunkBytes).arrayBuffer();
      hashes.set(
        new Uint8Array(await crypto.subtle.digest('SHA-256', chunk)),
        (32 * offset) / chunkBytes,
      );
    }
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', hashes));
    const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
    this.requireAccess(signal, generation);
    return { revision, fingerprint, bytes };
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
          PROTECTED_CARD_RESTORE_NOTICE,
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
      const nativeGeneration = this.grant()?.nativeGeneration;
      await this.database.replaceBackup(
        await bytes.text(),
        expectedRevision,
        checkAccess,
        signal,
        nativeGeneration ? () => commitNativeBackupRestore(nativeGeneration, signal) : undefined,
      );
    } catch (error) {
      if (error instanceof BackupRevisionConflict) throw new DropboxSyncError('local-changed');
      throw error;
    }
    this.revoke();
    // Re-run the startup sequence so all ledger, preference, and notification state is reloaded.
    this.document.defaultView?.setTimeout(() => this.document.defaultView?.location.reload(), 0);
  }
}

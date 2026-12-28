import { DropboxSyncError } from '@ng-ar/backup-core';

const LEGACY_LIMIT = 64 * 1024 ** 2;
const HISTORICAL_ITERATIONS = 310_000;

interface LegacyEnvelope {
  readonly format: 'cardnest-encrypted-backup';
  readonly version: 1 | 2;
  readonly compression?: 'gzip';
  readonly kdf: {
    readonly algorithm: 'PBKDF2-SHA256';
    readonly iterations: number;
    readonly salt: string;
  };
  readonly cipher: { readonly algorithm: 'AES-GCM'; readonly iv: string; readonly data: string };
}

/** Read the original CardNest envelope. New backups always use the suite format. */
export async function decodeLegacyBackup(
  file: File,
  password: string | undefined,
  signal: AbortSignal,
): Promise<Blob | undefined> {
  if (file.size > LEGACY_LIMIT) throw new DropboxSyncError('too-large');
  signal.throwIfAborted();

  let envelope: Partial<LegacyEnvelope> | null;
  try {
    envelope = JSON.parse(await file.text()) as Partial<LegacyEnvelope> | null;
  } catch {
    return undefined;
  }
  if (envelope?.format !== 'cardnest-encrypted-backup') return undefined;
  if (
    (envelope.version !== 1 && envelope.version !== 2) ||
    envelope.kdf?.algorithm !== 'PBKDF2-SHA256' ||
    envelope.kdf.iterations !== HISTORICAL_ITERATIONS ||
    typeof envelope.kdf.salt !== 'string' ||
    envelope.cipher?.algorithm !== 'AES-GCM' ||
    typeof envelope.cipher.iv !== 'string' ||
    typeof envelope.cipher.data !== 'string' ||
    (envelope.version === 2 && envelope.compression !== 'gzip')
  ) {
    throw new DropboxSyncError('invalid-backup');
  }

  if (!password) throw new DropboxSyncError('password-required');
  let salt: Uint8Array<ArrayBuffer>;
  let iv: Uint8Array<ArrayBuffer>;
  let ciphertext: Uint8Array<ArrayBuffer>;
  try {
    salt = fromBase64(envelope.kdf.salt);
    iv = fromBase64(envelope.cipher.iv);
    ciphertext = fromBase64(envelope.cipher.data);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new Error();
  } catch {
    throw new DropboxSyncError('invalid-backup');
  }

  signal.throwIfAborted();
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: HISTORICAL_ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  signal.throwIfAborted();
  let decrypted: ArrayBuffer;
  try {
    decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  } catch {
    signal.throwIfAborted();
    throw new DropboxSyncError('wrong-password');
  }
  signal.throwIfAborted();
  const payload = new Blob([decrypted]);
  if (envelope.version === 1) return payload;

  if (typeof DecompressionStream !== 'function') throw new DropboxSyncError('invalid-backup');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  const reader = payload.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  let length = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > LEGACY_LIMIT) throw new DropboxSyncError('too-large');
      chunks.push(new Uint8Array(value));
    }
    signal.throwIfAborted();
    return new Blob(chunks);
  } catch (error: unknown) {
    signal.throwIfAborted();
    if (error instanceof DropboxSyncError) throw error;
    throw new DropboxSyncError('invalid-backup');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

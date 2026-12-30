import { registerPlugin } from '@capacitor/core';

interface NativeBackupSecurity {
  revokeBackupAccess(): void;
  releaseBackupAccess(): void;
  beginBackupAuthorization(namespace: string): string | null;
  hasBackupAuthorization(generation: string): boolean;
  cancelBackupAuthorization(request: string): void;
  cancelPendingBackupAuthorization(): void;
  beginBackupCredentialChange(): string | null;
  endBackupCredentialChange(change: string): void;
  cancelBackupRestore(generation: string): void;
}

interface NativeBackupSecurityPlugin {
  authorize(options: {
    namespace: string;
    pin: string;
    request: string;
  }): Promise<{ generation: string }>;
  commitRestore(options: { generation: string }): Promise<void>;
}

const plugin = registerPlugin<NativeBackupSecurityPlugin>('CardNestBackupHost');

function securityBridge(): NativeBackupSecurity | undefined {
  return (globalThis as typeof globalThis & { CardNestNative?: NativeBackupSecurity })
    .CardNestNative;
}

export function requestNativeBackupAccess(namespace: string, pin: string) {
  const bridge = securityBridge();
  const request = bridge?.beginBackupAuthorization(namespace);
  if (!bridge || !request) throw new Error('Backup access is unavailable.');
  return {
    result: plugin.authorize({ namespace, pin, request }).then(({ generation }) => {
      if (generation !== request || !bridge.hasBackupAuthorization(generation))
        throw new Error('Backup access expired.');
      return generation;
    }),
    cancel: () => bridge.cancelBackupAuthorization(request),
  };
}

export function cancelPendingNativeBackupAccess(): void {
  securityBridge()?.cancelPendingBackupAuthorization?.();
}

export async function changeNativeBackupCredentials<T>(write: () => Promise<T>): Promise<T> {
  const bridge = securityBridge();
  const change = bridge?.beginBackupCredentialChange?.();
  if (bridge && !change) throw new Error('The application security settings are unavailable.');
  try {
    return await write();
  } finally {
    if (change) bridge?.endBackupCredentialChange(change);
  }
}

export async function commitNativeBackupRestore(
  generation: string,
  signal: AbortSignal,
): Promise<void> {
  signal.throwIfAborted();
  const cancel = () => securityBridge()?.cancelBackupRestore(generation);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await plugin.commitRestore({ generation });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function hasNativeBackupAccess(generation: string): boolean {
  return securityBridge()?.hasBackupAuthorization?.(generation) === true;
}

export function revokeNativeBackupAccess(): void {
  securityBridge()?.revokeBackupAccess?.();
}

export function releaseNativeBackupAccess(): void {
  securityBridge()?.releaseBackupAccess?.();
}

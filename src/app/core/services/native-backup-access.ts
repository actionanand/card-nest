import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeBackupSecurity {
  revokeBackupAccess(): void;
  releaseBackupAccess(): void;
  hasBackupAccess(): boolean;
  cancelBackupRestore(generation: string): void;
}

interface NativeBackupSecurityPlugin {
  authorize(options: { namespace: string; pin: string }): Promise<{ generation: string }>;
  commitRestore(options: { generation: string }): Promise<void>;
}

const plugin = registerPlugin<NativeBackupSecurityPlugin>('CardNestBackupHost');

function securityBridge(): NativeBackupSecurity | undefined {
  return (globalThis as typeof globalThis & { CardNestNative?: NativeBackupSecurity })
    .CardNestNative;
}

export async function authorizeNativeBackup(namespace: string, pin: string): Promise<string> {
  return (await plugin.authorize({ namespace, pin })).generation;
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

export function hasNativeBackupAccess(): boolean {
  return Capacitor.getPlatform() !== 'android' || securityBridge()?.hasBackupAccess?.() === true;
}

export function revokeNativeBackupAccess(): void {
  securityBridge()?.revokeBackupAccess?.();
}

export function releaseNativeBackupAccess(): void {
  securityBridge()?.releaseBackupAccess?.();
}

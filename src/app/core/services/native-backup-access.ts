import { Capacitor, registerPlugin } from '@capacitor/core';

interface NativeBackupSecurity {
  revokeBackupAccess(): void;
  releaseBackupAccess(): void;
  hasBackupAccess(): boolean;
}

interface NativeBackupSecurityPlugin {
  authorize(options: { namespace: string; pin: string }): Promise<void>;
}

const plugin = registerPlugin<NativeBackupSecurityPlugin>('CardNestBackupHost');

function securityBridge(): NativeBackupSecurity | undefined {
  return (globalThis as typeof globalThis & { CardNestNative?: NativeBackupSecurity })
    .CardNestNative;
}

export async function authorizeNativeBackup(namespace: string, pin: string): Promise<void> {
  await plugin.authorize({ namespace, pin });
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

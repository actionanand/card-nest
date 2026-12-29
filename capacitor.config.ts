import type { CapacitorConfig } from '@capacitor/cli';
import { environment as production } from './src/environments/environment';
import { environment as backupValidation } from './src/environments/environment.backup-validation';
import { CARDNEST_APP_NAME } from './src/environments/dropbox.config';

const isolated = process.env['CARDNEST_BACKUP_VALIDATION'] === '1';
const environment = isolated ? backupValidation : production;

const config: CapacitorConfig = {
  appId: isolated
    ? 'com.actionanand.cardnest.app.backupvalidation'
    : 'com.actionanand.cardnest.app',
  appName: isolated ? 'CardNest Backup Validation' : CARDNEST_APP_NAME,
  loggingBehavior: 'none',
  webDir: 'dist/card-nest/browser',
  server: { androidScheme: 'https' },
  android: {
    backgroundColor: '#28684e',
    includePlugins: [
      '@capacitor-community/sqlite',
      '@capacitor/camera',
      '@capacitor/filesystem',
      '@capacitor/local-notifications',
      '@ng-ar/manual-backup',
      '@ng-ar/dropbox-sync',
    ],
  },
  plugins: {
    CardNestBackupHost: {
      ...environment.dropboxSync,
      maxWallets: environment.maxWallets,
      parkingHistoryLimit: environment.parkingHistoryLimit,
    },
    CardNestSms: {
      rescanOnParserUpgrade: environment.rescanOnParserUpgrade,
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_card_nest',
      iconColor: '#ffffff',
    },
  },
};

export default config;

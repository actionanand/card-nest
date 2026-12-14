import type { CapacitorConfig } from '@capacitor/cli';
import { environment } from './src/environments/environment';
import { CARDNEST_APP_NAME } from './src/environments/dropbox.config';

const config: CapacitorConfig = {
  appId: 'com.actionanand.cardnest.app',
  appName: CARDNEST_APP_NAME,
  webDir: 'dist/card-nest/browser',
  server: { androidScheme: 'https' },
  android: {
    backgroundColor: '#28684e',
    // The Dropbox native host requires API 26 and is not registered yet.
    // Keep the existing API 24 APK and all current native plugins working.
    includePlugins: [
      '@capacitor-community/sqlite',
      '@capacitor/camera',
      '@capacitor/filesystem',
      '@capacitor/local-notifications',
    ],
  },
  plugins: {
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

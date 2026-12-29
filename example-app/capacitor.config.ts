import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.capgo.nativesurface',
  appName: '@capgo/capacitor-native-surface',
  webDir: 'dist',
  server: {
    hostname: 'localhost',
    iosScheme: 'capacitor',
    androidScheme: 'http',
    cleartext: true,
  },
};

export default config;

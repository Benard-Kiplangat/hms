import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.dairypro.dms',
  appName: 'DairyPro DMS',
  server: {
    url: 'https://dairypro.farm-operations.rotich-richard2.chatgpt.site',
    cleartext: true,
    allowNavigation: ['dairypro.farm-operations.rotich-richard2.chatgpt.site'],
  },
  plugins: {
    "StatusBar": {
      "style": "DARK",
      "overlaywebview": false
    },
    "CapacitorSQLite": {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      androidIsEncryption: false,
    },
  },
};

export default config;

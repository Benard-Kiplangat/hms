/** @type {import('@capacitor/cli').CapacitorConfig} */
const config = {
  appId: 'com.sunrisehote.pos',
  appName: 'Sunrise Hotel',
  webDir: 'dist',
   server: {
    url: 'http://127.0.0.1:8080',
    cleartext: true,
    allowNavigation: ['127.0.0.1'],
  },
  plugins: {
    "StatusBar": {
      "style": "RED",
      "overlaywebview": false
    },
    "CapacitorSQLite": {
      iosDatabaseLocation: 'Library/CapacitorDatabase',
      androidIsEncryption: false,
    }
  }
};

module.exports = config;

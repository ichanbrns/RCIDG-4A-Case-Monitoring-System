const path = require('path');
const os = require('os');

const isProduction = process.env.NODE_ENV === 'production';
const isElectronRuntime = Boolean(process.versions?.electron);
const appDataBase = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');

const storageRoot =
  process.env.CMS_STORAGE_ROOT ||
  (isElectronRuntime ? path.join(appDataBase, 'Case Monitoring System') : __dirname + '/..');

module.exports = {
  env: {
    nodeEnv: process.env.NODE_ENV || 'development',
    isProduction,
    port: Number(process.env.PORT || 3000),
    sessionSecret: process.env.SESSION_SECRET || 'change-me-in-env',
    logLevel: process.env.LOG_LEVEL || 'info',
    storageRoot: path.resolve(storageRoot),
    dataDir: path.resolve(storageRoot, 'data'),
    uploadDir: path.resolve(storageRoot, 'uploads'),
    dbPath: path.resolve(storageRoot, 'data', process.env.DB_FILE || 'rfu4a_referred_cases.db')
  },
  constants: {
    roles: ['Admin', 'Staff', 'User'],
    statuses: [
      'Solved - RFI',
      'Solved - Dismissed',
      'Solved - On Trial',
      'Solved - Convicted',
      'Solved - Acquitted',
      'Cleared - RFI',
      'Cleared - Dismissed',
      'Cleared - On Trial',
      'On Going Investigation'
    ],
    allowedAttachmentExtensions: new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.jpg', '.jpeg', '.png'])
  }
};
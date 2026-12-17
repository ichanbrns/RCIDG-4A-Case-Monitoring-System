const path = require('path');
const os = require('os');

const isProduction = process.env.NODE_ENV === 'production';
const appDataBase = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const dbFile = process.env.DB_FILE || 'rfu4a_referred_cases.db';
if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(dbFile) || dbFile.endsWith('.')) {
  throw new Error('DB_FILE must be a filename inside the data folder.');
}
const desktop = path.resolve(appDataBase, 'Case Monitoring System');
const storageRoot = path.resolve(process.env.CMS_STORAGE_ROOT || desktop);

module.exports = {
  env: {
    nodeEnv: process.env.NODE_ENV || 'development',
    isProduction,
    port: Number(process.env.PORT || 3000),
    sessionSecret: process.env.SESSION_SECRET || require('node:crypto').randomBytes(32).toString('hex'),
    logLevel: process.env.LOG_LEVEL || 'info',
    storageRoot,
    profileDir: path.join(storageRoot, 'Electron'),
    previousDesktop: process.env.CMS_STORAGE_ROOT ? null : path.resolve(appDataBase, 'case-monitoting-system'),
    backupDir: path.resolve(process.env.BACKUP_DIR || path.join(storageRoot, 'backups')),
    dataDir: path.resolve(storageRoot, 'data'),
    uploadDir: path.resolve(storageRoot, 'uploads'),
    dbPath: path.join(storageRoot, 'data', dbFile)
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

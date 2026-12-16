const fs = require('fs');
const path = require('path');
const { env } = require('../src/config');

const backupDir = process.env.BACKUP_DIR || path.join(env.storageRoot, 'backups');
fs.mkdirSync(backupDir, { recursive: true });

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupFile = path.join(backupDir, `rfu4a_referred_cases_${timestamp}.db`);

if (!fs.existsSync(env.dbPath)) {
  console.error(`Database file not found: ${env.dbPath}`);
  process.exit(1);
}

fs.copyFileSync(env.dbPath, backupFile);
console.log(`Backup created: ${backupFile}`);

const fs = require('fs');
const path = require('path');
const { env } = require('../src/config');

const inputPath = process.argv[2];

if (!inputPath) {
  console.error('Usage: npm run restore:db -- <absolute-or-relative-backup-file>');
  process.exit(1);
}

const source = path.resolve(inputPath);

if (!fs.existsSync(source)) {
  console.error(`Backup file does not exist: ${source}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(env.dbPath), { recursive: true });
fs.copyFileSync(source, env.dbPath);
console.log(`Database restored from ${source} -> ${env.dbPath}`);

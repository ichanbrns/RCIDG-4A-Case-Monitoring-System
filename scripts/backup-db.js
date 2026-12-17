const path = require('node:path');
if (process.argv[2] === '--legacy') process.env.CMS_STORAGE_ROOT = path.resolve(__dirname, '..');
const { acquireStorage } = require('../src/storage');
const { createBackup } = require('../src/backup');

acquireStorage();
createBackup().then(folder => console.log('Backup created: ' + folder)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

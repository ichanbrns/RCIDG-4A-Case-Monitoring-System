const { acquireStorage } = require('../src/storage');
const { prepareRestore, preserveCurrent, installStage } = require('../src/backup');

async function restore() {
  if (!process.argv[2]) throw new Error('Usage: npm run restore:db -- <backup-folder>');
  acquireStorage({ restoring: true });
  const count = await prepareRestore(process.argv[2]);
  const previous = await preserveCurrent();
  if (previous.warning) console.warn('Keeping raw originals because verification failed: ' + previous.warning);
  installStage(previous.rescuePath);
  if (previous.folder) console.log('Previous data preserved: ' + previous.folder);
  console.log('Restored database and uploads (' + count + ' cases including archived).');
}

restore().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

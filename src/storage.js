const fs = require('node:fs');
const path = require('node:path');
const { env } = require('./config');

const work = path.join(env.storageRoot, '.cms-restore');
const ownerFile = path.join(work, 'cms-target');
const targets = [env.dbPath, ...['-wal', '-shm', '-journal'].map(s => env.dbPath + s), env.uploadDir];
const slots = ['database.db', 'wal', 'shm', 'journal', 'uploads'];

// Only the fixed staging directory created by this module is ever removed.
function discardStage() {
  if (!fs.existsSync(work)) return;
  if (fs.lstatSync(work).isSymbolicLink() || fs.readFileSync(ownerFile, 'utf8') !== path.basename(env.dbPath)) {
    throw new Error('Unrecognized recovery folder or different DB_FILE. Check ' + work);
  }
  fs.rmSync(work, { recursive: true, force: true });
}

function beginStage() {
  fs.mkdirSync(work);
  fs.writeFileSync(ownerFile, path.basename(env.dbPath), { flag: 'wx' });
}

function recoverInterruptedRestore() {
  if (!fs.existsSync(work)) return;
  if (fs.lstatSync(work).isSymbolicLink() || fs.readFileSync(ownerFile, 'utf8') !== path.basename(env.dbPath)) {
    throw new Error('Check the original DB_FILE and recovery folder: ' + work);
  }
  if (fs.existsSync(path.join(work, 'pending'))) {
    // Move any newly installed files back first. This also makes rollback restartable.
    for (let i = 0; i < targets.length; i++) {
      const staged = path.join(work, slots[i]);
      const previous = path.join(work, 'old-' + slots[i]);
      if ((i === 0 || i === 4) && !fs.existsSync(staged) && fs.existsSync(targets[i])) {
        fs.renameSync(targets[i], staged);
      }
      if (fs.existsSync(previous)) fs.renameSync(previous, targets[i]);
    }
    fs.unlinkSync(path.join(work, 'pending'));
  }
  discardStage();
}

function installStage(rescuePath) {
  fs.mkdirSync(env.dataDir, { recursive: true });
  const marker = path.join(work, 'pending');
  fs.writeFileSync(marker, 'restore', { flag: 'wx' });
  try {
    targets.forEach((target, i) => {
      if (fs.existsSync(target)) fs.renameSync(target, path.join(work, 'old-' + slots[i]));
    });
    fs.renameSync(path.join(work, 'database.db'), env.dbPath);
    fs.renameSync(path.join(work, 'uploads'), env.uploadDir);
    if (rescuePath) {
      fs.renameSync(work, rescuePath);
      return;
    }
    fs.unlinkSync(marker);
  } catch (error) {
    recoverInterruptedRestore();
    throw error;
  }
  discardStage();
}

// Hold one process lock across migrations, normal use and offline maintenance.
function acquireStorage({ restoring = false } = {}) {
  fs.mkdirSync(env.storageRoot, { recursive: true });
  const lock = path.join(env.storageRoot, '.cms.lock');
  const owner = String(process.pid);
  try {
    fs.writeFileSync(lock, owner, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(fs.readFileSync(lock, 'utf8'));
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); } catch (err) {
        if (err.code === 'ESRCH') {
          fs.unlinkSync(lock);
          return acquireStorage({ restoring });
        }
      }
    }
    const busy = new Error('Case storage is in use. Close the desktop app or local server first. ' + lock);
    busy.code = 'CMS_STORAGE_BUSY';
    busy.ownerPid = pid;
    throw busy;
  }
  process.once('exit', () => {
    try { if (fs.readFileSync(lock, 'utf8') === owner) fs.unlinkSync(lock); } catch { /* stale lock checked on startup */ }
  });
  recoverInterruptedRestore();
  const legacy = path.resolve(__dirname, '..', 'data', path.basename(env.dbPath));
  if (!restoring && !process.env.CMS_STORAGE_ROOT && !fs.existsSync(env.dbPath) && fs.existsSync(legacy)) {
    throw new Error('Found older project records at ' + legacy + '. Run npm run backup:db -- --legacy, then restore that backup folder.');
  }
}

module.exports = { acquireStorage, work, beginStage, installStage, discardStage };

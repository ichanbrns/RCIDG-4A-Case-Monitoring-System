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

function lockDirectory(root) {
  const lock = path.join(root, '.cms.lock');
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
          return lockDirectory(root);
        }
      }
    }
    const busy = new Error('Case storage is in use. Close the desktop app or local server first. ' + lock);
    busy.code = 'CMS_STORAGE_BUSY';
    busy.ownerPid = pid;
    throw busy;
  }
  return (dir = root) => {
    const file = path.join(dir, '.cms.lock');
    try { if (fs.readFileSync(file, 'utf8') === owner) fs.unlinkSync(file); } catch { /* stale lock checked on startup */ }
  };
}

const incoming = path.join(env.storageRoot, '.cms-import');
const oldProfile = path.join(env.storageRoot, '.cms-profile-import');

function checkDirectory(dir) {
  const stat = fs.lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Expected a regular folder: ' + dir);
}

function preserve(dir) {
  const destination = path.join(env.storageRoot, 'previous-installation-' + require('node:crypto').randomUUID());
  fs.renameSync(dir, destination);
  console.warn('Preserved previous Case Monitoring System files at', destination);
  return destination;
}

// Called under the canonical storage lock. The staging directory records which
// installation was selected, even if the process stops between directory moves.
function finishImport() {
  if (fs.existsSync(incoming)) {
    checkDirectory(incoming);
    for (const name of ['uploads', '.cms-upload-parts', 'backups', '.cms-restore', 'data']) {
      const source = path.join(incoming, name);
      if (!fs.existsSync(source)) continue;
      checkDirectory(source);
      const destination = path.join(env.storageRoot, name);
      if (fs.existsSync(destination)) {
        checkDirectory(destination);
        preserve(destination);
      }
      fs.renameSync(source, destination);
    }
    fs.renameSync(incoming, oldProfile);
  }
  if (fs.existsSync(oldProfile)) {
    checkDirectory(oldProfile);
    if (fs.existsSync(env.profileDir)) preserve(oldProfile);
    else fs.renameSync(oldProfile, env.profileDir);
  }
}

function consolidateStorage() {
  const previous = env.previousDesktop;
  if (!previous) return;
  finishImport();
  if (!fs.existsSync(previous)) return;
  checkDirectory(previous);
  const release = lockDirectory(previous);
  let locked = previous;
  try {
    const hasCases = dir => fs.existsSync(path.join(dir, 'data', path.basename(env.dbPath))) ||
      fs.existsSync(path.join(dir, '.cms-restore'));
    if (hasCases(previous) && hasCases(env.storageRoot)) {
      // The current database already won under the earlier selection rules.
      locked = preserve(previous);
      return;
    }
    const destination = hasCases(previous) ? incoming : oldProfile;
    fs.renameSync(previous, destination);
    locked = destination;
  } finally {
    release(locked);
  }
  finishImport();
}

function prepareDesktopProfile() {
  fs.mkdirSync(env.storageRoot, { recursive: true });
  if (env.previousDesktop && [env.previousDesktop, incoming, oldProfile].some(dir => fs.existsSync(dir))) {
    const release = lockDirectory(env.storageRoot);
    try { consolidateStorage(); } finally { release(); }
  }
  fs.mkdirSync(env.profileDir, { recursive: true });
  return env.profileDir;
}

// Hold one process lock across migrations, normal use and offline maintenance.
function acquireStorage({ restoring = false } = {}) {
  fs.mkdirSync(env.storageRoot, { recursive: true });
  const release = lockDirectory(env.storageRoot);
  process.once('exit', () => release());
  consolidateStorage();
  recoverInterruptedRestore();
  const legacy = path.resolve(__dirname, '..', 'data', path.basename(env.dbPath));
  if (!restoring && !process.env.CMS_STORAGE_ROOT && !fs.existsSync(env.dbPath) && fs.existsSync(legacy)) {
    throw new Error('Found older project records at ' + legacy + '. Run npm run backup:db -- --legacy, then restore that backup folder.');
  }
}

module.exports = { acquireStorage, prepareDesktopProfile, work, beginStage, installStage, discardStage };

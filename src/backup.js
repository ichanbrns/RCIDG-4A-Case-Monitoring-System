const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const sqlite = require('sqlite3');
const { env } = require('./config');
const { work, beginStage, installStage, discardStage } = require('./storage');

async function withDatabase(file, action, mode = sqlite.OPEN_READONLY) {
  const db = await new Promise((resolve, reject) => {
    const connection = new sqlite.Database(file, mode, err => err ? reject(err) : resolve(connection));
  });
  const query = (sql, params = []) => new Promise((resolve, reject) =>
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)));
  try { return await action(query); }
  finally { await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve())); }
}

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function regular(file, directory = false) {
  const stat = await fs.lstat(file);
  if (!(directory ? stat.isDirectory() : stat.isFile())) throw new Error('Unexpected file or link: ' + file);
}

async function inspect(folder) {
  const database = path.join(folder, 'database.db');
  const uploads = path.join(folder, 'uploads');
  await regular(database);
  await regular(uploads, true);
  const files = {};
  const names = await fs.readdir(uploads);
  for (const name of names.sort()) {
    const file = path.join(uploads, name);
    await regular(file);
    files['uploads/' + name] = await checksum(file);
  }
  const count = await withDatabase(database, async query => {
    const [check] = await query('PRAGMA integrity_check');
    if (check.integrity_check !== 'ok') throw new Error('SQLite integrity check failed.');
    await query('SELECT username, password, role FROM users LIMIT 0');
    await query('SELECT action FROM activity_logs LIMIT 0');
    await query('SELECT name FROM schema_migrations LIMIT 0');
    const cases = await query('SELECT control_no, archived, attachments_json FROM referred_cases');
    for (const row of cases) {
      const attachments = JSON.parse(row.attachments_json || '[]');
      if (!Array.isArray(attachments)) throw new Error('Invalid attachment list for ' + row.control_no);
      for (const item of attachments) {
        if (!item?.path?.startsWith('/uploads/') || !files[item.path.slice(1)]) {
          throw new Error('Missing or invalid attachment for case ' + row.control_no + ': ' + item?.path);
        }
      }
    }
    return cases.length;
  });
  files['database.db'] = await checksum(database);
  return { count, files };
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function copyUploads(source, dest) {
  await regular(source, true);
  await fs.mkdir(dest);
  for (const name of await fs.readdir(source)) {
    const file = path.join(source, name);
    await regular(file);
    await fs.copyFile(file, path.join(dest, name), fs.constants.COPYFILE_EXCL);
  }
}

async function createBackup(destination = env.backupDir, kind = 'manual') {
  await regular(env.dbPath);
  const root = path.resolve(destination);
  for (const dir of [env.dataDir, env.uploadDir, work]) {
    if (inside(dir, root)) throw new Error('Choose a backup location outside data, uploads and restore staging.');
  }
  await fs.mkdir(root, { recursive: true });
  const created = new Date().toISOString();
  const name = 'CMS-' + kind + '-' + created.replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  const temp = path.join(root, '.' + name + '.partial');
  const folder = path.join(root, name);
  await fs.mkdir(temp);
  try {
    await withDatabase(env.dbPath, query => query('VACUUM INTO ?', [path.join(temp, 'database.db')]));
    // Backups contain committed cases only. A restore must never replay a local queue.
    await withDatabase(path.join(temp, 'database.db'), async query => {
      if ((await query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_uploads'")).length) {
        await query('DELETE FROM pending_uploads');
      }
    }, sqlite.OPEN_READWRITE);
    try { await copyUploads(env.uploadDir, path.join(temp, 'uploads')); }
    catch (err) {
      if (err.code !== 'ENOENT' || err.path !== env.uploadDir) throw err;
      await fs.mkdir(path.join(temp, 'uploads'));
    }
    const manifest = { format: 'CMS-1', created, ...await inspect(temp) };
    await fs.writeFile(path.join(temp, 'manifest.json'), JSON.stringify(manifest, null, 2));
    await fs.rename(temp, folder);
    return folder;
  } catch (err) {
    await fs.rm(temp, { recursive: true, force: true });
    throw err;
  }
}

async function prepareRestore(source) {
  const folder = path.resolve(source);
  const manifest = path.join(folder, 'manifest.json');
  await regular(manifest);
  const expected = JSON.parse(await fs.readFile(manifest, 'utf8'));
  if (expected.format !== 'CMS-1') throw new Error('Unsupported backup format.');
  beginStage();
  try {
    const database = path.join(folder, 'database.db');
    await regular(database);
    await fs.copyFile(database, path.join(work, 'database.db'));
    if (await checksum(path.join(work, 'database.db')) !== expected.files?.['database.db']) {
      throw new Error('Database checksum mismatch.');
    }
    await copyUploads(path.join(folder, 'uploads'), path.join(work, 'uploads'));
    const actual = await inspect(work);
    if (expected.count !== actual.count || JSON.stringify(expected.files) !== JSON.stringify(actual.files)) {
      throw new Error('Backup checksum mismatch. The database or attachments have changed.');
    }
    return actual.count;
  } catch (err) {
    discardStage();
    throw err;
  }
}

async function snapshotCurrent() {
  try { await fs.access(env.dbPath); }
  catch (err) {
    if (err.code !== 'ENOENT') throw err;
    const files = await fs.readdir(env.uploadDir).catch(e => {
      if (e.code !== 'ENOENT') throw e;
      return [];
    });
    if (files.length) throw new Error('Existing uploads without a database. Preserve them before restoring.');
    return null;
  }
  return createBackup(path.join(env.storageRoot, 'backups'), 'before-restore');
}

async function preserveCurrent() {
  try {
    return { folder: await snapshotCurrent() };
  } catch (error) {
    // Keep the original database, sidecars and upload directory even when damaged.
    const folder = path.join(env.storageRoot, 'CMS-rescue-' + randomUUID());
    return { folder, rescuePath: folder, warning: error.message };
  }
}

module.exports = { createBackup, prepareRestore, preserveCurrent, installStage, discardStage };

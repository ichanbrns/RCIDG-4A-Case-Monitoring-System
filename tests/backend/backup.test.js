const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const sqlite = require('sqlite3');

let root, env, database, uploads;
function invoke(script, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    env, encoding: 'utf8', windowsHide: true, timeout: 15000
  });
}
function run(script, ...args) {
  const result = invoke(script, ...args);
  if (result.status !== 0) throw new Error(result.stderr || String(result.error));
  return result.stdout.trim();
}
function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite.Database(database);
    db.all(sql, params, (err, rows) => db.close(() => err ? reject(err) : resolve(rows)));
  });
}
function backup() {
  return run('scripts/backup-db.js').split('Backup created: ')[1];
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-backup-'));
  env = { ...process.env, CMS_STORAGE_ROOT: root, DB_FILE: 'test.db', BACKUP_DIR: path.join(root, 'copies') };
  database = path.join(root, 'data', 'test.db');
  uploads = path.join(root, 'uploads');
  run('scripts/migrate.js');
  fs.mkdirSync(uploads);
  fs.writeFileSync(path.join(uploads, 'test.pdf'), Buffer.from([0, 24, 255]));
  fs.writeFileSync(path.join(uploads, 'extra.png'), 'unreferenced');
  await query(`INSERT INTO referred_cases
    (control_no,datetime_received,sender,subject,nature_of_complaint,priority_level,status,
     investigator_in_charge,archived,updated_at,attachments_json)
    VALUES ('A','2026-01-01','A','Subject','Test','REFERRED','On Going Investigation','B',1,'now',?)`,
    [JSON.stringify([{ name: 'test.pdf', path: '/uploads/test.pdf' }])]);
  await query(`INSERT INTO case_history(case_id,action,username,created_at,changes_json)
    SELECT id,'ARCHIVE','test','2026-12-01','{"archived":{"from":0,"to":1}}' FROM referred_cases`);
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('default storage uses the Windows desktop folder and respects overrides', () => {
  env.APPDATA = root;
  const previous = path.join(root, 'case-monitoting-system');
  fs.mkdirSync(path.join(previous, 'data'), { recursive: true });
  fs.copyFileSync(database, path.join(previous, 'data', 'test.db'));
  const current = path.join(root, 'Case Monitoring System');
  expect(run('-p', "require('./src/storage').prepareDesktopProfile()")).toBe(path.join(root, 'Electron'));
  expect(fs.existsSync(path.join(previous, 'data', 'test.db'))).toBe(true);
  expect(fs.existsSync(current)).toBe(false);
  delete env.CMS_STORAGE_ROOT;
  fs.cpSync(uploads, path.join(previous, 'uploads'), { recursive: true });
  for (const dir of ['backups', '.cms-upload-parts', 'Local Storage']) {
    fs.mkdirSync(path.join(previous, dir));
    fs.writeFileSync(path.join(previous, dir, 'example'), dir);
  }
  expect(run('-p', "require('./src/config').env.storageRoot")).toBe(current);
  expect(fs.existsSync(previous)).toBe(true);
  run('scripts/migrate.js');
  expect(fs.existsSync(previous)).toBe(false);
  expect(fs.readFileSync(path.join(current, 'data', 'test.db'))).toEqual(fs.readFileSync(database));
  expect(fs.readFileSync(path.join(current, 'uploads', 'test.pdf'))).toEqual(fs.readFileSync(path.join(uploads, 'test.pdf')));
  for (const dir of ['backups', '.cms-upload-parts']) {
    expect(fs.readFileSync(path.join(current, dir, 'example'), 'utf8')).toBe(dir);
  }
  expect(run('-p', "require('./src/storage').prepareDesktopProfile()")).toBe(path.join(current, 'Electron'));
  expect(fs.readFileSync(path.join(current, 'Electron', 'Local Storage', 'example'), 'utf8')).toBe('Local Storage');
  expect(fs.existsSync(path.join(current, 'Electron', '.cms.lock'))).toBe(false);
}, 15000);

test('round trip restores archived records, binary and extra files, with reversible safety copy', async () => {
  await query("INSERT INTO pending_uploads(id,user_id,offsets) VALUES ('example',1,'[0]')");
  const folder = backup();
  expect(await query('SELECT id FROM pending_uploads')).toEqual([{ id: 'example' }]);
  await query('DELETE FROM case_history');
  await query("UPDATE referred_cases SET subject='Changed'");
  fs.writeFileSync(path.join(uploads, 'new.jpg'), 'new');
  fs.writeFileSync(path.join(uploads, 'test.pdf'), 'changed');
  run('scripts/restore-db.js', folder);
  expect(await query('SELECT subject, archived FROM referred_cases')).toEqual([{ subject: 'Subject', archived: 1 }]);
  expect(await query('SELECT action FROM case_history')).toEqual([{ action: 'ARCHIVE' }]);
  expect(await query('SELECT id FROM pending_uploads')).toEqual([]);
  expect(fs.readFileSync(path.join(uploads, 'test.pdf'))).toEqual(Buffer.from([0, 24, 255]));
  expect(fs.readdirSync(uploads).sort()).toEqual(['extra.png', 'test.pdf']);
  const safety = path.join(root, 'backups', fs.readdirSync(path.join(root, 'backups'))[0]);
  run('scripts/restore-db.js', safety);
  expect(await query('SELECT subject FROM referred_cases')).toEqual([{ subject: 'Changed' }]);
  expect(fs.readFileSync(path.join(uploads, 'new.jpg'), 'utf8')).toBe('new');
}, 20000);

test('incomplete or altered backup leaves current data alone', async () => {
  const folder = backup();
  await query("UPDATE referred_cases SET subject='Keep'");
  const attachment = path.join(folder, 'uploads', 'test.pdf');
  fs.writeFileSync(attachment, 'modified');
  expect(invoke('scripts/restore-db.js', folder).stderr).toMatch(/checksum/);
  fs.unlinkSync(attachment);
  expect(invoke('scripts/restore-db.js', folder).stderr).toMatch(/Missing/);
  fs.appendFileSync(path.join(folder, 'database.db'), 'changed');
  expect(invoke('scripts/restore-db.js', folder).stderr).toMatch(/Database checksum/);
  expect(await query('SELECT subject FROM referred_cases')).toEqual([{ subject: 'Keep' }]);
  expect(fs.existsSync(path.join(uploads, 'test.pdf'))).toBe(true);
}, 15000);

test('damaged current data is retained separately during recovery', async () => {
  const folder = backup();
  fs.unlinkSync(path.join(uploads, 'test.pdf'));
  expect(invoke('scripts/backup-db.js').status).toBe(1);
  run('scripts/restore-db.js', folder);
  const rescue = fs.readdirSync(root).find(name => name.startsWith('CMS-rescue-'));
  expect(fs.existsSync(path.join(root, rescue, 'old-database.db'))).toBe(true);
  expect(fs.existsSync(path.join(root, rescue, 'old-uploads', 'extra.png'))).toBe(true);
  expect(fs.existsSync(path.join(uploads, 'test.pdf'))).toBe(true);
}, 15000);

test('interrupted swap rolls back before startup and concurrent access fails closed', async () => {
  const stage = path.join(root, '.cms-restore');
  fs.mkdirSync(stage);
  fs.writeFileSync(path.join(stage, 'cms-target'), 'test.db');
  fs.writeFileSync(path.join(stage, 'pending'), 'restore');
  fs.renameSync(database, path.join(stage, 'old-database.db'));
  fs.writeFileSync(database, 'partial');
  fs.renameSync(uploads, path.join(stage, 'old-uploads'));
  fs.mkdirSync(path.join(stage, 'uploads'));
  run('scripts/migrate.js');
  expect(await query('SELECT subject FROM referred_cases')).toEqual([{ subject: 'Subject' }]);
  expect(fs.existsSync(path.join(uploads, 'test.pdf'))).toBe(true);
  fs.writeFileSync(path.join(root, '.cms.lock'), String(process.pid));
  expect(invoke('scripts/restore-db.js', root).stderr).toMatch(/storage is in use/);
}, 15000);

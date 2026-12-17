const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let root, current, previous, storage;
function write(dir, file, contents) {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, contents);
}
const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-layout-'));
  current = path.join(root, 'Case Monitoring System');
  previous = path.join(root, 'case-monitoting-system');
  jest.resetModules();
  jest.doMock('../../src/config', () => ({ env: {
    storageRoot: current, previousDesktop: previous, profileDir: path.join(current, 'Electron'),
    dbPath: path.join(current, 'data', 'test.db'), uploadDir: path.join(current, 'uploads')
  } }));
  storage = require('../../src/storage');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('a fresh launch creates only the canonical root', () => {
  expect(storage.prepareDesktopProfile()).toBe(path.join(current, 'Electron'));
  expect(fs.readdirSync(root)).toEqual(['Case Monitoring System']);
});

test('desktop keeps existing records and imports the separate Chromium profile once', () => {
  write(current, 'data/test.db', 'canonical');
  write(previous, 'Preferences', 'settings');
  storage.prepareDesktopProfile();
  storage.prepareDesktopProfile();
  expect(read(current, 'data/test.db')).toBe('canonical');
  expect(read(current, 'Electron/Preferences')).toBe('settings');
  expect(fs.readdirSync(root)).toEqual(['Case Monitoring System']);
});

test('two installations remain separate and the existing database stays active', () => {
  for (const dir of [current, previous]) {
    write(dir, 'data/test.db', path.basename(dir));
    write(dir, 'uploads/conflict.pdf', path.basename(dir));
  }
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    storage.prepareDesktopProfile();
    storage.prepareDesktopProfile();
  } finally { warning.mockRestore(); }
  const archives = fs.readdirSync(current).filter(name => name.startsWith('previous-installation-'));
  expect(archives).toHaveLength(1);
  for (const file of ['data/test.db', 'uploads/conflict.pdf']) {
    expect(read(current, file)).toBe(path.basename(current));
    expect(read(path.join(current, archives[0]), file)).toBe(path.basename(previous));
  }
  expect(fs.existsSync(previous)).toBe(false);
});

test('an active older installation prevents migration until closed', () => {
  write(previous, '.cms.lock', String(process.pid));
  write(previous, 'data/test.db', 'old');
  expect(() => storage.prepareDesktopProfile()).toThrow(/in use/);
  expect(read(previous, 'data/test.db')).toBe('old');
  expect(fs.existsSync(path.join(current, '.cms.lock'))).toBe(false);
});

test('an interrupted move resumes before the database is opened', () => {
  write(current, 'uploads/file.pdf', 'moved');
  write(current, '.cms-import/data/test.db', 'database');
  write(current, '.cms-import/data/test.db-wal', 'wal');
  write(current, '.cms-import/.cms-restore/cms-target', 'test.db');
  write(current, '.cms-import/Preferences', 'settings');
  storage.prepareDesktopProfile();
  expect(read(current, 'uploads/file.pdf')).toBe('moved');
  expect(read(current, 'data/test.db')).toBe('database');
  expect(read(current, 'data/test.db-wal')).toBe('wal');
  expect(read(current, '.cms-restore/cms-target')).toBe('test.db');
  expect(read(current, 'Electron/Preferences')).toBe('settings');
});

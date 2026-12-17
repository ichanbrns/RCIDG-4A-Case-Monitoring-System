const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cms-control-migration-'));
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'test.db';
process.env.LOG_LEVEL = 'error';
const { db, all, get, run, transaction } = require('../../src/db');
const { runMigrations } = require('../../src/migrations');
const { nextControlNumber, saveCase } = require('../../src/case-records');

afterAll(async () => {
  await new Promise(resolve => db.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test('upgrade numbers legacy cases in creation order and commits the history and counter together', async () => {
  await runMigrations();
  await run("DELETE FROM schema_migrations WHERE name='007_migrate_legacy_control_numbers'");
  await run('DROP INDEX case_control_key');
  await run("DELETE FROM schema_migrations WHERE name='003_case_history_and_control_numbers'");
  const add = async (number, created, received = '2020-01-01T00:00') => {
    const { lastID } = await run(`INSERT INTO referred_cases(control_no, datetime_received, sender, subject,
      nature_of_complaint, priority_level, status, investigator_in_charge, updated_at)
      VALUES (?, ?, 'A', 'B', 'C', 'REFERRED', 'On Going Investigation', 'D', '2028-05-01T00:00:00Z')`,
      [number, received]);
    if (created) await run(`INSERT INTO activity_logs(action,affected_record_id,record_label,created_at)
      VALUES ('CASE_CREATE',?,?,?)`, [String(lastID), number, created]);
    return lastID;
  };
  const date = '2025-12-31T16:00:00Z';
  const auto = 'RFU4A-' + Date.parse(date);
  await add('', '2026-01-03T00:00:00Z');
  await add(auto, date);
  await add(' ', date);
  await add('', null, '2025-12-31T23:59');
  await add('CASE-123', date);
  await add('rfu4a-123', date);
  await add('RFU4A-1700000000000', date);
  await add('rcidg4a-2026-00004', date);
  const changed = await add('Manual', date);
  await run('UPDATE referred_cases SET control_no=? WHERE id=?', [auto + '-1', changed]);
  const prior = await add(auto + '-2', null);
  await run(`INSERT INTO case_history(case_id,action,username,created_at,changes_json)
    VALUES (?, 'CREATE', 'tester', ?, ?)`, [prior, date, JSON.stringify({ control_no: { to: auto + '-2' } })]);
  await add('RCIDG4A-2024-99999', date);
  await add('', '2024-03-01T00:00:00Z');

  await run(`CREATE TRIGGER fail_migration BEFORE INSERT ON case_history WHEN NEW.case_id=3
    BEGIN SELECT RAISE(ABORT,'history failed'); END`);
  await expect(runMigrations()).rejects.toThrow('history failed');
  expect(await get('SELECT control_no FROM referred_cases WHERE id=2')).toEqual({ control_no: auto });
  expect(await all('SELECT * FROM control_sequences')).toHaveLength(0);
  expect(await all("SELECT * FROM case_history WHERE action='CONTROL_MIGRATION'")).toHaveLength(0);
  await run('DROP TRIGGER fail_migration');
  await runMigrations();
  await runMigrations();
  const numbers = await all('SELECT control_no FROM referred_cases ORDER BY id');
  expect(numbers.map(r => r.control_no)).toEqual([
    'RCIDG4A-2026-00008', 'RCIDG4A-2026-00005', 'RCIDG4A-2026-00006', 'RCIDG4A-2025-00001',
    'CASE-123', 'rfu4a-123', 'RFU4A-1700000000000', 'rcidg4a-2026-00004', auto + '-1', 'RCIDG4A-2026-00007',
    'RCIDG4A-2024-99999', ''
  ]);
  const history = await all("SELECT * FROM case_history WHERE action='CONTROL_MIGRATION' ORDER BY case_id");
  expect(history.map(h => h.case_id)).toEqual([1, 2, 3, 4, 10]);
  expect(history.map(h => JSON.parse(h.changes_json).control_no.from)).toEqual(['', auto, ' ', '', auto + '-2']);
  for (const entry of history) {
    expect(JSON.parse(entry.changes_json).control_no.to).toBe(numbers[entry.case_id - 1].control_no);
  }
  expect(await transaction(tx => nextControlNumber(tx, new Date(date)))).toBe('RCIDG4A-2026-00009');
  await run("INSERT INTO pending_uploads(id,user_id,offsets) VALUES ('legacy',1,'[]')");
  const resumed = await saveCase({
    action: 'UPDATE', id: 2, pendingId: 'legacy', expectedVersion: '2028-05-01T00:00:00Z',
    payload: { control_no: auto, subject: 'Resumed' }, username: 'tester', files: [], audit: async () => {}
  });
  expect(resumed.control_no).toBe('RCIDG4A-2026-00005');
});

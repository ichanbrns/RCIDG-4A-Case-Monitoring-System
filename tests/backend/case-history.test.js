const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-history-'));
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'cases.db';
process.env.LOG_LEVEL = 'error';
const { app } = require('../../src/server');
const { runMigrations } = require('../../src/migrations');
const { db, run } = require('../../src/db');
const staff = request.agent(app);
const data = {
  control_no: 'Ref-01', datetime_received: '2026-12-01T14:00', sender: 'Sender', subject: 'Initial',
  nature_of_complaint: 'Example', priority_level: 'REFERRED', status: 'On Going Investigation',
  investigator_in_charge: 'Investigator'
};

beforeAll(async () => {
  await runMigrations();
  await staff.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);
});
afterAll(async () => {
  await new Promise(resolve => db.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test('edits preserve attachments and history while archive routes are unavailable', async () => {
  const create = staff.post('/api/cases');
  for (const [key, value] of Object.entries(data)) create.field(key, value);
  const { body } = await create.attach('attachments', Buffer.from('example'), 'note.pdf').expect(201);
  const url = '/api/cases/' + body.id;
  await staff.put(url).send({ ...data, subject: 'Revised' }).expect(200);
  await staff.delete(url).expect(404);
  await staff.get('/api/archived-cases').expect(404);
  await staff.post(url + '/restore').expect(404);
  expect((await staff.get(url)).body.attachments).toEqual(body.attachments);
  const duplicate = await staff.post('/api/cases').send({ ...data, control_no: ' ref-01 ' }).expect(409);
  expect(duplicate.body.error.code).toBe('DUPLICATE_CONTROL_NO');
  await request(app).get(url + '/history').expect(401);
  await staff.get(body.attachments[0].path).expect(200);
  const { body: history } = await staff.get(url + '/history').expect(200);
  expect(history.map(entry => entry.action)).toEqual(['UPDATE', 'CREATE']);
  expect(history[0].changes).toEqual({ subject: { from: 'Initial', to: 'Revised' } });
  expect(history[0].username).toBe('investigator');
  expect(history[1].changes.attachments.to).toEqual(body.attachments);
});

test('spreadsheet exports omit attachments and keep readable multiline narratives', async () => {
  const ExcelJS = require('exceljs');
  const create = staff.post('/api/cases');
  const journal = [
    { dateTime: '2026-12-03T09:30', incident: 'Follow-up for Peña.' },
    { dateTime: '2026-12-01T14:00', incident: 'Reviewed "initial", signed copy.', action: 'Filed copy.' }
  ];
  const synopsis = '2026-12-03 09:30 · Follow-up for Peña.\n\n2026-12-01 14:00 · Reviewed "initial", signed copy.\nAction taken: Filed copy.';
  for (const [key, value] of Object.entries({ ...data, control_no: 'Export-1', journal_json: JSON.stringify(journal) })) create.field(key, value);
  await create.attach('attachments', Buffer.from('sample'), 'private-file.pdf').expect(201);
  const csv = (await staff.get('/api/reports/cases.csv').expect(200)).text;
  expect(csv).not.toMatch(/Uploading of Files|private-file\.pdf/);
  expect(csv).toContain('"' + synopsis.replaceAll('"', '""') + '"');
  const response = await staff.get('/api/reports/cases.xlsx').buffer(true)
    .parse(require('superagent').parse['application/octet-stream']).expect(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(response.body);
  const sheet = book.getWorksheet('Referred Cases');
  expect(sheet.columnCount).toBe(18);
  expect(sheet.getRow(1).values.slice(1).map(v => '"' + v + '"').join(',')).toBe(csv.replace(/^\uFEFF/, '').split('\r\n')[0]);
  expect(JSON.stringify(sheet.getSheetValues())).not.toMatch(/Uploading of Files|private-file\.pdf/);
  expect(sheet.views[0]).toMatchObject({ state: 'frozen', xSplit: 1, ySplit: 1 });
  expect(sheet.getColumn('Q').width).toBeGreaterThan(60);
  const row = sheet.getRows(2, sheet.rowCount - 1).find(r => r.getCell(1).value === 'Export-1');
  expect(row.getCell('Q').value).toBe(synopsis);
  expect(row.getCell('Q').alignment).toMatchObject({ wrapText: true, vertical: 'top' });
});

test('journal preserves earlier narratives, keeps full text and records revisions', async () => {
  const payload = { ...data, control_no: 'Journal-1', synopsis: 'Earlier narrative' };
  const { body } = await staff.post('/api/cases').send(payload).expect(201);
  const url = '/api/cases/' + body.id;
  const journal = require('../../public/journal-data').entries(body);
  expect(journal[0]).toMatchObject({ dateTime: '', incident: payload.synopsis });
  journal.push({ dateTime: '2026-12-03T14:30', incident: 'Message', action: 'X'.repeat(4500), officer: 'Alex', notedBy: 'Sam' });
  await staff.put(url).send({ ...payload, journal_json: JSON.stringify(journal) }).expect(200);
  await staff.put(url).send({ ...payload, subject: 'Revised' }).expect(200);
  const saved = (await staff.get(url)).body;
  expect(JSON.parse(saved.journal_json)).toEqual(journal);
  expect(saved.synopsis).toMatch(/^2026-12-03 14:30 · Message/);
  expect(saved.synopsis).toContain(journal[1].action);
  expect(saved.synopsis).toMatch(/Earlier narrative$/);
  const history = (await staff.get(url + '/history')).body;
  expect(history[1].changes.synopsis).toEqual({ from: payload.synopsis, to: saved.synopsis });
  for (const invalid of ['bad json', [], [journal[0], { ...journal[1], dateTime: '2026-02-30T15:00' }],
    [journal[0], { ...journal[1], incident: ' ' }]]) {
    await staff.put(url).send({ ...payload, journal_json: invalid }).expect(400);
  }
  expect((await staff.get(url)).body.journal_json).toEqual(saved.journal_json);
});

test('duplicate edits fail and concurrent creates cannot reserve the same number', async () => {
  await staff.post('/api/cases').send({ ...data, control_no: 'Reserved' }).expect(201);
  const results = await Promise.all(['Test-2', 'TEST-2'].map(control_no => staff.post('/api/cases').send({ ...data, control_no })));
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const { id } = results.find(r => r.status === 201).body;
  await staff.put('/api/cases/' + id).send({ ...data, control_no: 'reserved' }).expect(409);
  await expect(run("UPDATE referred_cases SET control_no=' RESERVED ' WHERE id=?", [id])).rejects.toThrow(/UNIQUE/);
  const generated = await staff.post('/api/cases').send({ ...data, control_no: '' }).expect(201);
  expect(generated.body.control_no).toMatch(/^RCIDG4A-\d{4}-00001$/);
});

test('blank edits preserve legacy numbers', async () => {
  const legacy = 'RFU4A-1700000000000';
  const { body } = await staff.post('/api/cases').send({ ...data, control_no: legacy }).expect(201);
  const edited = await staff.put('/api/cases/' + body.id).send({ ...data, control_no: '', subject: 'Edited' }).expect(200);
  expect(edited.body.control_no).toBe(legacy);
});

test('annual numbers reset at Manila midnight and survive concurrent saves, edits and rollbacks', async () => {
  const { saveCase } = require('../../src/case-records');
  const save = (control_no = '', id, audit = async () => {}) => saveCase({
    action: id ? 'UPDATE' : 'CREATE', id, payload: { ...data, control_no }, files: [], username: 'test', audit
  });
  const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2040-12-31T15:59:59Z'));
  try {
    const existing = await save('rcidg4a-2040-00009');
    await run('UPDATE referred_cases SET archived=1 WHERE id=?', [existing.id]);
    expect((await save()).control_no).toBe('RCIDG4A-2040-00010');
    clock.mockReturnValue(Date.parse('2040-12-31T16:00:00Z'));
    const first = await save();
    expect(first.control_no).toBe('RCIDG4A-2041-00001');
    await save('Manual-2041', first.id);
    await expect(save('', undefined, async () => { throw Error('Audit failure'); })).rejects.toThrow('Audit failure');
    const concurrent = await Promise.all([save(), save()]);
    expect(concurrent.map(row => row.control_no).sort()).toEqual(['RCIDG4A-2041-00002', 'RCIDG4A-2041-00003']);
    await save('RCIDG4A-2041-99999');
    await expect(save()).rejects.toMatchObject({ caseCode: 'CONTROL_SEQUENCE_EXHAUSTED' });
  } finally {
    clock.mockRestore();
  }
});

test('history insert failures roll back edits', async () => {
  const { body: { id } } = await staff.post('/api/cases').send({ ...data, control_no: 'Rollback' }).expect(201);
  const log = jest.spyOn(require('../../src/logger'), 'error').mockImplementation(() => {});
  await run("CREATE TRIGGER fail_history BEFORE INSERT ON case_history BEGIN SELECT RAISE(ABORT,'test'); END");
  try {
    await staff.put('/api/cases/' + id).send({ ...data, control_no: 'Rollback', subject: 'Must roll back' }).expect(500);
    expect((await staff.get('/api/cases/' + id)).body.subject).toBe('Initial');
  } finally { log.mockRestore(); await run('DROP TRIGGER fail_history'); }
});

test('legacy duplicates survive migration and remain inaccessible when archived', async () => {
  await staff.post('/api/cases').send({ ...data, control_no: 'Legacy' }).expect(201);
  await staff.post('/api/cases').send({ ...data, control_no: 'Taken' }).expect(201);
  await run('DROP INDEX case_control_key');
  await run("DELETE FROM schema_migrations WHERE name='003_case_history_and_control_numbers'");
  const { lastID } = await run(`INSERT INTO referred_cases(control_no,datetime_received,sender,subject,nature_of_complaint,
    priority_level,status,investigator_in_charge,updated_at,archived) VALUES('legacy','now','X','Y','Z','REFERRED',
    'On Going Investigation','Investigator','now',1)`);
  await runMigrations();
  await expect(run("UPDATE referred_cases SET control_no='TAKEN' WHERE id=?", [lastID])).rejects.toThrow(/duplicate_control_no/);
  const url = '/api/cases/' + lastID;
  await staff.get(url).expect(404);
  await staff.get(url + '/history').expect(404);
  await staff.put(url).send(data).expect(404);
});

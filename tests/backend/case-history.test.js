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

test('archived cases keep attachments, history and number until restored', async () => {
  const create = staff.post('/api/cases');
  for (const [key, value] of Object.entries(data)) create.field(key, value);
  const { body } = await create.attach('attachments', Buffer.from('example'), 'note.pdf').expect(201);
  const url = '/api/cases/' + body.id;
  await staff.put(url).send({ ...data, subject: 'Revised' }).expect(200);
  await staff.delete(url).expect(200);
  await staff.get(url).expect(404);
  await staff.get(url + '/report.pdf').expect(404);
  await staff.put(url).send(data).expect(409);
  await staff.delete(url).expect(409);
  const archived = await staff.get('/api/archived-cases?search=revised').expect(200);
  expect(archived.body).toMatchObject([{ id: body.id, archived_at: expect.any(String) }]);
  expect((await staff.get('/api/archived-cases/' + body.id)).body.attachments).toEqual(body.attachments);
  const duplicate = await staff.post('/api/cases').send({ ...data, control_no: ' ref-01 ' }).expect(409);
  expect(duplicate.body.error.code).toBe('DUPLICATE_CONTROL_NO');
  const viewer = request.agent(app);
  await viewer.post('/api/login').send({ username: 'viewer', password: 'viewer123' }).expect(200);
  await viewer.post(url + '/restore').expect(403);
  await request(app).get(url + '/history').expect(401);
  await staff.post(url + '/restore').expect(200);
  await staff.post(url + '/restore').expect(409);
  await staff.get('/api/archived-cases/' + body.id).expect(404);
  const restored = await staff.get(url).expect(200);
  expect(restored.body.attachments).toEqual(body.attachments);
  await staff.get(body.attachments[0].path).expect(200);
  const { body: history } = await staff.get(url + '/history').expect(200);
  expect(history.map(entry => entry.action)).toEqual(['RESTORE', 'ARCHIVE', 'UPDATE', 'CREATE']);
  expect(history[2].changes).toEqual({ subject: { from: 'Initial', to: 'Revised' } });
  expect(history[2].username).toBe('investigator');
  expect(history[3].changes.attachments.to).toEqual(body.attachments);
  expect(history[0].changes.archived).toEqual({ from: 1, to: 0 });
});

test('duplicate edits fail and concurrent creates cannot reserve the same number', async () => {
  await staff.post('/api/cases').send({ ...data, control_no: 'Reserved' }).expect(201);
  const results = await Promise.all(['Test-2', 'TEST-2'].map(control_no => staff.post('/api/cases').send({ ...data, control_no })));
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const { id } = results.find(r => r.status === 201).body;
  await staff.put('/api/cases/' + id).send({ ...data, control_no: 'reserved' }).expect(409);
  await expect(run("UPDATE referred_cases SET control_no=' RESERVED ' WHERE id=?", [id])).rejects.toThrow(/UNIQUE/);
  const generated = await staff.post('/api/cases').send({ ...data, control_no: '' }).expect(201);
  expect(generated.body.control_no).toMatch(/^RFU4A-/);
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

test('legacy duplicates survive migration and can be corrected on restore', async () => {
  await staff.post('/api/cases').send({ ...data, control_no: 'Legacy' }).expect(201);
  await staff.post('/api/cases').send({ ...data, control_no: 'Taken' }).expect(201);
  await run('DROP INDEX case_control_key');
  await run("DELETE FROM schema_migrations WHERE name='003_case_history_and_control_numbers'");
  const { lastID } = await run(`INSERT INTO referred_cases(control_no,datetime_received,sender,subject,nature_of_complaint,
    priority_level,status,investigator_in_charge,updated_at,archived) VALUES('legacy','now','X','Y','Z','REFERRED',
    'On Going Investigation','Investigator','now',1)`);
  await runMigrations();
  await expect(run("UPDATE referred_cases SET control_no='TAKEN' WHERE id=?", [lastID])).rejects.toThrow(/duplicate_control_no/);
  const url = '/api/cases/' + lastID + '/restore';
  await staff.post(url).expect(409);
  const result = await staff.post(url).send({ control_no: 'Ref-03' }).expect(200);
  expect(result.body.control_no).toBe('Ref-03');
  expect((await staff.get('/api/cases/' + lastID + '/history')).body[0].changes.control_no.from).toBe('legacy');
});

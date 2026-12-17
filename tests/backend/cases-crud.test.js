const path = require('path');
const fs = require('fs');
const request = require('supertest');

describe('Case CRUD integration', () => {
  let app;
  let runMigrations;
  let run;

  beforeAll(async () => {
    const storageRoot = path.join(__dirname, '..', '.tmp-test-storage-crud');
    fs.mkdirSync(storageRoot, { recursive: true });

    process.env.CMS_STORAGE_ROOT = storageRoot;
    process.env.DB_FILE = 'integration-test-crud.db';
    process.env.SESSION_SECRET = 'integration-secret-2';
    process.env.LOG_LEVEL = 'error';

    jest.resetModules();
    ({ app } = require('../../src/server'));
    ({ runMigrations } = require('../../src/migrations'));
    ({ run } = require('../../src/db'));

    await runMigrations();
    await run('DELETE FROM referred_cases');
  });

  test('accepts multipart batches beyond the old limits and rejects unsupported attachments', async () => {
    const agent = request.agent(app);
    await agent.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);
    const batch = agent.post('/api/cases')
      .field('datetime_received', '2026-04-01T10:00').field('sender', 'Sender').field('subject', 'Subject')
      .field('nature_of_complaint', 'Nature').field('priority_level', 'REFERRED')
      .field('status', 'On Going Investigation').field('investigator_in_charge', 'Investigator')
      .attach('attachments', Buffer.alloc(16 * 1024 * 1024), 'large.pdf');
    for (let i = 0; i < 21; i++) batch.attach('attachments', Buffer.from('test'), i + '.pdf');
    const accepted = await batch.expect(201);
    expect(accepted.body.attachments).toHaveLength(22);
    await agent.delete('/api/cases/' + accepted.body.id).expect(200);

    const unsupported = await agent.post('/api/cases')
      .attach('attachments', Buffer.from('test'), 'unsupported.txt')
      .expect(415);
    expect(unsupported.body.error.code).toBe('UNSUPPORTED_ATTACHMENT');
  }, 15000);

  test('staff can create, update and soft-delete a case', async () => {
    const agent = request.agent(app);
    await agent.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);

    const createRes = await agent
      .post('/api/cases')
      .field('datetime_received', '2026-04-01T10:00')
      .field('sender', 'Sender')
      .field('subject', 'Subject')
      .field('nature_of_complaint', 'Nature')
      .field('priority_level', 'REFERRED')
      .field('status', 'On Going Investigation')
      .field('investigator_in_charge', 'Investigator');

    expect(createRes.status).toBe(201);
    const caseId = createRes.body.id;
    expect(caseId).toBeTruthy();

    const updateRes = await agent
      .put(`/api/cases/${caseId}`)
      .field('datetime_received', '2026-04-01T10:00')
      .field('sender', 'Sender Updated')
      .field('subject', 'Subject')
      .field('nature_of_complaint', 'Nature')
      .field('priority_level', 'REFERRED')
      .field('status', 'On Going Investigation')
      .field('investigator_in_charge', 'Investigator');

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.sender).toBe('Sender Updated');

    const deleteRes = await agent.delete(`/api/cases/${caseId}`);
    expect(deleteRes.status).toBe(200);

    const listRes = await agent.get('/api/cases');
    expect(listRes.status).toBe(200);
    expect(listRes.body.records.some((r) => r.id === caseId)).toBe(false);
  });
});

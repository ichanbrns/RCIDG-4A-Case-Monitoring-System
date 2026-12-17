const path = require('path');
const fs = require('fs');
const request = require('supertest');

describe('Auth and RBAC integration', () => {
  let app;
  let runMigrations;
  let run;

  beforeAll(async () => {
    const storageRoot = path.join(__dirname, '..', '.tmp-test-storage');
    fs.mkdirSync(storageRoot, { recursive: true });

    process.env.CMS_STORAGE_ROOT = storageRoot;
    process.env.DB_FILE = 'integration-test.db';
    process.env.SESSION_SECRET = 'integration-secret';
    process.env.LOG_LEVEL = 'error';

    jest.resetModules();
    ({ app } = require('../../src/server'));
    ({ runMigrations } = require('../../src/migrations'));
    ({ run } = require('../../src/db'));

    await runMigrations();
    await run('DELETE FROM referred_cases');
  });

  test('attachment downloads require authentication', async () => {
    await request(app).get('/uploads/test.pdf').expect(401);
  });

  test('admin can login and access protected admin endpoint', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/login').send({ username: 'admin', password: 'admin123' });

    expect(login.status).toBe(200);
    expect(login.body.role).toBe('Admin');
    expect(login.body.permissions).toContain('users:manage');

    const usersRes = await agent.get('/api/users');
    expect(usersRes.status).toBe(200);
    expect(Array.isArray(usersRes.body)).toBe(true);
  });

  test('staff cannot access admin-only routes', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/login').send({ username: 'investigator', password: 'invest123' });

    expect(login.status).toBe(200);
    expect(login.body.role).toBe('Staff');
    await agent.post('/api/desktop-backup').set('X-CMS-Desktop', '1').expect(403);

    const usersRes = await agent.get('/api/users');
    expect(usersRes.status).toBe(403);
  });

  test('user role can read cases but cannot create', async () => {
    const agent = request.agent(app);
    const login = await agent.post('/api/login').send({ username: 'viewer', password: 'viewer123' });

    expect(login.status).toBe(200);
    expect(login.body.role).toBe('User');

    const listRes = await agent.get('/api/cases');
    expect(listRes.status).toBe(200);

    const createRes = await agent.post('/api/cases').field('datetime_received', '2026-04-01T10:00').field('sender', 'A').field('subject', 'B').field('nature_of_complaint', 'C').field('priority_level', 'REFERRED').field('status', 'On Going Investigation').field('investigator_in_charge', 'X');
    expect(createRes.status).toBe(403);
  });
});

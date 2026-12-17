const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { batchBytes, chunkBytes } = require('../../public/upload-policy');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-batches-'));
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'upload.db';
process.env.LOG_LEVEL = 'error';
const { app } = require('../../src/server');
const { db, get } = require('../../src/db');
const { runMigrations } = require('../../src/migrations');
const agent = request.agent(app);
const payload = {
  datetime_received: '2026-12-17T12:00', sender: 'Sender', subject: 'Example', nature_of_complaint: 'Test',
  priority_level: 'REFERRED', status: 'On Going Investigation', investigator_in_charge: 'Demo'
};
const route = id => '/api/upload-batches/' + id;
const put = (client, id, index, offset, bytes) =>
  client.put(route(id) + '/' + index + '/' + offset).type('application/octet-stream').send(bytes);
const start = (id, files) => agent.put(route(id)).send({ files });

beforeAll(async () => {
  await runMigrations();
  await agent.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);
});
afterAll(async () => {
  await new Promise(resolve => db.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

test('confirmed uploads follow the same user across sign-ins and cancellation clears checkpoints', async () => {
  const id = randomUUID();
  await agent.put(route(id)).send({ fields: payload, caseId: '', files: [{ name: 'note.pdf', size: 3 }] }).expect(201);
  await put(agent, id, 0, 0, Buffer.from('abc')).expect(200);
  const next = request.agent(app);
  await next.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);
  expect((await next.get('/api/upload-batches')).body).toMatchObject([{ id, fields: payload, files: [{ offset: 3 }] }]);
  const other = request.agent(app);
  await other.post('/api/login').send({ username: 'admin', password: 'admin123' }).expect(200);
  expect((await other.get('/api/upload-batches')).body).toEqual([]);
  await other.delete(route(id)).expect(404);
  await next.delete(route(id)).expect(204);
  expect((await agent.get('/api/upload-batches')).body).toEqual([]);
  expect(await get('SELECT id FROM pending_uploads WHERE id=?', [id])).toBeUndefined();
});

test('inclusive 3 GiB for one or many files with no 20-file limit', async () => {
  expect(batchBytes).toBe(3221225472);
  const whole = [{ name: 'one.pdf', size: batchBytes }];
  const many = Array.from({ length: 32 }, (_, i) => ({ name: i + '.jpg', size: batchBytes / 32, section: i % 2 ? 'E4' : 'F5b' }));
  for (const files of [whole, many]) {
    const id = randomUUID();
    await start(id, files).expect(201);
    await agent.delete(route(id)).expect(204);
    await start(randomUUID(), [...files, { name: 'extra.pdf', size: 1, section: 'A' }]).expect(413);
  }
  await start(randomUUID(), [{ name: 'huge.pdf', size: batchBytes + 1 }]).expect(413);
  await start(randomUUID(), [{ name: 'test.txt', size: 1 }]).expect(415);
  await start(randomUUID(), [{ name: 'test.pdf', size: -1 }]).expect(400);
  await start(randomUUID(), [{ name: 'test.pdf', size: 1, section: 'F9' }]).expect(400);
});

test('partial batches cannot be saved, cannot cross sessions and can be canceled', async () => {
  const id = randomUUID();
  const list = [{ name: 'test.pdf', size: chunkBytes + 1 }];
  await request(app).put(route(id)).send({ files: list }).expect(401);
  const viewer = request.agent(app);
  await viewer.post('/api/login').send({ username: 'viewer', password: 'viewer123' }).expect(200);
  await viewer.put(route(id)).send({ files: list }).expect(403);
  await start(id, list).expect(201);
  await start(id, list).expect(200);
  const other = request.agent(app);
  await other.post('/api/login').send({ username: 'investigator', password: 'invest123' }).expect(200);
  await put(other, id, 0, 0, Buffer.alloc(1)).expect(404);
  await put(agent, id, 0, chunkBytes, Buffer.alloc(1)).expect(409);
  await put(agent, id, 0, 0, Buffer.alloc(1)).expect(400);
  await put(agent, id, 0, 0, Buffer.alloc(chunkBytes + 1)).expect(413);
  await put(agent, id, 0, 0, Buffer.alloc(chunkBytes)).expect(200);
  await agent.post('/api/cases').send({ ...payload, uploadBatch: id }).expect(409);
  expect(fs.readdirSync(path.join(root, 'uploads'))).toEqual([]);
  await agent.delete(route(id)).expect(204);
  expect(fs.existsSync(path.join(root, '.cms-upload-parts', id))).toBe(false);
  await put(agent, id, 0, chunkBytes, Buffer.alloc(1)).expect(404);
}, 15000);

test('replayed chunks and case saves produce exactly one record with all files in order', async () => {
  const id = randomUUID();
  await start(id, [{ name: 'test.pdf', size: chunkBytes + 1, section: 'F4c' }, { name: 'other.png', size: 2, section: 'E5' },
    { name: 'empty.doc', size: 0 }]).expect(201);
  const block = Buffer.alloc(chunkBytes, 7);
  await put(agent, id, 0, 0, block).expect(200);
  await put(agent, id, 0, 0, block).expect(200);
  await put(agent, id, 0, chunkBytes, Buffer.from([42])).expect(200);
  await put(agent, id, 1, 0, Buffer.from([1, 2])).expect(200);
  const create = () => agent.post('/api/cases').send({ ...payload, uploadBatch: id });
  const { body } = await create().expect(201);
  expect((await create().expect(200)).body.id).toBe(body.id);
  expect((await get('SELECT COUNT(*) AS n FROM referred_cases')).n).toBe(1);
  const saved = body.attachments.map(file => fs.readFileSync(path.join(root, 'uploads', path.basename(file.path))));
  expect(saved[0].equals(Buffer.concat([block, Buffer.from([42])]))).toBe(true);
  expect(saved[1]).toEqual(Buffer.from([1, 2]));
  expect(saved[2].length).toBe(0);
  expect(body.attachments.map(a => a.section)).toEqual(['F4c', 'E5', undefined]);
  const url = '/api/cases/' + body.id;
  const keep = body.attachments.map((a, i) => i === 2 ? { ...a, section: 'K', name: 'ignored.pdf' } : a);
  await agent.put(url).send({ ...payload, keep_attachments: JSON.stringify(keep) }).expect(200);
  const reopened = await agent.get(url).expect(200);
  expect(reopened.body.attachments[2]).toEqual({ ...body.attachments[2], section: 'K' });
  expect(reopened.body.attachments[0]).toEqual(body.attachments[0]);
  keep[1].section = 'invalid';
  await agent.put(url).send({ ...payload, keep_attachments: JSON.stringify(keep) }).expect(400);
  await agent.put('/api/cases/' + body.id).send({ ...payload, uploadBatch: id }).expect(409);
}, 15000);

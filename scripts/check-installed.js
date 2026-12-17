const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const request = require('supertest');
const packaged = path.join(path.dirname(process.execPath), 'resources', 'app.asar');
const load = name => require(path.join(packaged, name));

async function check() {
  assert(process.versions.electron && fs.existsSync(packaged));
  console.log('Installed version', load('package.json').version);
  if (process.argv.includes('--live')) {
    const { env } = load('src/config');
    const pid = Number(fs.readFileSync(path.join(env.storageRoot, '.cms.lock'), 'utf8'));
    const url = await load('src/local-server').existingLogin(pid);
    assert(url, 'No verified local server');
    console.log('Verified server', url);
    const files = fs.readdirSync(path.join(packaged, 'public')).filter(f => /\.(css|js|html)$/i.test(f));
    for (const file of files) {
      const response = await fetch(new URL(file, url));
      assert.equal(response.status, 200);
      assert(fs.readFileSync(path.join(packaged, 'public', file)).equals(Buffer.from(await response.arrayBuffer())), file);
    }
    console.log(files.length, 'installed interface files match the live website');
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-package-test-'));
  Object.assign(process.env, { CMS_STORAGE_ROOT: root, DB_FILE: 'test.db', NODE_ENV: 'test' });
  assert.equal(load('src/config').env.storageRoot, root);
  let server;
  try {
    server = await load('server').startServer(0);
    const agent = request.agent(server);
    await agent.get('/login.html').expect(200, /loginForm/);
    const html = await agent.get('/index.html').expect(200);
    assert(!html.text.includes('archiveView'));
    await agent.get('/api/cases').expect(401);
    await agent.post('/api/login').send({username:'investigator',password:'invest123'}).expect(200);
    await agent.get('/api/archived-cases').expect(404);
    const fields = {datetime_received:'2026-12-17T12:00',sender:'Demo',subject:'Initial',nature_of_complaint:'Test',
      priority_level:'REFERRED',status:'On Going Investigation',investigator_in_charge:'Test'};
    const { body } = await agent.post('/api/cases').send(fields).expect(201);
    const url = '/api/cases/' + body.id;
    const { batchBytes, chunkBytes } = load('public/upload-policy');
    assert.equal(batchBytes, 3 * 1024 ** 3);
    const id = randomUUID();
    const route = '/api/upload-batches/' + id;
    const start = size => agent.put(route).send({ files: [{name:'test.pdf', size}] });
    await start(batchBytes + 1).expect(413);
    await start(batchBytes).expect(201);
    console.log('Login, archive removal, creation and 3 GB limits passed');
    const block = Buffer.alloc(chunkBytes, 37);
    for (let offset = 0; offset < batchBytes; offset += chunkBytes) {
      await agent.put(route + '/0/' + offset).type('application/octet-stream').send(block).expect(200);
    }
    const updated = await agent.put(url).send({...fields, subject:'Edited', uploadBatch:id}).expect(200);
    const file = path.join(root, 'uploads', path.basename(updated.body.attachments[0].path));
    assert.equal(fs.statSync(file).size, batchBytes);
    for await (const data of fs.createReadStream(file)) assert(data.equals(block.subarray(0, data.length)));
    assert.equal((await agent.get(url + '/history').expect(200)).body.length, 2);
    assert.equal((await agent.get('/api/cases/summary').expect(200)).body.total, 1);
    for (const ext of ['csv','xlsx','pdf']) await agent.get('/api/reports/cases.' + ext).expect(200);
    console.log('3 GB byte verification, edit, history, summary and reports passed');
  } finally {
    if (server) {
      await new Promise(resolve => server.close(resolve));
      await new Promise(resolve => load('src/db').db.close(resolve));
    }
    fs.rmSync(root, {recursive:true,force:true,maxRetries:4});
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });

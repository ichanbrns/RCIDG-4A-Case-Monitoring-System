const { spawn } = require('node:child_process');
const { once } = require('node:events');
const path = require('node:path');
const request = require('supertest');

test('standalone server entry point serves the login page', async () => {
  const root = path.resolve(__dirname, '../..');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    windowsHide: true,
    env: {
      ...process.env,
      PORT: '0',
      LOG_LEVEL: 'info',
      CMS_STORAGE_ROOT: path.join(__dirname, '../.tmp-test-storage-startup'),
      DB_FILE: 'startup.db'
    }
  });
  const closed = once(child, 'close');
  let output = '';
  let timeout;
  try {
    const port = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Startup timed out: ' + output)), 10000);
      child.stderr.on('data', chunk => { output += chunk; });
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/listening on port (\d+)/);
        if (match) resolve(match[1]);
      });
      closed.then(() => reject(new Error('Server exited early: ' + output)), reject);
    });
    await request('http://127.0.0.1:' + port).get('/login.html').expect(200, /loginForm/);
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
  }
}, 15000);

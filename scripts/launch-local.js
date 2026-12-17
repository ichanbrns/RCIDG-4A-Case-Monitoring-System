const { execFile } = require('node:child_process');
const { env } = require('../src/config');
const { existingLogin, verifyLogin } = require('../src/local-server');

async function launch() {
  let url;
  try {
    const { startServer } = require('../src/server');
    const server = await startServer(env.port, '127.0.0.1');
    url = 'http://127.0.0.1:' + server.address().port + '/login.html';
    console.log('Keep this window open while using the system.');
  } catch (error) {
    if (error.code !== 'CMS_STORAGE_BUSY') throw error;
    url = await existingLogin(error.ownerPid);
    if (!url) throw error;
    console.log('Using the running Case Monitoring System. Keep its desktop app or server open.');
  }
  console.log('Open ' + url);
  if (process.argv.includes('--check')) {
    if (!await verifyLogin(url)) throw new Error('Could not verify the login page.');
    console.log('200');
    process.exit(0);
  }
  execFile('explorer.exe', [url]);
}

launch().catch(error => {
  console.error(error.code === 'EADDRINUSE' ? 'Port ' + env.port + ' is busy. Check for an open system window.' : error.message);
  process.exit(1);
});

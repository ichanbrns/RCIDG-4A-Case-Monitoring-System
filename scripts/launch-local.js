const { execFile } = require('node:child_process');
process.env.SESSION_SECRET ||= require('node:crypto').randomBytes(32).toString('hex');
const { app } = require('../src/server');
const { runMigrations } = require('../src/migrations');

runMigrations().then(() => {
  const server = app.listen(3000, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:3000/login.html';
    console.log('Open ' + url);
    if (process.argv.includes('--check')) {
      fetch(url).then(res => {
        console.log(res.status);
        process.exit(res.ok ? 0 : 1);
      });
      return;
    }
    execFile('explorer.exe', [url]);
  });
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? 'Port 3000 is busy. Check for an open system window.' : error);
    process.exit(1);
  });
}).catch(error => {
  console.error(error);
  process.exit(1);
});

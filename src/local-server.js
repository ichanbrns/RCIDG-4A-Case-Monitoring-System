const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const { env } = require('./config');

async function verifyLogin(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4000) });
  const html = await response.text();
  return response.ok && html.includes('<title>Case Monitoring System</title>') && html.includes('id="loginForm"');
}

async function existingLogin(pid) {
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return;
  const netstat = path.join(process.env.SystemRoot, 'System32', 'netstat.exe');
  const { stdout } = await promisify(execFile)(netstat, ['-ano', '-p', 'tcp'], { windowsHide: true });
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*TCP\s+127\.0\.0\.1:(\d+)\s+0\.0\.0\.0:0\s+\S+\s+(\d+)\s*$/);
    if (!match || Number(match[2]) !== pid) continue;
    const url = 'http://127.0.0.1:' + match[1] + '/login.html';
    if (await verifyLogin(url).catch(() => false)) {
      const owner = fs.readFileSync(path.join(env.storageRoot, '.cms.lock'), 'utf8');
      if (owner === String(pid)) return url;
    }
  }
}

module.exports = { existingLogin, verifyLogin };

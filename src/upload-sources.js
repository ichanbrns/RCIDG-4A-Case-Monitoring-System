const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

// Only the isolated preload can register native File paths. HTTP clients get opaque tickets.
const selected = new Map();

function registerSources(window, origin, ipcMain) {
  const register = (event, paths) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== origin + '/index.html') {
      event.returnValue = [];
      return;
    }
    event.returnValue = paths.map(source => {
      if (!source || !path.isAbsolute(source)) return null;
      const token = randomUUID();
      selected.set(token, source);
      return token;
    });
  };
  ipcMain.on('cms:selected-files', register);
  window.once('closed', () => {
    ipcMain.removeListener('cms:selected-files', register);
    selected.clear();
  });
}

function sourceError(name) {
  return Object.assign(new Error('Original file unavailable or changed: ' + name +
    '. Restore the original file at its previous location, then retry.'), { status: 409, caseCode: 'SOURCE_UNAVAILABLE' });
}

async function describe(item) {
  const source = selected.get(item.ticket);
  if (!source || path.basename(source) !== item.name) throw sourceError(item.name);
  const stat = await fs.stat(source).catch(() => null);
  if (!stat?.isFile() || stat.size !== item.size || Math.abs(stat.mtimeMs - item.lastModified) > 2) throw sourceError(item.name);
  return { source, modified: stat.mtimeMs };
}

async function read(file, offset, length) {
  const handle = await fs.open(file.local.source, 'r').catch(() => null);
  if (!handle) throw sourceError(file.originalname);
  try {
    const check = async () => {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== file.size || stat.mtimeMs !== file.local.modified) throw sourceError(file.originalname);
    };
    await check();
    const buffer = Buffer.alloc(length);
    let done = 0;
    while (done < length) {
      const { bytesRead } = await handle.read(buffer, done, length - done, offset + done);
      if (!bytesRead) throw sourceError(file.originalname);
      done += bytesRead;
    }
    await check();
    return buffer;
  } finally { await handle.close(); }
}

module.exports = { registerSources, describe, read };

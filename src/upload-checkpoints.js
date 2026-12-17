const fs = require('node:fs/promises');
const path = require('node:path');
const { env } = require('./config');
const { run, get, all } = require('./db');
const { chunkBytes } = require('../public/upload-policy');
const sources = require('./upload-sources');
const logger = require('./logger');

const staging = path.join(env.storageRoot, '.cms-upload-parts');
const validId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const manifest = batch => path.join(batch.dir, 'pending.json');
const offsets = batch => batch.files.map(file => file.offset);

async function create(batch, req, list) {
  const { fields, caseId } = req.body;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) ||
      (caseId !== '' && !/^[1-9]\d*$/.test(String(caseId)))) {
    throw Object.assign(new Error('Invalid upload details.'), { status: 400, caseCode: 'INVALID_BATCH' });
  }
  const current = caseId ? await get('SELECT updated_at FROM referred_cases WHERE id=? AND archived=0', [caseId]) : null;
  if (caseId && !current) throw Object.assign(new Error('Case no longer available.'), { status: 409, caseCode: 'CASE_CHANGED' });
  const desktop = list.every(item => item.ticket);
  if (desktop) {
    for (const [index, item] of list.entries()) batch.files[index].local = await sources.describe(item);
  }
  batch.job = {
    user: req.session.user.id, username: req.session.user.username, fields, caseId: String(caseId),
    version: current?.updated_at, desktop
  };
  batch.target = caseId ? 'UPDATE/' + caseId : 'CREATE/';
  const handle = await fs.open(manifest(batch), 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({
      job: batch.job, files: batch.files.map(({ filename, originalname, size, local, section }) => ({ filename, originalname, size, local, section }))
    }));
    await handle.sync();
  } finally { await handle.close(); }
  await run('INSERT INTO pending_uploads(id,user_id,offsets) VALUES (?,?,?)',
    [batch.id, batch.job.user, JSON.stringify(offsets(batch))]);
}

async function acknowledge(batch, file, next) {
  if (batch.job) {
    const progress = batch.files.map(item => item === file ? next : item.offset);
    await run('UPDATE pending_uploads SET offsets=? WHERE id=?', [JSON.stringify(progress), batch.id]);
  }
  file.offset = next;
}

async function recover(batches) {
  const rows = new Map((await all('SELECT * FROM pending_uploads')).map(row => [row.id, row]));
  for (const entry of await fs.readdir(staging, { withFileTypes: true })) {
    const id = entry.name;
    if (!entry.isDirectory() || !validId.test(id) || batches.has(id)) continue;
    const dir = path.join(staging, id);
    const row = rows.get(id);
    if (!row) {
      // A committed save removes its queue row in the same transaction as the case.
      await fs.rm(dir, { recursive: true, force: true });
      continue;
    }
    try {
      const { job, files } = JSON.parse(await fs.readFile(manifest({ dir }), 'utf8'));
      if (job.user !== row.user_id) throw new Error('Upload owner mismatch.');
      const progress = JSON.parse(row.offsets);
      for (const [index, file] of files.entries()) {
        if (!/^[a-f0-9-]{36}\.[a-z0-9]+$/.test(file.filename)) throw new Error('Invalid staged filename.');
        file.path = path.join(dir, file.filename);
        // A crash may have happened between moving the files and committing SQLite.
        const final = path.join(env.uploadDir, file.filename);
        await fs.rename(final, file.path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        const stat = await fs.stat(file.path).catch(error => { if (error.code !== 'ENOENT') throw error; });
        const size = Math.min(stat?.size || 0, progress[index], file.size);
        file.offset = size === file.size ? size : Math.floor(size / chunkBytes) * chunkBytes;
        if (stat && stat.size !== file.offset) await fs.truncate(file.path, file.offset);
      }
      batches.set(id, { id, dir, files, job, touched: 0, busy: false,
        target: job.caseId ? 'UPDATE/' + job.caseId : 'CREATE/' });
    } catch (error) {
      logger.warn('Could not recover pending upload', { id, message: error.message });
    }
  }
}

function pending(batches, req) {
  return Array.from(batches.values())
    .filter(batch => !batch.result && batch.job?.user === req.session.user.id && batch.job.username === req.session.user.username)
    .map(({ id, files, job }) => ({
      id, caseId: job.caseId, fields: job.fields, desktop: job.desktop,
      files: files.map(file => ({ name: file.originalname, size: file.size, offset: file.offset, section: file.section }))
    }));
}

async function cancel(batch) {
  if (batch.job) await run('DELETE FROM pending_uploads WHERE id=?', [batch.id]);
}

module.exports = { staging, validId, create, acknowledge, recover, pending, cancel };

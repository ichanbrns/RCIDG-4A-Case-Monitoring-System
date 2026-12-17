const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const express = require('express');
const { env, constants } = require('./config');
const { batchBytes, chunkBytes } = require('../public/upload-policy');
const { sections } = require('../public/folder-contents');
const logger = require('./logger');
const checkpoints = require('./upload-checkpoints');
const sources = require('./upload-sources');

const batches = new Map();
const { staging, validId } = checkpoints;
let recovered;
function recover() {
  recovered ||= checkpoints.recover(batches);
  return recovered;
}
const expiry = 60 * 60 * 1000;

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, caseCode: code });
}

function validateName(name) {
  if (typeof name !== 'string' || !name || name.length > 255 || /[\\/\x00-\x1f]/.test(name) ||
      !constants.allowedAttachmentExtensions.has(path.extname(name).toLowerCase())) {
    fail(415, 'UNSUPPORTED_ATTACHMENT', 'Choose a supported document or image with a valid filename.');
  }
}

function filename(name) {
  return randomUUID() + path.extname(name).toLowerCase();
}

async function removeParts(batch) {
  await fsp.rm(batch.dir, { recursive: true, force: true }).catch(error =>
    logger.warn('Could not clean up temporary upload', { message: error.message }));
}

async function discard(batch) {
  await checkpoints.cancel(batch);
  batches.delete(batch.id);
  await removeParts(batch);
}

function lookup(req, id) {
  const batch = batches.get(id);
  const owned = batch?.job ? batch.job.user === req.session.user.id && batch.job.username === req.session.user.username
    : batch?.owner === req.sessionID;
  if (!owned) fail(404, 'BATCH_EXPIRED', 'Upload expired. Please save again.');
  if (batch.busy) fail(503, 'BATCH_BUSY', 'Upload is still processing.');
  batch.touched = Date.now();
  return batch;
}

async function begin(req, res) {
  const { id } = req.params;
  const list = req.body?.files;
  if (!validId.test(id) || !Array.isArray(list) || !list.length) fail(400, 'INVALID_BATCH', 'Invalid upload batch.');
  if (batches.has(id)) {
    const prior = lookup(req, id);
    if (prior.manifest !== JSON.stringify(list)) fail(409, 'BATCH_CONFLICT', 'Upload selection changed.');
    return res.json({ id });
  }
  let total = 0;
  const dir = path.join(staging, id);
  const files = list.map(item => {
    const { name, size } = item || {};
    validateName(name);
    if (!Number.isSafeInteger(size) || size < 0) fail(400, 'INVALID_SIZE', 'Invalid file size.');
    total += size;
    if (total > batchBytes) fail(413, 'LIMIT_BATCH_SIZE', 'Choose up to 3 GB of new files per save.');
    const section = item.section;
    if (section !== undefined && !sections.has(section)) fail(400, 'INVALID_SECTION', 'Unknown case folder entry.');
    const stored = filename(name);
    return { originalname: name, filename: stored, path: path.join(dir, stored), size, offset: 0, section };
  });
  const batch = { id, dir, files, owner: req.sessionID, touched: Date.now(), busy: true, manifest: JSON.stringify(list) };
  batches.set(id, batch);
  try {
    await fsp.mkdir(dir);
    if (req.body.fields !== undefined) await checkpoints.create(batch, req, list);
    batch.busy = false;
    res.status(201).json({ id });
  } catch (err) {
    batches.delete(id);
    if (err.code !== 'EEXIST') await removeParts(batch);
    throw err;
  }
}

async function acceptChunk(req, res) {
  const batch = lookup(req, req.params.id);
  const file = batch.files[Number(req.params.index)];
  const offset = Number(req.params.offset);
  const local = req.method === 'POST';
  if (batch.result || !file || !Number.isSafeInteger(offset) || offset < 0 || offset >= file.size ||
      offset % chunkBytes || (local ? !file.local : !Buffer.isBuffer(req.body) ||
      req.body.length !== Math.min(chunkBytes, file.size - offset))) {
    fail(400, 'INVALID_CHUNK', 'Unexpected upload chunk or size.');
  }
  if (offset > file.offset) fail(409, 'MISSING_CHUNK', 'A previous chunk is missing.');
  // A lost response may repeat a completed chunk. Never append it twice.
  if (offset === file.offset) {
    batch.busy = true;
    try {
      const data = local ? await sources.read(file, offset, Math.min(chunkBytes, file.size - offset)) : req.body;
      const handle = await fsp.open(file.path, offset ? 'r+' : 'w');
      try {
        let written = 0;
        while (written < data.length) {
          const result = await handle.write(data, written, data.length - written, offset + written);
          if (!result.bytesWritten) throw new Error('Could not write attachment.');
          written += result.bytesWritten;
        }
        if (batch.job) await handle.sync();
      } finally { await handle.close(); }
      await checkpoints.acknowledge(batch, file, offset + data.length);
    } finally { batch.busy = false; }
  }
  res.json({ offset: file.offset });
}

async function claim(req, action) {
  const batch = lookup(req, req.body.uploadBatch);
  const target = action + '/' + (req.params.id || '');
  if (batch.target && batch.target !== target) fail(409, 'BATCH_CONFLICT', 'Upload belongs to a different save.');
  if (batch.result) return batch;
  if (batch.files.some(file => file.offset !== file.size)) fail(409, 'INCOMPLETE_BATCH', 'Finish uploading before saving.');
  batch.busy = true;
  batch.target = target;
  const moved = [];
  try {
    for (const file of batch.files) {
      if (!file.size) await fsp.writeFile(file.path, '');
      const destination = path.join(env.uploadDir, file.filename);
      await fsp.rename(file.path, destination);
      file.path = destination;
      moved.push(file);
    }
    return batch;
  } catch (err) {
    await Promise.allSettled(moved.map(file => fsp.unlink(file.path)));
    await discard(batch);
    throw err;
  }
}

async function complete(batch, result) {
  // Keep only a small receipt for retries if the final response was lost.
  batch.result = result;
  batch.job = null;
  batch.files = [];
  batch.manifest = null;
  batch.busy = false;
  await removeParts(batch);
}

function mount(app, auth, write, limiter, chunkLimiter) {
  fs.mkdirSync(staging, { recursive: true });
  setInterval(() => {
    for (const batch of batches.values()) {
      if (!batch.job && !batch.busy && Date.now() - batch.touched > expiry) discard(batch);
    }
  }, 60000).unref();

  const route = '/api/upload-batches/:id';
  app.use('/api/upload-batches', auth, write, async (req, res, next) => {
    await recover();
    next();
  });
  app.get('/api/upload-batches', limiter, (req, res) => res.json(checkpoints.pending(batches, req)));
  app.post(route + '/:index/:offset', chunkLimiter, acceptChunk);
  app.put(route, auth, write, limiter, begin);
  // Chunk requests have a separate budget so large transfers cannot consume the dashboard quota.
  app.put(route + '/:index/:offset', auth, write, chunkLimiter, express.raw({
    type: 'application/octet-stream', limit: chunkBytes, inflate: false
  }), acceptChunk);
  app.delete(route, auth, write, async (req, res) => {
    const batch = lookup(req, req.params.id);
    if (!batch.result) await discard(batch);
    res.sendStatus(204);
  });
}

function transferring() {
  return Array.from(batches.values()).some(batch => !batch.result && (batch.busy || Date.now() - batch.touched < 60000));
}

async function drain() {
  while (Array.from(batches.values()).some(batch => batch.busy)) {
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

module.exports = { mount, recover, claim, complete, discard, validateName, filename, transferring, drain };

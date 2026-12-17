const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const { env } = require('./config');

require('./storage').acquireStorage();
fs.mkdirSync(env.dataDir, { recursive: true });

const db = new sqlite3.Database(path.resolve(env.dbPath));

const run = (sql, params = [], connection = db) =>
  new Promise((resolve, reject) => {
    connection.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });

const get = (sql, params = [], connection = db) =>
  new Promise((resolve, reject) => {
    connection.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });

const all = (sql, params = [], connection = db) =>
  new Promise((resolve, reject) => {
    connection.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });

// A separate connection keeps unrelated requests out of the pending transaction.
async function transaction(action) {
  const connection = await new Promise((resolve, reject) => {
    const handle = new sqlite3.Database(env.dbPath, sqlite3.OPEN_READWRITE, err => err ? reject(err) : resolve(handle));
  });
  connection.configure('busyTimeout', 5000);
  const tx = {
    all: (sql, params) => all(sql, params, connection),
    run: (sql, params) => run(sql, params, connection),
    get: (sql, params) => get(sql, params, connection)
  };
  try {
    await tx.run('BEGIN IMMEDIATE');
    const result = await action(tx);
    await tx.run('COMMIT');
    return result;
  } catch (error) {
    await tx.run('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    connection.close();
  }
}

module.exports = { db, run, get, all, transaction };

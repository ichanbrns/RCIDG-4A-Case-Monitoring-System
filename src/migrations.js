const { run, get, db } = require('./db');
const logger = require('./logger');

const now = () => new Date().toISOString();

async function ensureColumn(tableName, columnName, definitionSql) {
  const tableInfo = await new Promise((resolve, reject) => {
    db.all(`PRAGMA table_info(${tableName})`, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
  if (!tableInfo.some((c) => c.name === columnName)) {
    await run(`ALTER TABLE ${tableName} ADD COLUMN ${definitionSql}`);
  }
}

const migrations = [
  {
    name: '001_core_schema',
    up: async () => {
      await run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE,
        password TEXT,
        full_name TEXT,
        role TEXT,
        created_at TEXT
      )`);

      await run(`CREATE TABLE IF NOT EXISTS referred_cases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        control_no TEXT NOT NULL,
        datetime_received TEXT NOT NULL,
        sender TEXT NOT NULL,
        subject TEXT NOT NULL,
        nature_of_complaint TEXT NOT NULL,
        priority_level TEXT NOT NULL,
        target_date_sender TEXT,
        referred_to TEXT,
        target_date TEXT,
        date_referred TEXT,
        action_taken TEXT,
        status TEXT NOT NULL,
        remarks TEXT,
        dtpo TEXT,
        victim TEXT,
        suspect TEXT,
        synopsis TEXT,
        investigator_in_charge TEXT NOT NULL,
        attachments_json TEXT,
        archived INTEGER DEFAULT 0,
        updated_at TEXT NOT NULL
      )`);

      await run(`CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        username TEXT,
        action TEXT,
        module TEXT,
        ip_address TEXT,
        record_label TEXT,
        affected_record_id TEXT,
        details TEXT,
        created_at TEXT
      )`);

      await ensureColumn('referred_cases', 'priority_level', "priority_level TEXT DEFAULT 'REFERRED'");
      await ensureColumn('activity_logs', 'user_id', 'user_id INTEGER');
      await ensureColumn('activity_logs', 'module', 'module TEXT');
      await ensureColumn('activity_logs', 'ip_address', 'ip_address TEXT');
      await ensureColumn('activity_logs', 'record_label', 'record_label TEXT');
      await ensureColumn('activity_logs', 'affected_record_id', 'affected_record_id TEXT');
      await ensureColumn('activity_logs', 'details', 'details TEXT');
    }
  },
  {
    name: '002_users_seed_and_role_normalization',
    up: async () => {
      await run(
        `INSERT OR IGNORE INTO users (username,password,full_name,role,created_at)
         VALUES ('admin','admin123','System Administrator','Admin',?),
                ('investigator','invest123','Investigation Staff','Staff',?),
                ('viewer','viewer123','Read Only User','User',?)`,
        [now(), now(), now()]
      );

      await run(`UPDATE users SET role='Staff' WHERE role='Investigator'`);
    }
  }
];

async function runMigrations() {
  await run(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    executed_at TEXT NOT NULL
  )`);

  for (const migration of migrations) {
    const existing = await get(`SELECT id FROM schema_migrations WHERE name=?`, [migration.name]);
    if (existing) continue;
    logger.info(`Running migration: ${migration.name}`);
    await migration.up();
    await run(`INSERT INTO schema_migrations (name, executed_at) VALUES (?, ?)`, [migration.name, now()]);
  }
}

module.exports = { runMigrations };
const { run, get, db, transaction } = require('./db');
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
  },
  {
    name: '003_case_history_and_control_numbers',
    up: async () => {
      await run(`CREATE TABLE IF NOT EXISTS case_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        case_id INTEGER NOT NULL REFERENCES referred_cases(id),
        action TEXT NOT NULL, username TEXT NOT NULL, created_at TEXT NOT NULL,
        changes_json TEXT NOT NULL
      )`);
      await run('CREATE INDEX IF NOT EXISTS history_by_case ON case_history(case_id, id)');
      // Never renumber existing records. On older databases with conflicts,
      // triggers enforce uniqueness for new numbers while corrections are made.
      const key = 'upper(trim(control_no))';
      const conflict = await get(`SELECT 1 FROM referred_cases GROUP BY ${key} HAVING count(*) > 1 LIMIT 1`);
      await run(`CREATE ${conflict ? '' : 'UNIQUE'} INDEX IF NOT EXISTS case_control_key ON referred_cases(${key})`);
      if (conflict) {
        for (const [name, operation, condition] of [
          ['insert', 'INSERT', '1'],
          ['update', 'UPDATE OF control_no', 'upper(trim(OLD.control_no)) <> upper(trim(NEW.control_no))']
        ]) {
          await run(`CREATE TRIGGER IF NOT EXISTS control_guard_${name} BEFORE ${operation} ON referred_cases
            WHEN ${condition} AND EXISTS (SELECT 1 FROM referred_cases WHERE ${key}=upper(trim(NEW.control_no)))
            BEGIN SELECT RAISE(ABORT, 'duplicate_control_no'); END`);
        }
      }
    }
  },
  {
    name: '004_pending_uploads',
    up: async () => {
      await run(`CREATE TABLE IF NOT EXISTS pending_uploads (
        id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, offsets TEXT NOT NULL
      )`);
    }
  },
  {
    name: '005_investigation_journal',
    up: () => ensureColumn('referred_cases', 'journal_json', 'journal_json TEXT')
  },
  {
    name: '006_annual_control_numbers',
    up: () => run(`CREATE TABLE IF NOT EXISTS control_sequences (
      year INTEGER PRIMARY KEY, last_number INTEGER NOT NULL
    )`)
  },
  {
    name: '007_migrate_legacy_control_numbers',
    atomic: true,
    up: require('./migrate-control-numbers')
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
    const apply = async tx => {
      await migration.up(tx);
      await tx.run('INSERT INTO schema_migrations (name, executed_at) VALUES (?, ?)', [migration.name, now()]);
    };
    if (migration.atomic) await transaction(apply);
    else await apply({ run });
  }
}

module.exports = { runMigrations };

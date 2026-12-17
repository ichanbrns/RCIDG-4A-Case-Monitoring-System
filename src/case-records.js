const { transaction } = require('./db');
const { sections } = require('../public/folder-contents');
const journalData = require('../public/journal-data');

function rejectCase(status, code, message) {
  throw Object.assign(new Error(message), { status, caseCode: code });
}

function recordChanges(before, after) {
  const changes = {};
  for (const [field, value] of Object.entries(after)) {
    if (field === 'id' || field === 'updated_at' || field === 'journal_json') continue;
    const previous = before?.[field] ?? null;
    if (field === 'attachments_json') {
      const from = JSON.parse(previous || '[]');
      const to = JSON.parse(value || '[]');
      if (JSON.stringify(from) !== JSON.stringify(to)) changes.attachments = { from, to };
    } else if (before ? previous !== value : value !== null && value !== '') {
      changes[field] = { from: previous, to: value };
    }
  }
  return changes;
}

const controlYear = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', year: 'numeric' });

async function availableNumber(tx, requested, current, savedAt) {
  if (current && (!requested || requested === current.control_no?.trim())) return current.control_no;
  if (requested) {
    const match = await tx.get(
      'SELECT 1 FROM referred_cases WHERE upper(trim(control_no))=upper(trim(?)) AND id<>? LIMIT 1',
      [requested, current?.id || 0]
    );
    if (match) rejectCase(409, 'DUPLICATE_CONTROL_NO', 'Control number already in use. Choose another number.');
    return requested;
  }

  return nextControlNumber(tx, savedAt);
}

async function nextControlNumber(tx, savedAt) {
  // BEGIN IMMEDIATE serializes allocation with the case insert. Keep the counter
  // even if a generated number is later edited, and honor imported numbers too.
  const year = controlYear.format(savedAt);
  const prefix = 'RCIDG4A-' + year + '-';
  const counter = await tx.get('SELECT last_number FROM control_sequences WHERE year=?', [year]);
  const highest = await tx.get(
    `SELECT upper(trim(control_no)) AS number FROM referred_cases
     WHERE upper(trim(control_no)) GLOB ? ORDER BY upper(trim(control_no)) DESC LIMIT 1`,
    [prefix + '[0-9]'.repeat(5)]
  );
  const next = Math.max(counter?.last_number ?? 0, highest ? Number(highest.number.slice(-5)) : 0) + 1;
  if (next > 99999) rejectCase(409, 'CONTROL_SEQUENCE_EXHAUSTED',
    'No automatic numbers remain for ' + year + '. Enter a unique control number manually.');
  await tx.run(`INSERT INTO control_sequences(year, last_number) VALUES (?, ?)
    ON CONFLICT(year) DO UPDATE SET last_number=excluded.last_number`, [year, next]);
  return prefix + String(next).padStart(5, '0');
}

function journalFields(current, raw) {
  if (raw === undefined) {
    // Older clients may still send only the free-text synopsis.
    return current?.journal_json ? { synopsis: current.synopsis } : {};
  }
  let rows;
  try { rows = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { rows = null; }
  const previous = journalData.entries(current || {});
  if (!Array.isArray(rows) || rows.length < previous.length) {
    rejectCase(400, 'INVALID_JOURNAL', 'Journal entries are missing. Reopen the case and try again.');
  }
  const journal = rows.map((row, index) => {
    const { dateTime, incident, action = '', officer = '', notedBy = '' } = row || {};
    if (![dateTime, incident, action, officer, notedBy].every(value => typeof value === 'string') ||
        !incident.trim() || incident.length > 16000 || action.length > 16000 || officer.length > 250 || notedBy.length > 250) {
      rejectCase(400, 'INVALID_JOURNAL', 'Check the text in journal entry ' + (index + 1) + '.');
    }
    if (dateTime || previous[index]?.dateTime !== '') {
      const parsed = new Date(dateTime + ':00Z');
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(dateTime) || !Number.isFinite(parsed.getTime()) ||
          parsed.toISOString().slice(0, 16) !== dateTime) {
        rejectCase(400, 'INVALID_JOURNAL', 'Enter a valid date and time for journal entry ' + (index + 1) + '.');
      }
    }
    return { dateTime, incident, action, officer, notedBy };
  });
  return {
    journal_json: journal.length ? JSON.stringify(journal) : null,
    synopsis: journalData.newest(journal).map(journalData.describe).join('\n\n')
  };
}

function attachments(current, keep, files) {
  const existing = JSON.parse(current?.attachments_json || '[]');
  const retained = keep === undefined ? existing : keep;
  if (!Array.isArray(retained)) rejectCase(400, 'CASE_VALIDATION', 'Invalid attachment list.');
  const paths = new Map(retained.map(file => [file?.path, file?.section]));
  const selected = existing.filter(file => paths.has(file.path)).map(file => {
    const section = paths.get(file.path);
    if (section === undefined) return file;
    if (!sections.has(section)) rejectCase(400, 'INVALID_SECTION', 'Unknown case folder entry.');
    return { ...file, section };
  });
  if (selected.length !== retained.length) rejectCase(400, 'CASE_VALIDATION', 'Please reload the record to refresh its attachments.');
  return JSON.stringify([...selected, ...files.map(file => ({
    name: file.originalname, path: '/uploads/' + file.filename, section: file.section
  }))]);
}

// payload contains only fixed, server-defined keys from normalizeCasePayload.
async function saveCase({ action, id, payload, journal, keep, files, username, audit, pendingId, expectedVersion }) {
  return transaction(async tx => {
    const current = action === 'CREATE' ? null : await tx.get('SELECT * FROM referred_cases WHERE id=? AND archived=0', [id]);
    if (action !== 'CREATE' && !current) rejectCase(404, 'CASE_NOT_FOUND', 'Case not found.');
    if (expectedVersion && current?.updated_at !== expectedVersion) {
      rejectCase(409, 'CASE_CHANGED', 'The case changed during the upload. Review the current record before saving.');
    }
    if (pendingId) {
      const removed = await tx.run('DELETE FROM pending_uploads WHERE id=?', [pendingId]);
      if (!removed.changes) rejectCase(409, 'UPLOAD_CLOSED', 'This upload has already finished or been canceled.');
    }
    // A pending edit started before the upgrade may still carry the old number.
    let requested = payload.control_no;
    if (pendingId && current && requested && requested !== current.control_no) {
      const migration = await tx.get(
        "SELECT changes_json FROM case_history WHERE case_id=? AND action='CONTROL_MIGRATION'", [id]);
      const change = migration && JSON.parse(migration.changes_json).control_no;
      if (change?.from === requested && change.to === current.control_no) requested = current.control_no;
    }
    const savedAt = new Date(Date.now());
    const changes = {
      ...payload,
      ...journalFields(current, journal),
      attachments_json: attachments(current, keep, files),
      control_no: await availableNumber(tx, requested, current, savedAt)
    };
    const timestamp = savedAt.toISOString();
    if (current && (!changes.journal_json || changes.journal_json === current.journal_json) &&
        !Object.keys(recordChanges(current, changes)).length) return current;
    changes.updated_at = timestamp;
    const keys = Object.keys(changes);
    if (!current) {
      const result = await tx.run('INSERT INTO referred_cases (' + keys.join(',') + ') VALUES (' +
        keys.map(() => '?').join(',') + ')', Object.values(changes));
      id = result.lastID;
    } else {
      await tx.run('UPDATE referred_cases SET ' + keys.map(key => key + '=?').join(',') + ' WHERE id=?',
        [...Object.values(changes), current.id]);
    }
    const row = await tx.get('SELECT * FROM referred_cases WHERE id=?', [id]);
    const diff = recordChanges(current, row);
    if (Object.keys(diff).length) {
      await tx.run('INSERT INTO case_history(case_id, action, username, created_at, changes_json) VALUES (?,?,?,?,?)',
        [row.id, action, username, timestamp, JSON.stringify(diff)]);
    }
    await audit(tx.run, row);
    return row;
  });
}

module.exports = { saveCase, nextControlNumber };

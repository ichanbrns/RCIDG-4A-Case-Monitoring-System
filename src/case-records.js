const { transaction } = require('./db');

function rejectCase(status, code, message) {
  throw Object.assign(new Error(message), { status, caseCode: code });
}

function recordChanges(before, after) {
  const changes = {};
  for (const [field, value] of Object.entries(after)) {
    if (field === 'id' || field === 'updated_at') continue;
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

async function availableNumber(tx, requested, current, restoring) {
  const number = requested || current?.control_no;
  if (number && !restoring && number === current?.control_no) return number;
  const base = number || 'RFU4A-' + Date.now();
  for (let suffix = 0; ; suffix++) {
    const candidate = suffix ? base + '-' + suffix : base;
    const match = await tx.get(
      'SELECT archived FROM referred_cases WHERE upper(trim(control_no))=upper(trim(?)) AND id<>? LIMIT 1',
      [candidate, current?.id || 0]
    );
    if (!match) return candidate;
    if (number) rejectCase(409, 'DUPLICATE_CONTROL_NO',
      'Control number already belongs to ' + (match.archived ? 'an archived' : 'an active') + ' case. Choose another number.');
  }
}

function attachments(current, keep, files) {
  const existing = JSON.parse(current?.attachments_json || '[]');
  const retained = keep === undefined ? existing : keep;
  if (!Array.isArray(retained)) rejectCase(400, 'CASE_VALIDATION', 'Invalid attachment list.');
  const paths = new Set(retained.map(file => file?.path));
  const selected = existing.filter(file => paths.has(file.path));
  if (selected.length !== retained.length) rejectCase(400, 'CASE_VALIDATION', 'Please reload the record to refresh its attachments.');
  return JSON.stringify([...selected, ...files.map(file => ({ name: file.originalname, path: '/uploads/' + file.filename }))]);
}

// payload contains only fixed, server-defined keys from normalizeCasePayload.
async function saveCase({ action, id, payload, keep, files, username, audit, pendingId, expectedVersion }) {
  return transaction(async tx => {
    const current = action === 'CREATE' ? null : await tx.get('SELECT * FROM referred_cases WHERE id=?', [id]);
    if (action !== 'CREATE' && !current) rejectCase(404, 'CASE_NOT_FOUND', 'Case not found.');
    if (expectedVersion && current?.updated_at !== expectedVersion) {
      rejectCase(409, 'CASE_CHANGED', 'The case changed during the upload. Review the current record before saving.');
    }
    if (pendingId) {
      const removed = await tx.run('DELETE FROM pending_uploads WHERE id=?', [pendingId]);
      if (!removed.changes) rejectCase(409, 'UPLOAD_CLOSED', 'This upload has already finished or been canceled.');
    }
    const restoring = action === 'RESTORE';
    if (current && Boolean(current.archived) !== restoring) {
      rejectCase(409, 'CASE_STATE', restoring ? 'This case is already active.' : 'Restore the archived case before editing it.');
    }
    const changes = {};
    if (action === 'ARCHIVE') {
      changes.archived = 1;
    } else {
      if (restoring) changes.archived = 0;
      else {
        Object.assign(changes, payload);
        changes.attachments_json = attachments(current, keep, files);
      }
      changes.control_no = await availableNumber(tx, payload.control_no, current, restoring);
    }
    const timestamp = new Date().toISOString();
    if (current && !Object.keys(recordChanges(current, changes)).length) return current;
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

module.exports = { saveCase };

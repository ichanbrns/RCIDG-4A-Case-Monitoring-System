const { nextControlNumber } = require('./case-records');
const logger = require('./logger');

// Local form dates have no zone. Audit and history timestamps normally include Z.
function time(value) {
  if (!value) return null;
  let text = value.trim().replace(' ', 'T');
  if (/^\d{4}-\d\d-\d\d$/.test(text)) text += 'T00:00';
  if (!/(Z|[+-]\d\d:\d\d)$/i.test(text)) text += '+08:00';
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

module.exports = async function migrateControlNumbers(tx) {
  const rows = await tx.all(`
    WITH first_log AS (
      SELECT affected_record_id, min(id) AS log_id FROM activity_logs
      WHERE action='CASE_CREATE' GROUP BY affected_record_id
    )
    SELECT r.id, r.control_no, r.datetime_received, r.updated_at,
           a.created_at AS logged, a.record_label, h.created_at AS created,
           json_extract(h.changes_json, '$.control_no.to') AS initial_number
    FROM referred_cases r
    LEFT JOIN first_log f ON f.affected_record_id=cast(r.id AS TEXT)
    LEFT JOIN activity_logs a ON a.id=f.log_id
    LEFT JOIN case_history h ON h.id=(
      SELECT id FROM case_history WHERE case_id=r.id AND action='CREATE' ORDER BY id LIMIT 1
    )`);
  const pending = [];
  const migratedAt = new Date();
  for (const row of rows) {
    const original = row.control_no;
    const created = time(row.created) ?? time(row.logged);
    let added = created;
    if (original?.trim()) {
      const legacy = /^RFU4A-(\d{13})(?:-[1-9]\d*)?$/.exec(original);
      if (!legacy) continue;

      // Old releases did not flag manual input. Require both a matching number
      // and a timestamp close to the original save, not just an RFU4A prefix.
      const generated = Number(legacy[1]);
      const reference = created ?? time(row.updated_at);
      if ((row.initial_number && row.initial_number !== original) ||
          (row.record_label && row.record_label !== original) ||
          reference === null || Math.abs(reference - generated) > 60000) {
        logger.warn('Unverified legacy control number left unchanged', { caseId: row.id });
        continue;
      }
      added ??= generated;
    } else {
      added ??= time(row.datetime_received) ?? time(row.updated_at) ?? migratedAt.getTime();
    }
    pending.push({ id: row.id, original, added });
  }

  pending.sort((a, b) => a.added - b.added || a.id - b.id);
  for (const { id, original, added } of pending) {
    let number;
    try {
      number = await nextControlNumber(tx, new Date(added));
    } catch (error) {
      if (error.caseCode !== 'CONTROL_SEQUENCE_EXHAUSTED') throw error;
      logger.warn('Annual sequence full. Review control number manually.', { caseId: id });
      continue;
    }
    await tx.run('UPDATE referred_cases SET control_no=? WHERE id=?', [number, id]);
    await tx.run(`INSERT INTO case_history(case_id, action, username, created_at, changes_json)
      VALUES (?, 'CONTROL_MIGRATION', 'system', ?, ?)`,
      [id, migratedAt.toISOString(), JSON.stringify({ control_no: { from: original, to: number } })]);
  }
};

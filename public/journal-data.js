// Local date and time are recorded as entered, without timezone conversion.
const journalData = (() => {
  function entries(record) {
    if (record.journal_json) return JSON.parse(record.journal_json);
    return record.synopsis ? [{ dateTime: '', incident: record.synopsis, action: '', officer: '', notedBy: '' }] : [];
  }

  function newest(rows) {
    return [...rows].reverse().sort((a, b) => b.dateTime.localeCompare(a.dateTime));
  }

  function describe(row) {
    return [
      (row.dateTime ? row.dateTime.replace('T', ' ') + ' · ' : '') + row.incident,
      row.action && 'Action taken: ' + row.action,
      row.officer && 'Action officer: ' + row.officer,
      row.notedBy && 'Noted by: ' + row.notedBy
    ].filter(Boolean).join('\n');
  }

  return { entries, newest, describe };
})();
if (typeof module !== 'undefined') module.exports = journalData;

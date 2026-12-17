const ExcelJS = require('exceljs');

// Only these fields are exported, in the same order for CSV and Excel.
const columns = [
  ['control_no', 'Control No.', 26],
  ['datetime_received', 'Datetime Received', 24],
  ['sender', 'Sender', 30],
  ['subject', 'Subject', 45],
  ['nature_of_complaint', 'Nature of Complaint', 38],
  ['priority_level', 'Case Type', 20],
  ['target_date_sender', 'Target Date of Sender', 26],
  ['referred_to', 'Referred To', 30],
  ['target_date', 'Target Date', 22],
  ['date_referred', 'Date Referred', 22],
  ['action_taken', 'Action Taken', 48],
  ['status', 'Status', 30],
  ['remarks', 'Remarks', 40],
  ['dtpo', 'DTPO', 30],
  ['victim', 'Victim', 28],
  ['suspect', 'Suspect', 28],
  ['synopsis', 'Synopsis / Updates / Narrative', 76],
  ['investigator_in_charge', 'Investigator on Case / In-Charge', 38]
].map(([key, header, width]) => ({ key, header, width }));

function csvLine(values) {
  return values.map(value => '"' + String(value ?? '').replaceAll('"', '""') + '"').join(',');
}

function casesCsv(rows) {
  const header = csvLine(columns.map(column => column.header));
  const data = rows.map(row => csvLine(columns.map(column => row[column.key])));
  return '\uFEFF' + [header, ...data].join('\r\n');
}

async function casesWorkbook(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Referred Cases', {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 1, topLeftCell: 'B2' }]
  });
  sheet.columns = columns;
  sheet.autoFilter = { from: 'A1', to: { row: rows.length + 1, column: columns.length } };
  const header = sheet.getRow(1);
  header.height = 34;
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF23456B' } };
  header.alignment = { vertical: 'middle', wrapText: true };

  for (const record of rows) {
    const row = sheet.addRow(columns.map(column => record[column.key] ?? ''));
    // Leave height automatic so Excel can fit wrapped text and journal lines.
    row.alignment = { vertical: 'top', wrapText: true };
    if (row.number % 2 === 0) {
      row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF0F5FA' } };
    }
  }
  return workbook.xlsx.writeBuffer();
}

module.exports = { casesCsv, casesWorkbook };

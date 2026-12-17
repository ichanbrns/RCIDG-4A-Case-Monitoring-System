// Exercise Add and Edit with synthetic attachments in an isolated Electron profile.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cms-folder-test-'));
app.setPath('userData', root);
process.env.CMS_STORAGE_ROOT = root;
process.env.DB_FILE = 'folder.db';
process.env.NODE_ENV = 'test';

async function applyEntry(edit = false) {
  const $ = s => document.querySelector(s);
  const before = $('#journal_json').value;
  const draft = JSON.stringify([...new FormData($('#journalEntryForm'))]);
  for (const cancel of [true, false]) {
    $('#applyJournalEntry').click();
    const dialog = $('#confirmRecord');
    if (!dialog.open || $('#confirmRecordBtn').textContent !== (edit ? 'Apply changes' : 'Add entry')) throw Error('Missing journal confirmation');
    const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    $(cancel ? '#confirmRecord [value="cancel"]' : '#confirmRecordBtn').click();
    await closed;
    if (cancel && (!$('#journalEditor').open || $('#journal_json').value !== before ||
        JSON.stringify([...new FormData($('#journalEntryForm'))]) !== draft)) throw Error('Cancel changed entry or lost draft');
  }
  if ($('#journalEditor').open || $('#journal_json').value === before) throw Error('Confirmation failed');
}

async function checkFolder() {
  const $ = s => document.querySelector(s);
  const wait = async selector => {
    for (let i = 0; i < 150; i++) {
      if ($(selector)) return;
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    throw Error(selector + ' not found in ' + $('#caseModalTitle').textContent + ' ' + $('#toast').textContent + ' ' + $('#formMessage').textContent);
  };
  const choose = (id, names) => {
    const input = $('#' + id);
    const selection = new DataTransfer();
    for (const name of names) selection.items.add(new File([name], name));
    input.files = selection.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  await wait('#globalLoader.hidden');
  await wait('#attachments');
  $('#newRecordBtn').click();
  await wait('#casePanelOverlay.open');
  if (document.querySelectorAll('#caseFolder input[type=file]').length !== 37) throw Error('Missing entries');
  const fields = { datetime_received: '2026-01-01T10:00', sender: 'Demo', subject: 'Test',
    nature_of_complaint: 'Sample', priority_level: 'REFERRED', status: 'On Going Investigation', investigator_in_charge: 'Demo' };
  for (const [key, value] of Object.entries(fields)) $('#' + key).value = value;
  if (!$('#synopsis').readOnly) throw Error('Expected read-only preview');
  $('#viewJournal').click();
  const entry = $('#journalEntryForm').elements;
  const picker = entry.dateTime._flatpickr;
  for (const option of ['enableTime', 'time_24hr', 'dateFormat', 'allowInput']) {
    if (picker.config[option] !== $('#datetime_received')._flatpickr.config[option]) throw Error('Picker mismatch: ' + option);
  }
  for (const [date, incident, action] of [
    ['2026-01-01T10:00', 'Received referral for review.', 'Logged referral and assigned investigator.'],
    ['2026-01-02T09:30', 'Requested an update on the referral.', 'Reviewed case documents.']
  ]) {
    $('#addJournalEntry').click();
    if (!picker.selectedDates.length) throw Error('Missing default journal time');
    entry.dateTime.click();
    await wait('#journalEditor .flatpickr-calendar.open');
    await new Promise(resolve => setTimeout(resolve, 350));
    const day = $('#journalEditor .flatpickr-day.selected');
    const rect = day.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (hit !== day) throw Error('Calendar obscured by ' + hit?.outerHTML.slice(0, 80) + ' at ' + JSON.stringify(rect));
    const minute = $('#journalEditor .flatpickr-minute');
    const timeRect = minute.getBoundingClientRect();
    if (document.elementFromPoint(timeRect.x + 10, timeRect.y + 10) !== minute) throw Error('Time controls obscured');
    $('#journalEntryForm .clear-date-btn').click();
    if (entry.dateTime.value || picker.selectedDates.length || entry.dateTime.checkValidity()) throw Error('Clear date failed');
    picker.setDate(date, true);
    picker.close();
    entry.incident.value = incident;
    entry.action.value = action;
    entry.officer.value = 'A. Reyes';
    entry.notedBy.value = 'J. Cruz';
    await applyEntry();
  }
  $('#closeJournal').click();
  if (!$('#synopsis').value.startsWith('2026-01-02 09:30')) throw Error('Preview order');
  choose('attachments', ['spot.pdf', 'second.docx']);
  choose('attachments-E4', ['photo.jpg']);
  if ($('#caseFolder select') || !$('.attachment-item button')) throw Error('Unexpected pending file controls');
  $('#saveCaseBtn').click();
  await wait('#confirmRecord[open]');
  $('#confirmRecordBtn').click();
  await wait('#casesBody td');
  await wait('#casePanelOverlay.hidden:not(.open)');
  $('#clearViewBtn').click();
  for (const selector of ['#casesBody', '#clearCasesBody']) {
    const table = $(selector).closest('table');
    const headers = table.tHead.rows[0].cells;
    const cells = $(selector).rows[0].cells;
    const entries = $(selector).querySelectorAll('.table-journal-entry');
    if (entries.length !== 1 || entries[0].querySelector('.table-journal-date').textContent !== '2026-01-02 09:30' ||
        entries[0].querySelectorAll('div').length !== 4 || table.textContent.includes('Logged referral') ||
        getComputedStyle(entries[0].querySelector('div')).whiteSpace !== 'pre-wrap') throw Error('Journal layout in ' + selector);
    if (headers.length !== cells.length || headers[headers.length - 1].textContent !== 'Investigator on Case / In-Charge' ||
        /Uploading of Files|spot\.pdf|photo\.jpg/.test(table.textContent)) throw Error('Unexpected attachment column in ' + selector);
  }
  $('#closeClearViewBtn').click();
  $('#casesBody td').click();
  await wait('#casePanelOverlay.open');
  if (document.querySelectorAll('[data-section="1"] a').length !== 2) throw Error('Reports missing');
  $('#viewJournal').click();
  $('#journalRows button').click();
  if (entry.dateTime.value !== '2026-01-02T09:30' || picker.selectedDates[0].getMinutes() !== 30) throw Error('Edit date mismatch');
  entry.incident.value = 'Discard this change';
  $('#cancelJournalEntry').click();
  $('#journalRows button').click();
  if (!entry.incident.value.startsWith('Requested')) throw Error('Cancel failed');
  entry.action.value = 'Reviewed documents and sent the update.';
  await applyEntry(true);
  $('#closeJournal').click();
  const search = $('#caseFolder input[type=search]');
  search.value = 'Tab F4c';
  search.dispatchEvent(new Event('input'));
  if (document.querySelectorAll('.folder-row:not([hidden])').length !== 1 || $('[data-section="F4c"]').hidden) throw Error('Tab lookup failed');
  search.value = 'photo';
  search.dispatchEvent(new Event('input'));
  if (!$('[data-section="E4"] a').getClientRects().length || !$('[data-section="1"]').hidden) throw Error('Search failed');
  if ($('#caseFolder select') || !$('[data-section="E4"] .attachment-item button')) throw Error('Unexpected saved file controls');
  choose('attachments-F5b', ['certificate.pdf']);
  $('#updateCaseBtn').click();
  await wait('#confirmRecord[open]');
  $('#confirmRecordBtn').click();
  await wait('#casePanelOverlay.hidden:not(.open)');
  $('#casesBody td').click();
  await wait('#casePanelOverlay.open');
  await wait('[data-section="F5b"] a');
  await wait('[data-section="E4"] a');
  if (!$('#synopsis').value.includes('sent the update.') || !$('#synopsis').value.includes('Logged referral')) throw Error('Journal not saved');
  $('#caseFolder').scrollIntoView({block: 'start'});
  await new Promise(resolve => setTimeout(resolve, 400));
}

async function checkUnfiled() {
  const $ = selector => document.querySelector(selector);
  const data = new FormData();
  data.append('synopsis', 'Original undated entry');
  const fields = { control_no: 'RFU4A-1700000000000', datetime_received: '2026-01-01T10:00', sender: 'Demo',
    subject: 'Legacy', nature_of_complaint: 'Sample', priority_level: 'REFERRED',
    status: 'On Going Investigation', investigator_in_charge: 'Demo' };
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  data.append('attachments', new File(['legacy'], 'legacy.pdf'));
  const record = await api('/api/cases', { method: 'POST', body: data });
  await openRecord(record.id, 'view');
  if ($('#caseFolder select')) throw Error('Read-only move control');
  await openRecord(record.id, 'edit');
  $('#viewJournal').click();
  $('#journalRows button').click();
  const date = $('#journalDateTime');
  if (date.value || date.required || date._flatpickr.selectedDates.length) throw Error('Legacy entry gained a date');
  $('#cancelJournalEntry').click();
  $('#closeJournal').click();
  const move = $('[data-section=""] .folder-move');
  if (!move || move.options.length !== 38) throw Error('Missing unfiled destinations');
  move.value = 'F4c';
  move.dispatchEvent(new Event('change', { bubbles: true }));
  if ($('#caseFolder select') || !$('[data-section="F4c"] a').getClientRects().length) throw Error('Move failed');
  $('#updateCaseBtn').click();
  $('#confirmRecordBtn').click();
  for (let i = 0; i < 100 && $('#casePanelOverlay.open'); i++) await new Promise(resolve => setTimeout(resolve, 60));
  await openRecord(record.id, 'edit');
  if ($('#caseFolder select') || $('[data-section="F4c"] a')?.getAttribute('href') !== record.attachments[0].path ||
      $('#control_no').value !== fields.control_no) throw Error('Filing changed attachment path or legacy number');
}

async function checkJournalDraft() {
  const $ = s => document.querySelector(s);
  const id = $('#caseId').value;
  for (const day of ['03', '04']) {
    $('#addJournalEntry').click();
    const fields = $('#journalEntryForm').elements;
    fields.dateTime.value = '2026-01-' + day + 'T12:00';
    fields.incident.value = 'Draft ' + day;
    await applyEntry();
  }
  $('#closeJournal').click();
  storeDraft();
  await recoverDraft();
  const preview = $('#synopsis').value;
  if (!preview.includes('Draft 04') || preview.includes('Logged referral')) throw Error('Latest three preview failed');
  $('#viewJournal').click();
  if ($('#journalRows').rows.length !== 4) throw Error('Missing draft entries');
  $('#closeJournal').click();
  await openRecord(id, 'view');
  $('#viewJournal').click();
  if (!$('#addJournalEntry').hidden || $('#journalRows button') || $('#journalRows').rows.length !== 2) throw Error('Read-only journal failed');
}

function checkTableScroll() {
  const table = document.querySelector('.dashboard-table');
  const wrap = table.parentElement;
  const controls = document.querySelector('.case-controls');
  const toggle = document.querySelector('#toggleFilters');
  const filters = document.querySelector('#caseFilters');
  const available = wrap.clientHeight;
  if (filters.offsetHeight || document.querySelector('#roleHint').offsetHeight) throw Error('Dashboard should start compact');
  toggle.click();
  if (!filters.offsetHeight || (innerWidth >= 1024 && wrap.clientHeight >= available)) throw Error('Filter panel did not expand');
  const sender = document.querySelector('#senderFilter');
  sender.value = 'Demo';
  toggle.click();
  if (sender.value !== 'Demo' || filters.offsetHeight || wrap.clientHeight !== available) throw Error('Filter collapse failed');
  sender.value = '';
  const row = table.tBodies[0].rows[0];
  const top = table.querySelector('th').getBoundingClientRect().top;
  for (let i = 0; i < 30; i++) row.parentElement.append(row.cloneNode(true));
  wrap.scrollTop = wrap.scrollHeight;
  const sizes = [innerWidth, innerHeight, wrap.clientHeight, controls.scrollHeight - controls.clientHeight];
  if (document.scrollingElement.scrollHeight > innerHeight || wrap.getBoundingClientRect().bottom > innerHeight ||
      (innerWidth >= 1024 && controls.scrollHeight > controls.clientHeight) ||
      wrap.scrollTop === 0 || Math.abs(table.querySelector('th').getBoundingClientRect().top - top) > 1 ||
      table.tBodies[0].lastElementChild.getBoundingClientRect().bottom > innerHeight) {
    throw Error('Table scroll failed at ' + sizes);
  }
  wrap.scrollTop = 0;
  row.parentElement.replaceChildren(row);
  document.querySelector('#clearViewBtn').click();
  const expanded = document.querySelector('.clear-view-table-wrap');
  const first = expanded.querySelector('tbody tr');
  for (let i = 0; i < 30; i++) first.parentElement.append(first.cloneNode(true));
  expanded.scrollTop = expanded.scrollHeight;
  if (!expanded.scrollTop || expanded.getBoundingClientRect().bottom > innerHeight) throw Error('Expanded table scroll failed');
  first.parentElement.replaceChildren(first);
  document.querySelector('#closeClearViewBtn').click();
  return sizes;
}

app.whenReady().then(async () => {
  const server = await require('../src/server').startServer(0);
  const win = new BrowserWindow({ width: 1280, height: 900, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
  const base = 'http://127.0.0.1:' + server.address().port;
  await win.loadURL(base + '/login.html');
  await win.webContents.executeJavaScript("fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'investigator',password:'invest123'})}).then(r=>r.ok)");
  await win.loadURL(base + '/index.html');
  await win.webContents.executeJavaScript(applyEntry.toString() + '\n(' + checkFolder.toString() + ')()');
  if (process.argv.includes('--preview')) fs.writeFileSync('dist/folder-preview.png', (await win.webContents.capturePage()).toPNG());
  await win.webContents.executeJavaScript("document.querySelector('#viewJournal').click()");
  await new Promise(resolve => setTimeout(resolve, 350));
  if (process.argv.includes('--preview')) fs.writeFileSync('dist/journal-preview.png', (await win.webContents.capturePage()).toPNG());
  if (process.argv.includes('--preview')) {
    await win.webContents.executeJavaScript("document.querySelector('#journalRows button').click(); document.querySelector('#journalDateTime').click()");
    await new Promise(resolve => setTimeout(resolve, 350));
    fs.writeFileSync('dist/journal-picker.png', (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`
      document.querySelector('#journalDateTime')._flatpickr.close();
      document.querySelector('#journalEntryForm').elements.action.value = 'Forwarded the update for review.';
      document.querySelector('#applyJournalEntry').click();
    `);
    await new Promise(resolve => setTimeout(resolve, 350));
    fs.writeFileSync('dist/journal-confirm.png', (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`
      document.querySelector('#confirmRecord [value="cancel"]').click();
      document.querySelector('#cancelJournalEntry').click();
    `);
  }
  await win.webContents.executeJavaScript('(' + checkJournalDraft.toString() + ')()');
  await win.webContents.executeJavaScript("document.querySelector('#closeJournal').click(); closeCasePanel()");
  for (const [width, height] of [[1280, 900], [1366, 768], [1024, 700], [1920, 1080], [390, 844]]) {
    win.setSize(width, height);
    await new Promise(resolve => setTimeout(resolve, 300));
    console.log('Table scroll', await win.webContents.executeJavaScript('(' + checkTableScroll.toString() + ')()'));
    if (width === 1280 && process.argv.includes('--preview')) {
      await new Promise(resolve => setTimeout(resolve, 300));
      fs.writeFileSync('dist/dashboard-preview.png', (await win.webContents.capturePage()).toPNG());
    }
  }
  await win.webContents.executeJavaScript('(' + checkUnfiled.toString() + ')()');
  console.log('Unfiled assignment, unchanged attachment path and legacy control number passed.');
  console.log('Journal preview, add, cancel, edit, reopen, draft recovery and read-only view passed.');
  console.log('All 37 fields, multi-file add, search, attachment controls, edit and reopen passed.');
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });

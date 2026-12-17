function showSaveError(error) {
  if (error.code !== 'DUPLICATE_CONTROL_NO') return showFormMessage(error.message || 'Unable to save record.');
  clearCaseFieldError();
  const input = qs('control_no');
  const warning = document.createElement('span');
  warning.id = 'caseFieldError';
  warning.textContent = error.message;
  input.closest('label').appendChild(warning);
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', warning.id);
  input.focus();
  input.select();
}

function historyValue(key, value) {
  if (value === null || value === '') return '—';
  if (key === 'archived') return value ? 'Archived' : 'Active';
  if (key === 'attachments') return value.map(file => file.name).join('\n') || '—';
  return String(value);
}

function historyField(key) {
  const labels = {
    control_no: 'Control No.', priority_level: 'Case type', dtpo: 'DTPO', archived: 'Record state',
    target_date_sender: 'Target date of sender', investigator_in_charge: 'Investigator'
  };
  return labels[key] || key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ');
}

async function showCaseHistory() {
  const id = qs('caseId').value;
  const entries = await api('/api/cases/' + id + '/history');
  if (qs('caseId').value !== id) return;
  const labels = { CREATE: 'Created', UPDATE: 'Updated', ARCHIVE: 'Archived', RESTORE: 'Restored' };
  qs('historyTitle').textContent = 'Case history · ' + (qs('historyBtn').dataset.number || 'Record #' + id);
  qs('historyEntries').innerHTML = entries.map(entry => {
    const rows = Object.entries(entry.changes).map(([key, change]) =>
      '<tr><th scope="row">' + escapeHtml(historyField(key)) + '</th><td>' +
      escapeHtml(historyValue(key, change.from)) + '</td><td>' + escapeHtml(historyValue(key, change.to)) + '</td></tr>'
    ).join('');
    return '<article><h4>' + labels[entry.action] + ' · ' + escapeHtml(entry.username) + '</h4><time>' +
      new Date(entry.created_at).toLocaleString() + '</time><table><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></article>';
  }).join('');
  if (!entries.some(entry => entry.action === 'CREATE')) {
    qs('historyEntries').insertAdjacentHTML('beforeend', '<p>This record predates field history. Only changes saved since the update are available.</p>');
  }
  qs('historyDialog').showModal();
}

let archiveRows = [];
let archiveRequest = 0;
async function loadArchive() {
  const request = ++archiveRequest;
  const rows = await api('/api/archived-cases?search=' + encodeURIComponent(qs('archiveSearch').value.trim()));
  if (request !== archiveRequest) return;
  archiveRows = rows;
  qs('archiveCount').textContent = rows.length ? rows.length + ' archived case' + (rows.length === 1 ? '' : 's') : 'No archived cases found.';
  qs('archiveBody').innerHTML = rows.map(row =>
    '<tr><td>' + escapeHtml(row.control_no) + '</td><td>' + escapeHtml(row.subject) + '</td><td>' +
    escapeHtml(row.investigator_in_charge) + '</td><td>' +
    (row.archived_at ? new Date(row.archived_at).toLocaleString() : 'Date unavailable') +
    '</td><td><button class="btn" data-view-case="' + row.id + '">View</button>' +
    (hasPermission('cases:write') ? ' <button class="btn primary" data-restore="' + row.id + '">Restore</button>' : '') +
    '</td></tr>'
  ).join('');
}

function requestRestore(id) {
  const row = archiveRows.find(item => String(item.id) === id);
  if (!row || !hasPermission('cases:write')) return;
  qs('restoreDetail').textContent = row.subject + ' will return to the active case list with its saved attachments.';
  qs('restoreNumber').value = row.control_no;
  qs('restoreError').textContent = '';
  qs('restoreDialog').dataset.id = id;
  qs('restoreDialog').showModal();
}

function bindCaseHistory() {
  const notify = error => showToast(error.message, 'error');
  qs('historyBtn').addEventListener('click', () => showCaseHistory().catch(notify));
  document.querySelector('[data-view="archiveView"]').addEventListener('click', () => {
    document.querySelectorAll('.view').forEach(view => view.classList.toggle('active', view.id === 'archiveView'));
    setActiveMenu('archiveView');
    loadArchive().catch(notify);
  });
  qs('archiveFilter').addEventListener('submit', event => {
    event.preventDefault();
    loadArchive().catch(notify);
  });
  qs('archiveFilter').addEventListener('reset', () => queueMicrotask(() => loadArchive().catch(notify)));
  qs('archiveBody').addEventListener('click', event => {
    const { viewCase, restore } = event.target.dataset;
    if (viewCase) openRecord(viewCase, 'archived').catch(notify);
    if (restore) requestRestore(restore);
  });
  qs('restoreBtn').addEventListener('click', () => requestRestore(qs('caseId').value));
  qs('cancelRestore').addEventListener('click', () => qs('restoreDialog').close());
  qs('restoreForm').addEventListener('submit', async event => {
    event.preventDefault();
    const dialog = qs('restoreDialog');
    const number = qs('restoreNumber').value.trim();
    if (!number) {
      qs('restoreError').textContent = 'Enter a control number.';
      return;
    }
    qs('confirmRestore').disabled = true;
    try {
      const row = await api('/api/cases/' + dialog.dataset.id + '/restore', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ control_no: number })
      });
      dialog.close();
      if (!qs('casePanelOverlay').classList.contains('hidden')) closeCasePanel();
      showToast('Restored ' + row.control_no + ' to active cases.');
      Promise.all([loadArchive(), refreshCurrentView()]).catch(notify);
    } catch (error) {
      qs('restoreError').textContent = error.message;
    } finally {
      qs('confirmRestore').disabled = false;
    }
  });
}

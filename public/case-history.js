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
  if (key === 'attachments') return value.map(folderContents.describe).join('\n') || '—';
  return String(value);
}

function historyField(key) {
  const labels = {
    synopsis: 'Investigation journal',
    control_no: 'Control No.', priority_level: 'Case type', dtpo: 'DTPO', archived: 'Record state',
    target_date_sender: 'Target date of sender', investigator_in_charge: 'Investigator'
  };
  return labels[key] || key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ');
}

async function showCaseHistory() {
  const id = qs('caseId').value;
  const entries = await api('/api/cases/' + id + '/history');
  if (qs('caseId').value !== id) return;
  const labels = { CREATE: 'Created', UPDATE: 'Updated', ARCHIVE: 'Archived', RESTORE: 'Restored',
    CONTROL_MIGRATION: 'Control number migration' };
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

function bindCaseHistory() {
  const notify = error => showToast(error.message, 'error');
  qs('historyBtn').addEventListener('click', () => showCaseHistory().catch(notify));
}

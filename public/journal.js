function setJournal(record) {
  qs('journal_json').value = JSON.stringify(journalData.entries(record));
  refreshJournalPreview();
}

function refreshJournalPreview() {
  const rows = JSON.parse(qs('journal_json').value);
  const preview = qs('synopsis');
  preview.value = journalData.newest(rows).slice(0, 3).map(journalData.describe).join('\n\n');
  preview.scrollTop = 0;
  qs('journalPreviewNote').textContent = rows.length > 3
    ? 'Showing the latest 3 of ' + rows.length + ' entries.'
    : rows.length + (rows.length === 1 ? ' journal entry' : ' journal entries');
}

function initJournal() {
  const dialog = qs('journalDialog');
  const editor = qs('journalEditor');
  const form = qs('journalEntryForm');
  const fields = form.elements;
  const picker = dateInstances.journalDateTime;
  editor.addEventListener('close', () => {
    if (!editor.open) picker?.close();
  });
  editor.addEventListener('scroll', () => picker?.close());
  let rows;
  let editing;

  function editEntry(row) {
    if (formReadonly) return;
    editing = row;
    form.reset();
    fields.incident.setCustomValidity('');
    qs('journalEditorTitle').textContent = row ? 'Edit Entry' : 'Add Entry';
    qs('applyJournalEntry').textContent = row ? 'Apply Changes' : 'Add Entry';
    fields.dateTime.required = row?.dateTime !== '';
    if (picker?.mobileInput) picker.mobileInput.required = fields.dateTime.required;
    if (row) {
      for (const [key, value] of Object.entries(row)) fields.namedItem(key).value = value;
    } else {
      const now = new Date();
      now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
      fields.dateTime.value = now.toISOString().slice(0, 16);
    }
    picker?.setDate(fields.dateTime.value, false);
    editor.showModal();
    fields.incident.focus();
  }

  function renderJournal() {
    qs('journalCase').textContent = (qs('control_no').value || 'New case') + ' · ' +
      rows.length + (rows.length === 1 ? ' entry' : ' entries');
    qs('addJournalEntry').hidden = formReadonly;
    qs('journalNote').textContent = formReadonly ? 'Read only' : 'Save the case to keep your journal changes.';
    const body = qs('journalRows');
    body.replaceChildren();
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 5;
      cell.textContent = 'No journal entries yet.';
    }
    for (const row of journalData.newest(rows)) {
      const tr = body.insertRow();
      const date = tr.insertCell();
      date.textContent = row.dateTime.replace('T', '\n') || 'Undated';
      if (!formReadonly) {
        const edit = document.createElement('button');
        edit.className = 'btn';
        edit.type = 'button';
        edit.textContent = 'Edit';
        edit.setAttribute('aria-label', 'Edit entry ' + (row.dateTime || 'without a date'));
        edit.onclick = () => editEntry(row);
        date.append(edit);
      }
      for (const value of [row.incident, row.action, row.officer, row.notedBy]) {
        tr.insertCell().textContent = value || '—';
      }
    }
  }

  qs('viewJournal').onclick = () => {
    rows = JSON.parse(qs('journal_json').value);
    renderJournal();
    dialog.showModal();
    dialog.querySelector('.journal-scroll').scrollTop = 0;
  };
  qs('addJournalEntry').onclick = () => editEntry();
  qs('cancelJournalEntry').onclick = () => editor.close();
  fields.incident.oninput = () => fields.incident.setCustomValidity('');
  form.onsubmit = async event => {
    event.preventDefault();
    if (formReadonly) return;
    const entry = Object.fromEntries(new FormData(form));
    if (!entry.incident.trim()) {
      fields.incident.setCustomValidity('Describe the incident, instruction or message.');
      fields.incident.reportValidity();
      return;
    }
    const confirmed = await confirmChange(
      editing ? 'Apply changes to this entry?' : 'Add this journal entry?',
      'Save or update the case to keep your journal changes.',
      editing ? 'Apply changes' : 'Add entry'
    );
    if (!confirmed) return;
    if (editing) Object.assign(editing, entry);
    else rows.push(entry);
    qs('journal_json').value = JSON.stringify(rows);
    refreshJournalPreview();
    editor.close();
    renderJournal();
    if (!editing) dialog.querySelector('.journal-scroll').scrollTop = 0;
  };
}

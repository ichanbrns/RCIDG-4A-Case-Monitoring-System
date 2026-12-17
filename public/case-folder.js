const pendingSections = new WeakMap();
const folderGroups = [...folderContents.groups, ['Unfiled', [['', 'Previously uploaded files']]]];

function initCaseFolder() {
  const list = qs('newAttachmentsList');
  list.innerHTML = folderGroups.map(([title, entries]) => {
    const first = entries[0][0], last = entries.at(-1)[0];
    const range = first ? first + '–' + last : '—';
    return '<details><summary><span class="folder-range">' + range + '</span>' + title +
      '<span class="folder-count"></span></summary>' + entries.map(([code, label]) =>
        '<div class="folder-row" data-section="' + code + '">' +
        '<div class="folder-line"><b>' + (code || '—') + '</b><span>' + label + '</span>' +
        (code ? '<button class="folder-add" type="button" aria-label="Add files to ' + code + ' ' + label + '">+ Add files</button>' +
          '<input hidden type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png" id="' +
          (code === '1' ? 'attachments' : 'attachments-' + code) + '" aria-label="' + label + '">' : '') +
        '</div><div class="folder-files"></div></div>'
      ).join('') + '</details>';
  }).join('');

  list.addEventListener('click', event => {
    if (formReadonly) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (button.matches('.folder-add')) return button.nextElementSibling.click();
    const files = button.dataset.kind === 'new' ? pendingAttachments : existingAttachments;
    files.splice(Number(button.dataset.index), 1);
    renderCaseFolder();
  });

  list.addEventListener('change', event => {
    if (formReadonly) return;
    const control = event.target;
    if (control.matches('.folder-move')) {
      const file = existingAttachments[control.dataset.index];
      const section = control.value;
      if (!file || folderContents.sections.has(file.section) || !folderContents.sections.has(section)) return;
      file.section = section;
      folderSearch().value = '';
      renderCaseFolder();
      const row = list.querySelector('[data-section="' + section + '"]');
      row.closest('details').open = true;
      const link = Array.from(row.querySelectorAll('a')).find(a => a.getAttribute('href') === file.path);
      link?.focus();
      showToast('Moved to ' + section + '. Update the record to save.');
      return;
    }
    if (!control.files?.length) return;
    const code = control.closest('.folder-row').dataset.section;
    const files = Array.from(control.files);
    const error = addSelectedFiles(files);
    if (error) {
      control.value = '';
      qs('uploadError').textContent = error + ' This selection was not added.';
      showToast(error, 'error');
      return;
    }
    const tickets = window.uploadSources?.capture(control.id) || [];
    files.forEach((file, index) => {
      sourceTickets.set(file, tickets[index]);
      pendingSections.set(file, code);
    });
    control.value = '';
    if (pendingAttachments.length >= filesToReselect) {
      filesToReselect = 0;
      qs('draftFileNotice').hidden = true;
    }
    renderCaseFolder();
  });
  folderSearch().addEventListener('input', filterFolder);
  folderSearch().addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
  });
  qs('folderFilled').addEventListener('click', () => {
    const button = qs('folderFilled');
    button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
    filterFolder();
  });
}

function folderSearch() {
  return qs('caseFolder').querySelector('input[type="search"]');
}

function resetFolderFilter() {
  folderSearch().value = '';
  qs('folderFilled').setAttribute('aria-pressed', 'false');
  qs('newAttachmentsList').querySelectorAll('details').forEach((group, i) => { group.open = i === 0; });
}

function filterFolder() {
  const query = folderSearch().value.toLowerCase().trim().replace(/^tab\s+/, '');
  const codeQuery = /^[a-k](?:\d[a-d]?)?$|^[1-4]$/.test(query);
  const filled = qs('folderFilled').getAttribute('aria-pressed') === 'true';
  let matches = 0;
  for (const group of qs('newAttachmentsList').querySelectorAll('details')) {
    let visible = 0;
    let count = 0;
    for (const row of group.querySelectorAll('.folder-row')) {
      const code = row.dataset.section;
      const size = row.querySelector('.folder-files').childElementCount;
      count += size;
      const text = [code, folderContents.sections.get(code) || 'Unfiled', ...Array.from(row.querySelectorAll('.folder-name'), el => el.textContent)].join(' ').toLowerCase();
      const matchesQuery = codeQuery ? code.toLowerCase().startsWith(query) : text.includes(query);
      row.hidden = (!size && (filled || formReadonly || !code)) || !matchesQuery;
      if (!row.hidden) visible++;
    }
    matches += visible;
    group.hidden = !visible;
    if (query || filled || formReadonly) group.open = true;
    group.querySelector('.folder-count').textContent = count + (count === 1 ? ' file' : ' files');
  }
  qs('folderEmpty').textContent = formReadonly && !existingAttachments.length ? 'No attachments' : 'No matching entries.';
  qs('folderEmpty').hidden = !!matches;
}

function renderCaseFolder() {
  const total = pendingAttachments.reduce((bytes, file) => bytes + file.size, 0);
  qs('uploadSummary').hidden = formReadonly;
  qs('uploadUsage').textContent = pendingAttachments.length + ' new · ' + uploadSize(total) + ' used · ' +
    uploadSize(uploadPolicy.batchBytes - total) + ' available';
  qs('folderMeter').value = total / uploadPolicy.batchBytes;
  qs('uploadError').textContent = '';
  const rows = new Map();
  for (const row of qs('newAttachmentsList').querySelectorAll('.folder-row')) {
    const files = row.querySelector('.folder-files');
    files.replaceChildren();
    rows.set(row.dataset.section, files);
    const add = row.querySelector('button');
    if (add) add.hidden = formReadonly;
  }
  function insert(file, index, kind) {
    const saved = kind === 'saved';
    const section = saved ? file.section : pendingSections.get(file);
    const item = document.createElement('div');
    item.className = 'attachment-item';
    const name = document.createElement(saved ? 'a' : 'span');
    name.className = 'folder-name';
    name.textContent = file.name;
    if (saved) {
      name.href = file.path;
      name.target = '_blank';
      name.rel = 'noopener';
    } else {
      name.append(' · ' + uploadSize(file.size));
    }
    item.append(name);
    if (!formReadonly) {
      if (saved && !folderContents.sections.has(section)) {
        const move = document.createElement('select');
        move.className = 'folder-move';
        move.dataset.index = index;
        move.setAttribute('aria-label', 'Move ' + file.name + ' to a case folder entry');
        move.add(new Option('Move to…', ''));
        move.options[0].disabled = true;
        for (const [code, label] of folderContents.sections) {
          move.add(new Option(code + ' · ' + label, code));
        }
        item.append(move);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn';
      remove.textContent = 'Remove';
      remove.dataset.index = index;
      remove.dataset.kind = kind;
      item.append(remove);
    }
    (rows.get(section) || rows.get('')).append(item);
  }
  existingAttachments.forEach((file, index) => insert(file, index, 'saved'));
  pendingAttachments.forEach((file, index) => insert(file, index, 'new'));
  filterFolder();
}

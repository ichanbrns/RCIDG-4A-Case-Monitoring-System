const STATUS_OPTIONS = [
  'Solved - RFI',
  'Solved - Dismissed',
  'Solved - On Trial',
  'Solved - Convicted',
  'Solved - Acquitted',
  'Cleared - RFI',
  'Cleared - Dismissed',
  'Cleared - On Trial',
  'On Going Investigation'
];

const PRIORITY_OPTIONS = [
  'SITG (EGO, USIG, JPL)',
  'IBIS',
  'REFERRED',
  'EXIT GREYLIST',
  'ICI',
  'OTHERS (ADMIN, OMEGA, BOLILYO, MEGASHOPPER, LIGAS, LIRA, KALIKASAN, OLEA)'
];

const ALLOWED_ATTACHMENT_EXTENSIONS = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.jpg', '.jpeg', '.png']);

let existingAttachments = [];
let pendingAttachments = [];
let formReadonly = false;
let isSubmitting = false;

let allRecords = [];
let filteredRecords = [];
let currentPageRecords = [];
let currentPage = 1;
let pageSize = 25;
let toastTimer = null;
let currentUser = null;
let currentPermissions = new Set();

const qs = (id) => document.getElementById(id);

// store flatpickr instances so we can clear them programmatically
let dateInstances = {};

function installClearButtons(ids) {
  ids.forEach((id) => {
    const el = qs(id);
    if (!el) return;
    if (el.nextElementSibling && el.nextElementSibling.classList && el.nextElementSibling.classList.contains('clear-date-btn')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn clear-date-btn';
    btn.textContent = 'Clear';
    const field = el.closest('.filter-field');
    if (field) btn.setAttribute('aria-label', 'Clear ' + field.querySelector('label').textContent);
    else btn.style.marginLeft = '6px';
    btn.dataset.target = id;
    btn.addEventListener('click', () => {
      try {
        const inst = dateInstances[id];
        if (inst && typeof inst.clear === 'function') inst.clear();
      } catch (e) {}
      const input = qs(id);
      if (input) input.value = '';
    });
    el.parentNode && el.parentNode.insertBefore(btn, el.nextSibling);
  });
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  if (res.status === 401) {
    location.href = '/login.html';
    throw new Error('Unauthorized');
  }
  if (res.status === 403) {
    const forbiddenData = await res.json().catch(() => ({}));
    throw new Error(forbiddenData.message || 'You are not allowed to perform this action.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw Object.assign(new Error(data.message || 'Request failed'), { code: data.error?.code });
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : res;
}

function setLoading(isLoading) {
  const loader = qs('globalLoader');
  if (!loader) return;
  loader.classList.toggle('hidden', !isLoading);
}

function hasPermission(permission) {
  return currentPermissions.has(permission);
}

function applyFrontendPermissions() {
  const canWrite = hasPermission('cases:write');
  document.querySelectorAll('[data-permission]').forEach((el) => {
    const permission = el.dataset.permission;
    const allowed = hasPermission(permission);
    el.classList.toggle('hidden', !allowed);
    if (!allowed && el.classList.contains('menu-item') && el.classList.contains('active')) {
      showCaseMonitoringView();
    }
  });

  const roleHint = qs('roleHint');
  if (roleHint && currentUser) {
    roleHint.textContent = canWrite
      ? 'You have edit access. Click any row to edit and update records.'
      : 'You are in read-only mode. Contact an Admin for edit access.';
  }

  const navHint = qs('navigationHint');
  if (navHint) {
    navHint.textContent = canWrite
      ? 'Tip: Click a row to edit. Use Update after confirming required fields.'
      : 'Tip: Click a row to view details. Your current role cannot edit records.';
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function showToast(message, type = 'success') {
  const toast = qs('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.className = 'toast';
  }, 2400);
}

function showFormMessage(message) {
  const box = qs('formMessage');
  if (!box) return;
  box.textContent = message;
  box.classList.add('show');
  box.scrollIntoView({ block: 'center' });
}

function hideFormMessage() {
  const box = qs('formMessage');
  if (!box) return;
  box.textContent = '';
  box.classList.remove('show');
}

function setActiveMenu(view) {
  document.querySelectorAll('.menu-item[data-view]').forEach((el) => {
    el.classList.toggle('active', el.dataset.view === view);
  });
}

function showCaseMonitoringView() {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  qs('caseMonitoring').classList.add('active');
  setActiveMenu('caseMonitoring');
}

function showActivityLogView() {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  qs('activityLog').classList.add('active');
  setActiveMenu('activityLog');
}

function showUserManagementView() {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  qs('userManagement').classList.add('active');
  setActiveMenu('userManagement');
}

let initialCaseState;
const draftKey = 'cms.caseDraft.v1';
let draftBaseline = null;
let recoveringDraft = false;
let filesToReselect = 0;

function draftFields() {
  return Array.from(qs('caseForm').querySelectorAll('input[id]:not([type="file"]):not([type="hidden"]), select[id], textarea[id]'));
}

function clearDraft() {
  try { sessionStorage.removeItem(draftKey); } catch { /* Storage may be disabled. */ }
  qs('recoverDraftBtn').classList.add('hidden');
}

function readDraft() {
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey));
    if (draft && draft.user === currentUser.id && hasPermission('cases:write') &&
        (draft.id === '' || /^\d+$/.test(draft.id))) return draft;
  } catch { /* Ignore unavailable or invalid storage. */ }
  clearDraft();
  return null;
}

function beginDraft() {
  draftBaseline = formReadonly ? null : {
    fields: Object.fromEntries(draftFields().map(field => [field.id, field.value])),
    paths: existingAttachments.map(file => file.path)
  };
}

// Capture the last keystroke on refresh without writing case data on every input.
function storeDraft() {
  if (!draftBaseline || !hasPermission('cases:write')) return;
  const changes = Object.fromEntries(draftFields()
    .filter(field => field.value !== draftBaseline.fields[field.id])
    .map(field => [field.id, field.value]));
  const removed = draftBaseline.paths.filter(path => !existingAttachments.some(file => file.path === path));
  const files = pendingAttachments.length || filesToReselect;
  if (!Object.keys(changes).length && !removed.length && !files) {
    if (recoveringDraft) clearDraft();
    return;
  }
  try {
    sessionStorage.setItem(draftKey, JSON.stringify({
      user: currentUser.id, id: qs('caseId').value, changes, removed, files
    }));
  } catch { /* Keep the form usable when browser storage is disabled. */ }
}

async function offerDraft(id) {
  const draft = readDraft();
  if (!draft || draft.id !== id) return false;

  const dialog = qs('resumeDraftDialog');
  qs('resumeMessage').textContent = id
    ? 'You have unsaved changes to this record. Resume them or discard them to open the saved version.'
    : 'You have an unfinished new record. Resume it or discard it to start a blank form.';
  dialog.returnValue = 'cancel';
  dialog.showModal();
  await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  if (dialog.returnValue === 'discard') {
    clearDraft();
    return false;
  }
  if (dialog.returnValue === 'resume') await recoverDraft();
  return true;
}

async function recoverDraft() {
  const draft = readDraft();
  if (!draft) return;
  const button = qs('recoverDraftBtn');
  button.disabled = true;
  try {
    if (draft.id) await openRecord(draft.id, 'edit');
    else {
      resetForm();
      openCasePanel();
    }
    if (formReadonly) return;
    recoveringDraft = true;
    for (const field of draftFields()) {
      const value = draft.changes[field.id];
      if (typeof value !== 'string') continue;
      if (dateInstances[field.id]) dateInstances[field.id].setDate(value, false);
      field.value = value;
    }
    existingAttachments = existingAttachments.filter(file => !draft.removed.includes(file.path));
    renderExistingAttachments();
    showRemarksRequiredHint();
    filesToReselect = draft.files;
    if (filesToReselect) {
      qs('draftFileNotice').textContent = 'Please reselect your unsaved attachments (' + filesToReselect + ').';
      qs('draftFileNotice').hidden = false;
    }
    showToast(filesToReselect ? 'Draft restored. Please reselect attachments.' : 'Draft restored.');
  } catch (error) {
    showToast(error.message || 'Unable to recover the draft.', 'error');
  } finally {
    button.disabled = false;
  }
}


function caseFormState() {
  const fields = qs('caseForm').querySelectorAll('input:not([type="file"]), select, textarea');
  return JSON.stringify([Array.from(fields, field => field.value), existingAttachments]);
}

function confirmRecordChange(action) {
  const dialog = qs('confirmRecord');
  if (dialog.open) return false;
  const updating = action === 'update';
  qs('confirmRecordTitle').textContent = updating ? 'Update record?' : 'Save record?';
  qs('confirmRecordMessage').textContent = updating
    ? 'Are you sure you want to apply these changes to the record?'
    : 'Are you sure you want to save this new record?';
  qs('confirmRecordBtn').textContent = updating ? 'Confirm update' : 'Confirm save';
  if (action === 'archive') {
    qs('confirmRecordTitle').textContent = 'Archive this case?';
    qs('confirmRecordMessage').textContent = 'The saved record and attachments will move to Archived Cases. Unsaved edits will be discarded.';
    qs('confirmRecordBtn').textContent = 'Archive case';
  }
  if (action === 'clear') {
    qs('confirmRecordTitle').textContent = 'Clear form?';
    qs('confirmRecordMessage').textContent = 'Your entries and selected attachments will be removed.';
    qs('confirmRecordBtn').textContent = 'Clear form';
  }
  // Escape closes a dialog without changing its previous return value.
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
  });
}

function requestCaseClose() {
  if (!formReadonly && (pendingAttachments.length || caseFormState() !== initialCaseState)) {
    qs('discardChanges').showModal();
    return;
  }
  closeCasePanel();
}

function openCasePanel() {
  qs('clearCaseBtn').classList.toggle('hidden', formReadonly || !!qs('caseId').value);
  beginDraft();
  initialCaseState = caseFormState();
  const panel = qs('casePanelOverlay');
  panel.classList.remove('hidden');
  qs('caseForm').scrollTop = 0;
  qs('caseModalTitle').focus();
  requestAnimationFrame(() => panel.classList.add('open'));
}

function closeCasePanel() {
  if (recoveringDraft) clearDraft();
  draftBaseline = null;
  recoveringDraft = false;
  const panel = qs('casePanelOverlay');
  panel.classList.remove('open');
  setTimeout(() => panel.classList.add('hidden'), 220);
  hideFormMessage();
}

function openClearView() {
  renderClearViewTable(filteredRecords);
  qs('clearViewModal').classList.remove('hidden');
}

function closeClearView() {
  qs('clearViewModal').classList.add('hidden');
}

function initFilterInputs() {
  qs('statusFilter').innerHTML = `<option value="">All Status</option>${STATUS_OPTIONS.map((s) => `<option>${s}</option>`).join('')}`;
  qs('status').innerHTML = `<option value="">Select Status</option>${STATUS_OPTIONS.map((s) => `<option>${s}</option>`).join('')}`;

  qs('priorityFilter').innerHTML = `<option value="">All Case Types</option>${PRIORITY_OPTIONS.map((p) => `<option>${p}</option>`).join('')}`;
  qs('priority_level').innerHTML = `<option value="">Select Case Type</option>${PRIORITY_OPTIONS.map((p) => `<option>${p}</option>`).join('')}`;

  qs('monthFilter').innerHTML =
    '<option value="">All Months</option>' +
    Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${String(i + 1).padStart(2, '0')}</option>`).join('');

  const y = new Date().getFullYear();
  const years = Array.from({ length: 8 }, (_, i) => y - i);
  qs('yearFilter').innerHTML = `<option value="">All Years</option>${years.map((v) => `<option>${v}</option>`).join('')}`;

  qs('sortField').innerHTML = `
    <option value="updated_at">Date Updated</option>
    <option value="datetime_received">Datetime Received</option>
    <option value="sender">Sender</option>
    <option value="subject">Subject</option>
    <option value="status">Status</option>
    <option value="priority_level">Case Type</option>
  `;
  qs('sortDirection').innerHTML = `
    <option value="desc">Descending</option>
    <option value="asc">Ascending</option>
  `;
}

function initDatePickers() {
  try {
    if (typeof flatpickr !== 'function') return;
  } catch (e) {
    return;
  }

  const dateOpts = { allowInput: true, dateFormat: 'Y-m-d' };
  const datetimeOpts = { allowInput: true, enableTime: true, time_24hr: false, dateFormat: 'Y-m-d\\TH:i' };

  // Date-only fields
  ['dateFrom', 'dateTo', 'target_date_sender', 'target_date', 'date_referred'].forEach((id) => {
    const el = qs(id);
    if (el) dateInstances[id] = flatpickr(el, dateOpts);
  });

  // Datetime field
  const dt = qs('datetime_received');
  if (dt) dateInstances['datetime_received'] = flatpickr(dt, datetimeOpts);

  // install small clear buttons to allow emptying dates
  installClearButtons(['dateFrom', 'dateTo', 'target_date_sender', 'target_date', 'date_referred', 'datetime_received']);
}

function isOverdue(record) {
  if (!record?.target_date) return false;
  if (record.status !== 'On Going Investigation') return false;
  const today = new Date();
  const target = new Date(record.target_date);
  if (Number.isNaN(target.getTime())) return false;
  const td = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const tg = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return td > tg;
}

function statusBadge(record) {
  if (isOverdue(record)) {
    return `<span class="status-badge status-red" title="Target date exceeded">${escapeHtml(record.status)} · OVERDUE</span>`;
  }
  if (String(record.status || '').startsWith('Solved -') || String(record.status || '').startsWith('Cleared -')) {
    return `<span class="status-badge status-green">${escapeHtml(record.status)}</span>`;
  }
  return `<span class="status-badge status-yellow">${escapeHtml(record.status || '-')}</span>`;
}

function renderCompactText(text) {
  const safe = escapeHtml(text || '-');
  return `<span class="cell-ellipsis" title="${safe}">${safe}</span>`;
}

function renderAttachmentsCell(attachments = [], compact = true) {
  if (!attachments.length) return '-';
  if (compact) {
    const names = attachments.map((a) => a.name).join('; ');
    return `<span class="cell-ellipsis" title="${escapeHtml(names)}">${escapeHtml(names)}</span>`;
  }
  return attachments.map((a) => `<a href="${a.path}" target="_blank" rel="noopener">${escapeHtml(a.name)}</a>`).join('<br/>');
}

function renderCasesTable(records = []) {
  const body = qs('casesBody');
  body.innerHTML = records
    .map((r) => {
      const overdueClass = isOverdue(r) ? 'overdue-row' : '';
      return `
      <tr class="record-row ${overdueClass}" data-id="${r.id}">
        <td><strong class="case-number">${escapeHtml(r.control_no)}</strong>${escapeHtml(r.datetime_received || 'N/A')}</td>
        <td>${escapeHtml(r.sender || '')}</td>
        <td>${renderCompactText(r.subject)}</td>
        <td>${renderCompactText(r.nature_of_complaint)}</td>
        <td>${escapeHtml(r.priority_level || '')}</td>
        <td>${escapeHtml(r.target_date_sender || 'N/A')}</td>
        <td>${escapeHtml(r.referred_to || '')}</td>
        <td>${escapeHtml(r.target_date || 'N/A')}</td>
        <td>${escapeHtml(r.date_referred || 'N/A')}</td>
        <td>${renderCompactText(r.action_taken)}</td>
        <td>${statusBadge(r)}</td>
        <td>${renderCompactText(r.remarks)}</td>
        <td>${escapeHtml(r.dtpo || '')}</td>
        <td>${escapeHtml(r.victim || '')}</td>
        <td>${escapeHtml(r.suspect || '')}</td>
        <td>${renderCompactText(r.synopsis)}</td>
        <td>${escapeHtml(r.investigator_in_charge || '')}</td>
        <td>${renderAttachmentsCell(r.attachments || [], true)}</td>
      </tr>`;
    })
    .join('');

  qs('emptyState').style.display = records.length ? 'none' : 'block';
}

function renderClearViewTable(records = []) {
  qs('clearCasesBody').innerHTML = records
    .map(
      (r) => `
    <tr class="${isOverdue(r) ? 'overdue-row' : ''}">
      <td><strong class="case-number">${escapeHtml(r.control_no)}</strong>${escapeHtml(r.datetime_received || 'N/A')}</td>
      <td>${escapeHtml(r.sender || '')}</td>
      <td>${escapeHtml(r.subject || '')}</td>
      <td>${escapeHtml(r.nature_of_complaint || '')}</td>
      <td>${escapeHtml(r.priority_level || '')}</td>
      <td>${escapeHtml(r.target_date_sender || 'N/A')}</td>
      <td>${escapeHtml(r.referred_to || '')}</td>
      <td>${escapeHtml(r.target_date || 'N/A')}</td>
      <td>${escapeHtml(r.date_referred || 'N/A')}</td>
      <td>${escapeHtml(r.action_taken || '')}</td>
      <td>${statusBadge(r)}</td>
      <td>${escapeHtml(r.remarks || '')}</td>
      <td>${escapeHtml(r.dtpo || '')}</td>
      <td>${escapeHtml(r.victim || '')}</td>
      <td>${escapeHtml(r.suspect || '')}</td>
      <td>${escapeHtml(r.synopsis || '')}</td>
      <td>${escapeHtml(r.investigator_in_charge || '')}</td>
      <td>${renderAttachmentsCell(r.attachments || [], false)}</td>
    </tr>`
    )
    .join('');
}

function getFilters() {
  const f = {
    search: qs('search').value.trim(),
    priority: qs('priorityFilter').value,
    status: qs('statusFilter').value,
    sender: qs('senderFilter').value.trim(),
    investigator: qs('investigatorFilter').value.trim(),
    month: qs('monthFilter').value,
    year: qs('yearFilter').value,
    dateFrom: qs('dateFrom').value,
    dateTo: qs('dateTo').value
  };
  return Object.fromEntries(Object.entries(f).filter(([, v]) => String(v || '').trim()));
}

function clearFilters() {
  const ids = ['search', 'priorityFilter', 'statusFilter', 'senderFilter', 'investigatorFilter', 'monthFilter', 'yearFilter', 'dateFrom', 'dateTo'];
  ids.forEach((id) => {
    const el = qs(id);
    if (!el) return;
    if (el.tagName === 'SELECT') el.selectedIndex = 0;
    else el.value = '';
  });
  qs('sortField').value = 'updated_at';
  qs('sortDirection').value = 'desc';
}

const toQuery = (obj) => new URLSearchParams(obj).toString();

function normalizeForSort(v) {
  if (v === null || v === undefined) return '';
  const str = String(v);
  const d = new Date(str);
  if (!Number.isNaN(d.getTime()) && (str.includes('-') || str.includes('T') || str.includes(':'))) return d.getTime();
  return str.toLowerCase();
}

function applySortPaginationAndRender() {
  const sortField = qs('sortField').value || 'updated_at';
  const sortDirection = qs('sortDirection').value || 'desc';

  filteredRecords = [...allRecords].sort((a, b) => {
    const va = normalizeForSort(a[sortField]);
    const vb = normalizeForSort(b[sortField]);
    const dir = sortDirection === 'asc' ? 1 : -1;
    if (va < vb) return -1 * dir;
    if (va > vb) return 1 * dir;
    return 0;
  });

  const total = filteredRecords.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const start = (currentPage - 1) * pageSize;
  const end = start + pageSize;
  currentPageRecords = filteredRecords.slice(start, end);

  renderCasesTable(currentPageRecords);
  renderClearViewTable(filteredRecords);

  qs('recordCount').textContent = `${total} records • showing ${total ? start + 1 : 0}-${Math.min(end, total)}`;
  qs('pageInfo').textContent = `Page ${currentPage} / ${totalPages}`;
  qs('prevPageBtn').disabled = currentPage <= 1;
  qs('nextPageBtn').disabled = currentPage >= totalPages;
}

async function loadCases() {
  const data = await api(`/api/cases?${toQuery(getFilters())}`);
  allRecords = data.records || [];
  applySortPaginationAndRender();
}

async function loadSummary() {
  const s = await api(`/api/cases/summary?${toQuery(getFilters())}`);
  qs('totalCases').textContent = s.total;
  qs('ongoingInvestigationCount').textContent = s.ongoing_investigation;
  qs('solvedCount').textContent = s.solved;
  qs('clearedCount').textContent = s.cleared;
}

async function refreshCurrentView() {
  await Promise.all([loadCases(), loadSummary()]);
  if (hasPermission('audit:read') && qs('activityLog').classList.contains('active')) await loadActivityLog();
}

async function loadActivityLog() {
  const rows = await api('/api/activity-logs');
  qs('activityBody').innerHTML = rows
    .map(
      (r) => `
    <tr>
      <td>${escapeHtml(r.username || '')}</td>
      <td>${escapeHtml(r.action || '')}</td>
      <td>${escapeHtml(r.record_label || '')}</td>
      <td>${new Date(r.created_at).toLocaleString()}</td>
    </tr>`
    )
    .join('');
}

async function loadUsers() {
  if (!hasPermission('users:manage')) return;
  const users = await api('/api/users');
  qs('usersBody').innerHTML = users
    .map(
      (u) => `
      <tr>
        <td>${escapeHtml(u.username || '')}</td>
        <td>${escapeHtml(u.full_name || '')}</td>
        <td><span class="user-role">${escapeHtml(u.role || '')}</span></td>
        <td>${u.created_at ? new Date(u.created_at).toLocaleString() : '-'}</td>
      </tr>`
    )
    .join('');
}

function showRemarksRequiredHint() {
  const s = qs('status').value;
  qs('remarks').required = String(s).startsWith('Solved -') || String(s).startsWith('Cleared -');
}

function resetForm() {
  filesToReselect = 0;
  qs('draftFileNotice').hidden = true;
  clearCaseFieldError();
  qs('caseForm').reset();
  for (const id of ['datetime_received', 'target_date_sender', 'target_date', 'date_referred']) {
    dateInstances[id]?.clear(false);
  }
  qs('caseId').value = '';
  qs('historyBtn').classList.add('hidden');
  qs('restoreBtn').classList.add('hidden');
  qs('caseModalTitle').textContent = 'New Case Record';
  qs('saveCaseBtn').classList.remove('hidden');
  qs('updateCaseBtn').classList.add('hidden');
  qs('deleteCaseBtn').classList.add('hidden');
  existingAttachments = [];
  pendingAttachments = [];
  qs('attachments').value = '';
  renderPendingAttachments();
  renderExistingAttachments();
  setReadonly(false);
  hideFormMessage();
}

function setReadonly(state) {
  formReadonly = state;
  document.querySelectorAll('#caseForm input, #caseForm select, #caseForm textarea').forEach((el) => {
    if (el.id === 'caseId') return;
    if (state) el.setAttribute('disabled', 'disabled');
    else el.removeAttribute('disabled');
  });
  qs('saveCaseBtn').classList.toggle('hidden', state);
  qs('updateCaseBtn').classList.toggle('hidden', state || !qs('caseId').value);
  qs('deleteCaseBtn').classList.add('hidden');
  qs('attachments').disabled = state;
  renderPendingAttachments();
  renderExistingAttachments();
}

function clearCaseFieldError() {
  const field = qs('caseForm').querySelector('[aria-invalid="true"]');
  if (!field) return;
  field.removeAttribute('aria-invalid');
  field.removeAttribute('aria-describedby');
  qs('caseFieldError')?.remove();
}

function validateCaseForm() {
  clearCaseFieldError();
  showRemarksRequiredHint();
  for (const field of qs('caseForm').querySelectorAll('[required]')) {
    const value = field.value.trim();
    let message;
    if (!value) {
      message = field.id === 'remarks'
        ? 'Remarks are required for solved or cleared cases.'
        : 'Please complete this required field.';
    } else if (field.id === 'datetime_received' && Number.isNaN(Date.parse(value))) {
      message = 'Please enter a valid date and time.';
    }
    if (!message) continue;

    const error = document.createElement('span');
    error.id = 'caseFieldError';
    error.textContent = message;
    field.closest('label').appendChild(error);
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', error.id);
    const control = dateInstances[field.id]?.mobileInput || field;
    control.scrollIntoView({ block: 'center', inline: 'nearest' });
    control.focus({ preventScroll: true });
    return false;
  }
  return true;
}

function collectFormData() {
  const fd = new FormData();
  fd.append('control_no', qs('control_no').value);
  [
    'datetime_received', 'sender', 'subject', 'nature_of_complaint', 'priority_level', 'target_date_sender',
    'referred_to', 'target_date', 'date_referred', 'action_taken', 'status', 'remarks', 'dtpo', 'victim',
    'suspect', 'synopsis', 'investigator_in_charge'
  ].forEach((id) => fd.append(id, qs(id).value));

  fd.append('keep_attachments', JSON.stringify(existingAttachments));
  pendingAttachments.forEach((f) => fd.append('attachments', f));
  return fd;
}

function getFileExtension(name) {
  const idx = String(name || '').lastIndexOf('.');
  return idx >= 0 ? String(name).slice(idx).toLowerCase() : '';
}

function isAllowedAttachment(file) {
  return ALLOWED_ATTACHMENT_EXTENSIONS.has(getFileExtension(file?.name || ''));
}

// Match the multipart limits in src/server.js. Busboy stops at the byte boundary.
const MB = 1024 * 1024;
const MAX_FILES = 20;
const FILE_LIMIT_MB = 15;
const LARGE_BATCH_MB = 50;

function uploadSize(bytes) {
  if (!bytes) return '0 MB';
  if (bytes < MB / 100) return Math.ceil(bytes / 1024) + ' KB';
  return (bytes / MB).toFixed(2) + ' MB';
}

function addSelectedFiles(files) {
  const next = pendingAttachments.slice();
  for (const file of files) {
    if (!isAllowedAttachment(file)) return 'Unsupported file type. Choose a supported document or image.';
    if (file.size >= FILE_LIMIT_MB * MB) {
      return file.name + ' must be under ' + FILE_LIMIT_MB + ' MB.';
    }
    if (next.some(f => f.name === file.name && f.size === file.size && f.lastModified === file.lastModified)) continue;
    if (next.length >= MAX_FILES) return 'Choose at most ' + MAX_FILES + ' new files per save.';
    next.push(file);
  }
  pendingAttachments = next;
  return '';
}

function renderPendingAttachments() {
  const total = pendingAttachments.reduce((bytes, file) => bytes + file.size, 0);
  qs('uploadSummary').hidden = formReadonly;
  qs('uploadLimits').textContent = 'Up to ' + MAX_FILES + ' new files per save. Under ' + FILE_LIMIT_MB + ' MB each.';
  qs('uploadUsage').textContent = pendingAttachments.length + ' / ' + MAX_FILES + ' files selected · ' +
    uploadSize(total) + ' total · Batch limit: under ' + MAX_FILES * FILE_LIMIT_MB + ' MB';
  qs('uploadAdvice').textContent = total >= LARGE_BATCH_MB * MB
    ? 'Large uploads may take longer. You can save fewer files now and add the rest by editing this record.' : '';
  qs('uploadError').textContent = '';
  const box = qs('newAttachmentsList');
  if (!pendingAttachments.length) {
    box.innerHTML = '';
    return;
  }
  box.innerHTML = pendingAttachments
    .map((a, i) => {
      const removeBtn = formReadonly ? '' : ` <button type="button" class="btn" data-rm-new="${i}">Remove</button>`;
      return `<div class="attachment-item"><span>${escapeHtml(a.name)} <small class="file-size">(${uploadSize(a.size)})</small></span>${removeBtn}</div>`;
    })
    .join('');
}

function renderExistingAttachments() {
  const box = qs('existingAttachments');
  box.innerHTML = existingAttachments.length
    ? existingAttachments
        .map((a, i) => {
          const removeBtn = formReadonly ? '' : ` <button type="button" class="btn" data-rm="${i}">Remove</button>`;
          return `<div class="attachment-item"><a href="${a.path}" target="_blank" rel="noopener">${escapeHtml(a.name)}</a>${removeBtn}</div>`;
        })
        .join('')
    : '';
}

async function openRecord(id, mode) {
  const archived = mode === 'archived';
  const r = await api(`/api/${archived ? 'archived-cases' : 'cases'}/${id}`);
  resetForm();
  qs('caseId').value = r.id;
  qs('control_no').value = r.control_no;
  qs('historyBtn').dataset.number = r.control_no;
  qs('historyBtn').classList.remove('hidden');
  qs('restoreBtn').classList.toggle('hidden', !archived || !hasPermission('cases:write'));

  [
    'datetime_received', 'sender', 'subject', 'nature_of_complaint', 'priority_level', 'target_date_sender',
    'referred_to', 'target_date', 'date_referred', 'action_taken', 'status', 'remarks', 'dtpo', 'victim',
    'suspect', 'synopsis', 'investigator_in_charge'
  ].forEach((k) => {
    let value = r[k] || '';
    if (k === 'datetime_received') value = String(value).replace(' ', 'T').slice(0, 16);
    if (['target_date_sender', 'target_date', 'date_referred'].includes(k) && value === 'N/A') value = '';
    if (dateInstances[k]) dateInstances[k].setDate(value, false);
    else qs(k).value = value;
  });

  existingAttachments = r.attachments || [];
  pendingAttachments = [];
  qs('attachments').value = '';
  renderPendingAttachments();
  renderExistingAttachments();
  showRemarksRequiredHint();

  if (mode === 'view' || archived) {
    qs('caseModalTitle').textContent = archived ? 'Archived case' : 'View Record';
    setReadonly(true);
  } else {
    if (!hasPermission('cases:write')) {
      qs('caseModalTitle').textContent = 'View Record';
      setReadonly(true);
      openCasePanel();
      return;
    }
    qs('caseModalTitle').textContent = 'Edit Record';
    qs('saveCaseBtn').classList.add('hidden');
    qs('updateCaseBtn').classList.remove('hidden');
    qs('deleteCaseBtn').classList.remove('hidden');
  }
  openCasePanel();
}

function bindEvents() {
  bindCaseHistory();
  if (currentUser.desktopBackup && hasPermission('users:manage')) {
    qs('backupBtn').classList.remove('hidden');
    qs('backupBtn').addEventListener('click', async () => {
      setLoading(true);
      try {
        await api('/api/desktop-backup', { method: 'POST', headers: { 'X-CMS-Desktop': '1' } });
      } catch (error) {
        showToast(error.message, 'error');
      } finally {
        setLoading(false);
      }
    });
  }
  const logoutDialog = qs('logoutDialog');
  qs('logoutBtn').addEventListener('click', () => {
    logoutDialog.returnValue = 'cancel';
    logoutDialog.showModal();
  });
  logoutDialog.addEventListener('close', async () => {
    if (logoutDialog.returnValue !== 'logout') return;
    draftBaseline = null;
    clearDraft();
    try {
      await api('/api/logout', { method: 'POST' });
    } finally {
      location.href = '/login.html';
    }
  });

  document.querySelector('.menu-item[data-view="activityLog"]').addEventListener('click', async () => {
    showActivityLogView();
    try {
      await loadActivityLog();
    } catch (err) {
      showToast(err.message || 'Unable to load activity log.', 'error');
    }
  });

  const userMenu = document.querySelector('.menu-item[data-view="userManagement"]');
  if (userMenu) {
    userMenu.addEventListener('click', async () => {
      showUserManagementView();
      try {
        await loadUsers();
      } catch (err) {
        showToast(err.message || 'Unable to load users.', 'error');
      }
    });
  }

  document.querySelector('.menu-item[data-view="caseMonitoring"]').addEventListener('click', showCaseMonitoringView);

  qs('closeCasePanelBtn').addEventListener('click', requestCaseClose);
  qs('cancelCasePanelBtn').addEventListener('click', requestCaseClose);
  qs('discardCaseBtn').addEventListener('click', closeCasePanel);

  qs('clearViewBtn').addEventListener('click', openClearView);
  qs('closeClearViewBtn').addEventListener('click', closeClearView);
  qs('clearViewModal').addEventListener('click', (e) => {
    if (e.target.id === 'clearViewModal') closeClearView();
  });

  qs('clearCaseBtn').addEventListener('click', async () => {
    if (isSubmitting || formReadonly || qs('caseId').value) return;
    const changed = pendingAttachments.length || caseFormState() !== initialCaseState;
    if (changed && !await confirmRecordChange('clear')) return;
    if (recoveringDraft) clearDraft();
    recoveringDraft = false;
    resetForm();
    showRemarksRequiredHint();
    initialCaseState = caseFormState();
    qs('caseForm').scrollTop = 0;
    qs('caseModalTitle').focus();
  });

  window.addEventListener('pagehide', storeDraft);
  qs('recoverDraftBtn').addEventListener('click', recoverDraft);
  if (readDraft()) qs('recoverDraftBtn').classList.remove('hidden');

  qs('newRecordBtn').addEventListener('click', async () => {
    if (await offerDraft('')) return;
    resetForm();
    openCasePanel();
  });

  qs('refreshBtn').addEventListener('click', async (e) => {
    e.preventDefault();
    qs('refreshBtn').disabled = true;
    try {
      await refreshCurrentView();
      showToast('Data refreshed successfully.');
    } catch (err) {
      showToast(err.message || 'Refresh failed.', 'error');
    } finally {
      qs('refreshBtn').disabled = false;
    }
  });

  qs('resetFiltersBtn').addEventListener('click', async (e) => {
    e.preventDefault();
    qs('resetFiltersBtn').disabled = true;
    currentPage = 1;
    clearFilters();
    try {
      await refreshCurrentView();
      showToast('Filters reset.');
    } catch (err) {
      showToast(err.message || 'Unable to reset filters.', 'error');
    } finally {
      qs('resetFiltersBtn').disabled = false;
    }
  });

  ['search', 'priorityFilter', 'statusFilter', 'senderFilter', 'investigatorFilter', 'monthFilter', 'yearFilter', 'dateFrom', 'dateTo'].forEach((id) => {
    const eventName = ['search', 'senderFilter', 'investigatorFilter'].includes(id) ? 'input' : 'change';
    qs(id).addEventListener(eventName, async () => {
      currentPage = 1;
      await Promise.all([loadCases(), loadSummary()]);
    });
  });

  qs('sortField').addEventListener('change', () => {
    currentPage = 1;
    applySortPaginationAndRender();
  });
  qs('sortDirection').addEventListener('change', () => {
    currentPage = 1;
    applySortPaginationAndRender();
  });

  qs('pageSize').addEventListener('change', () => {
    pageSize = Number(qs('pageSize').value || 25);
    currentPage = 1;
    applySortPaginationAndRender();
  });
  qs('prevPageBtn').addEventListener('click', () => {
    currentPage -= 1;
    applySortPaginationAndRender();
  });
  qs('nextPageBtn').addEventListener('click', () => {
    currentPage += 1;
    applySortPaginationAndRender();
  });

  qs('status').addEventListener('change', () => {
    showRemarksRequiredHint();
    if (!qs('remarks').required && qs('remarks').hasAttribute('aria-invalid')) clearCaseFieldError();
  });
  qs('caseForm').addEventListener('input', event => {
    if (event.target.hasAttribute('aria-invalid')) clearCaseFieldError();
  });

  qs('caseForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    hideFormMessage();
    if (isSubmitting || formReadonly) return;
    if (qs('caseId').value) {
      qs('updateCaseBtn').click();
      return;
    }
    if (!validateCaseForm() || !await confirmRecordChange('save')) return;

    try {
      isSubmitting = true;
      qs('saveCaseBtn').disabled = true;
      setLoading(true);
      await api('/api/cases', { method: 'POST', body: collectFormData() });
      closeCasePanel();
      currentPage = 1;
      await refreshCurrentView();
      if (hasPermission('audit:read')) await loadActivityLog();
      showToast('Record added successfully.');
    } catch (err) {
      showFormMessage(err.message || 'Unable to save record. Please check all fields.');
    } finally {
      setLoading(false);
      isSubmitting = false;
      qs('saveCaseBtn').disabled = false;
    }
  });

  qs('updateCaseBtn').addEventListener('click', async () => {
    hideFormMessage();
        // renderer-side update UI: listen for updater events (exposed by preload)
        try {
          if (window.updater) {
            window.updater.onUpdateAvailable((info) => {
              const banner = qs('updateBanner');
              if (!banner) return;
              qs('updateMessage').textContent = `Update ${info?.version || ''} available`;
              banner.classList.remove('hidden');
              qs('updateProgress').value = 0;
            });
            window.updater.onDownloadProgress((p) => {
              const prog = Math.round(p.percent || 0);
              const el = qs('updateProgress');
              if (el) el.value = prog;
            });
            window.updater.onUpdateNotAvailable(() => {
              const banner = qs('updateBanner');
              if (banner) {
                banner.classList.add('hidden');
              }
            });
            const dismiss = qs('dismissUpdateBtn');
            if (dismiss) dismiss.addEventListener('click', () => qs('updateBanner').classList.add('hidden'));
          }
        } catch (e) {}
    if (isSubmitting) return;
    const id = qs('caseId').value;
    if (!id) return;

    if (!hasPermission('cases:write')) {
      showFormMessage('Your account is currently read-only and cannot update records.');
      return;
    }

    if (!validateCaseForm() || !await confirmRecordChange('update')) return;

    try {
      isSubmitting = true;
      qs('updateCaseBtn').disabled = true;
      setLoading(true);
      await api(`/api/cases/${id}`, { method: 'PUT', body: collectFormData() });
      closeCasePanel();
      await refreshCurrentView();
      if (hasPermission('audit:read')) await loadActivityLog();
      showToast('Record updated successfully.');
    } catch (err) {
      showFormMessage(err.message || 'Unable to update record. Please check all fields.');
    } finally {
      setLoading(false);
      isSubmitting = false;
      qs('updateCaseBtn').disabled = false;
    }
  });

  qs('deleteCaseBtn').addEventListener('click', async () => {
    if (formReadonly) return;
    const id = qs('caseId').value;
    if (!id) return;
    if (isSubmitting || !await confirmRecordChange('archive')) return;
    try {
      isSubmitting = true;
      setLoading(true);
      await api(`/api/cases/${id}`, { method: 'DELETE' });
      closeCasePanel();
      await refreshCurrentView();
      if (hasPermission('audit:read')) await loadActivityLog();
      showToast('Case moved to Archived Cases.');
    } catch (err) {
      showToast(err.message || 'Archive failed.', 'error');
    } finally {
      isSubmitting = false;
      setLoading(false);
    }
  });

  qs('existingAttachments').addEventListener('click', (e) => {
    const idx = e.target.getAttribute('data-rm');
    if (idx === null) return;
    existingAttachments.splice(Number(idx), 1);
    renderExistingAttachments();
  });

  qs('newAttachmentsList').addEventListener('click', (e) => {
    const idx = e.target.getAttribute('data-rm-new');
    if (idx === null) return;
    pendingAttachments.splice(Number(idx), 1);
    renderPendingAttachments();
  });

  qs('attachments').addEventListener('change', (e) => {
    if (!e.target.files.length) return;
    const error = addSelectedFiles(e.target.files);
    e.target.value = '';
    if (error) {
      qs('uploadError').textContent = error + ' This selection was not added.';
      return;
    }
    if (pendingAttachments.length >= filesToReselect) {
      filesToReselect = 0;
      qs('draftFileNotice').hidden = true;
    }
    renderPendingAttachments();
  });

  qs('casesBody').addEventListener('click', async (e) => {
    if (e.target.closest('a')) return;
    const cell = e.target.closest('td');
    if (!cell) return;
    const row = cell.closest('tr.record-row');
    if (!row?.dataset?.id) return;
    const editable = hasPermission('cases:write');
    if (editable && await offerDraft(row.dataset.id)) return;
    await openRecord(row.dataset.id, editable ? 'edit' : 'view');
  });

  qs('exportPdfBtn').addEventListener('click', () => window.open(`/api/reports/cases.pdf?${toQuery(getFilters())}`, '_blank'));
  qs('exportCsvBtn').addEventListener('click', () => window.open(`/api/reports/cases.csv?${toQuery(getFilters())}`, '_blank'));
  qs('exportXlsxBtn').addEventListener('click', () => window.open(`/api/reports/cases.xlsx?${toQuery(getFilters())}`, '_blank'));

  const newUserForm = qs('newUserForm');
  if (newUserForm) {
    newUserForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        setLoading(true);
        await api('/api/users', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            username: qs('newUsername').value.trim(),
            full_name: qs('newFullName').value.trim(),
            password: qs('newPassword').value,
            role: qs('newRole').value
          })
        });
        newUserForm.reset();
        await loadUsers();
        showToast('User created successfully.');
      } catch (err) {
        showToast(err.message || 'Unable to create user.', 'error');
      } finally {
        setLoading(false);
      }
    });
  }
}

async function init() {
  setLoading(true);
  try {
    const me = await api('/api/me');
    currentUser = me;
    currentPermissions = new Set(me.permissions || []);
    qs('welcomeText').textContent = `${me.full_name || me.username} (${me.role})`;
    initFilterInputs();
    initDatePickers();
    clearFilters();
    applyFrontendPermissions();
    bindEvents();
    pageSize = Number(qs('pageSize').value || 25);
    await refreshCurrentView();
  } finally {
    setLoading(false);
  }
}

init().catch((err) => {
  setLoading(false);
  showToast(err.message || 'Unable to initialize system.', 'error');
});

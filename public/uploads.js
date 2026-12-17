let activeUpload = null;
const sourceTickets = new WeakMap();

// Browsers cannot reopen a local path. Persist a snapshot before sending the first chunk.
async function browserFiles(id, operation, files) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('cms-transfer-files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('files', operation === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('files');
      const request = operation === 'put' ? store.put(files.map(file => file.slice()), id) : store[operation](id);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error || new Error('Could not store attachment data.'));
    });
  } finally { db.close(); }
}

async function resumeUploads() {
  const jobs = await api('/api/upload-batches');
  for (const job of jobs) {
    if (isSubmitting || activeUpload) return;
    isSubmitting = true;
    try {
      const url = job.caseId ? '/api/cases/' + job.caseId : '/api/cases';
      await transferFiles(url, job.caseId ? 'PUT' : 'POST', job.fields, job.files, job);
      showToast('Upload resumed and case saved.');
      await refreshCurrentView();
    } catch (error) {
      showToast(error.message, 'error');
    } finally { isSubmitting = false; }
  }
}

function initUploadControls() {
  qs('cancelUpload').addEventListener('click', () => activeUpload?.abort());
  window.addEventListener('beforeunload', event => {
    if (!activeUpload || activeUpload.durable) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // The minimized form retains its file handles and edits until the save is acknowledged.
  document.addEventListener('click', event => {
    if (!activeUpload || !event.target.closest('#newRecordBtn, #recoverDraftBtn, #casesBody, #backupBtn, #logoutBtn')) return;
    event.preventDefault();
    event.stopPropagation();
    showToast('Finish or cancel the current upload first.', 'error');
  }, true);
}

async function transferFiles(url, method, fields, files, job = null) {
  const batch = job?.id || crypto.randomUUID();
  const desktop = job ? job.desktop : files.every(file => sourceTickets.get(file));
  const endpoint = '/api/upload-batches/' + batch;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const controller = new AbortController();
  activeUpload = controller;
  controller.durable = Boolean(job);
  let sent = job ? files.reduce((n, file) => n + file.offset, 0) : 0;
  let stage = job ? 'Resuming upload' : 'Preparing files';
  const note = qs('transferNote');
  const retry = qs('retryUpload');
  note.textContent = 'Preparing automatic recovery…';
  retry.hidden = true;
  const cancel = qs('cancelUpload');
  cancel.disabled = false;
  qs('transferPanel').hidden = false;
  qs('casePanelOverlay').classList.add('hidden');

  function progress(message = stage) {
    const percent = total ? Math.floor(100 * sent / total) : 100;
    qs('transferStage').textContent = message;
    qs('transferProgress').value = percent;
    qs('transferAmount').textContent = percent + '% · ' + uploadSize(total - sent) + ' remaining';
  }

  async function request(target, verb, body, type = 'application/json') {
    for (let attempt = 0; ; attempt++) {
      if (controller.signal.aborted) throw new Error('Upload canceled.');
      const timeout = new AbortController();
      const stop = () => timeout.abort();
      controller.signal.addEventListener('abort', stop);
      const timer = setTimeout(stop, 60000);
      try {
        const response = await fetch(target, { method: verb, headers: { 'Content-Type': type }, body, signal: timeout.signal });
        const data = await response.json();
        if (response.ok) return data;
        throw Object.assign(new Error(data.message || 'Upload failed.'), {
          code: data.error?.code, permanent: ![408, 429, 502, 503, 504].includes(response.status)
        });
      } catch (error) {
        if (controller.signal.aborted) throw new Error('Upload canceled.');
        if (error.permanent || attempt >= 4) throw error;
      } finally {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', stop);
      }
      progress('Connection interrupted · Retry ' + (attempt + 1) + ' of 4');
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 500 * 2 ** attempt);
        controller.signal.addEventListener('abort', () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
      progress();
    }
  }

  async function pause(error) {
    stage = 'Upload paused';
    progress();
    note.textContent = error.message;
    retry.hidden = false;
    await new Promise(resolve => {
      retry.onclick = resolve;
      controller.signal.addEventListener('abort', resolve, { once: true });
    });
    retry.hidden = true;
    if (controller.signal.aborted) throw new Error('Upload canceled.');
    note.textContent = 'Progress saved. Automatically resumes after sign-in.';
  }

  try {
    progress();
    if (!job) {
      if (!desktop) await browserFiles(batch, 'put', files);
      await request(endpoint, 'PUT', JSON.stringify({
        caseId: method === 'PUT' ? url.split('/').pop() : '', fields,
        files: files.map(file => ({ name: file.name, size: file.size, section: pendingSections.get(file),
          lastModified: file.lastModified, ticket: sourceTickets.get(file) }))
      }));
      controller.durable = true;
      if (recoveringDraft) clearDraft();
    }
    note.textContent = 'Progress saved. Automatically resumes after sign-in.';
    let blobs = job ? null : files;
    for (const [index, file] of files.entries()) {
      let offset = job ? file.offset : 0;
      while (offset < file.size) {
        stage = 'File ' + (index + 1) + ' of ' + files.length + ' · ' + file.name;
        progress();
        const target = endpoint + '/' + index + '/' + offset;
        try {
          let ack;
          if (desktop) {
            ack = await request(target, 'POST', '{}');
          } else {
            blobs ||= await browserFiles(batch, 'get');
            if (!blobs?.[index]) throw new Error('Reopen this site in the original browser profile to resume.');
            ack = await request(target, 'PUT', blobs[index].slice(offset, offset + uploadPolicy.chunkBytes), 'application/octet-stream');
          }
          sent += ack.offset - offset;
          offset = ack.offset;
          progress();
        } catch (error) {
          if (controller.signal.aborted || error.code === 'BATCH_EXPIRED') throw error;
          await pause(error);
        }
      }
    }
    cancel.disabled = true;
    stage = 'Saving case';
    progress();
    const saved = await request(url, method, JSON.stringify({ ...fields, uploadBatch: batch }));
    if (!desktop) await browserFiles(batch, 'delete').catch(() => {});
    return saved;
  } catch (error) {
    if (controller.signal.aborted || error.permanent || !controller.durable) {
      // The write may still be finishing after an aborted HTTP request.
      let removed = false;
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await fetch(endpoint, { method: 'DELETE' }).catch(() => null);
        if (response?.ok || response?.status === 404) {
          removed = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
      if (removed && !desktop) await browserFiles(batch, 'delete').catch(() => {});
      if (!removed && controller.signal.aborted) error.message = 'Cancellation could not be confirmed. This upload may resume after sign-in.';
    }
    if (!job) qs('casePanelOverlay').classList.remove('hidden');
    throw error;
  } finally {
    activeUpload = null;
    qs('transferPanel').hidden = true;
  }
}

async function submitCase(id = '') {
  const url = id ? '/api/cases/' + id : '/api/cases';
  const method = id ? 'PUT' : 'POST';
  const fields = collectFormData();
  const button = qs(id ? 'updateCaseBtn' : 'saveCaseBtn');
  isSubmitting = true;
  button.disabled = true;
  try {
    if (pendingAttachments.length) {
      await transferFiles(url, method, Object.fromEntries(fields), pendingAttachments.slice());
    } else {
      setLoading(true);
      await api(url, { method, body: fields });
    }
    closeCasePanel();
    pendingAttachments = [];
    qs('attachments').value = '';
    if (!id) currentPage = 1;
    showToast(id ? 'Record updated successfully.' : 'Record added successfully.');
    try {
      await refreshCurrentView();
    } catch {
      showToast('Record saved. Refresh the dashboard to see the changes.', 'error');
    }
  } catch (error) {
    showSaveError(error);
  } finally {
    setLoading(false);
    isSubmitting = false;
    button.disabled = false;
  }
}

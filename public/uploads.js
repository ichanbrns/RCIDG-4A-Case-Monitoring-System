let activeUpload = null;

function initUploadControls() {
  qs('cancelUpload').addEventListener('click', () => activeUpload?.abort());
  window.addEventListener('beforeunload', event => {
    if (!activeUpload) return;
    event.preventDefault();
    event.returnValue = '';
  });
  // The minimized form retains its file handles and edits until the save is acknowledged.
  document.addEventListener('click', event => {
    if (!activeUpload || !event.target.closest('#newRecordBtn, #recoverDraftBtn, #casesBody, #archiveBody, #backupBtn, #logoutBtn')) return;
    event.preventDefault();
    event.stopPropagation();
    showToast('Finish or cancel the current upload first.', 'error');
  }, true);
}

async function transferFiles(url, method, fields, files) {
  const batch = crypto.randomUUID();
  const endpoint = '/api/upload-batches/' + batch;
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const controller = new AbortController();
  activeUpload = controller;
  let sent = 0;
  let stage = 'Preparing files';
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

  try {
    progress();
    await request(endpoint, 'PUT', JSON.stringify({ files: files.map(({ name, size }) => ({ name, size })) }));
    for (const [index, file] of files.entries()) {
      stage = 'File ' + (index + 1) + ' of ' + files.length + ' · ' + file.name;
      progress();
      for (let offset = 0; offset < file.size; offset += uploadPolicy.chunkBytes) {
        const part = file.slice(offset, offset + uploadPolicy.chunkBytes);
        await request(endpoint + '/' + index + '/' + offset, 'PUT', part, 'application/octet-stream');
        sent += part.size;
        progress();
      }
    }
    cancel.disabled = true;
    stage = 'Saving case';
    progress();
    return await request(url, method, JSON.stringify({ ...fields, uploadBatch: batch }));
  } catch (error) {
    fetch(endpoint, { method: 'DELETE' }).catch(() => {});
    qs('casePanelOverlay').classList.remove('hidden');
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

// public/js/pages/pdfArchive.js - "Verifications Archive": permanent history of
// every PDF verification report ever generated or exported to Google Drive,
// ordered by project, version and date. Distinct from a live Drive folder
// (which only ever holds the single most recent export) - this page is the
// durable record.

let _archiveProjectFilter = '';
let _archiveRows = [];

async function renderVerificationsArchive(params = {}) {
  const el = document.getElementById('page-verifications-archive');
  el.innerHTML = skeletonPage();
  _archiveProjectFilter = params.projectId || '';

  try {
    const rows = await API.pdfArchive.list(_archiveProjectFilter ? { projectId: _archiveProjectFilter } : {});
    _archiveRows = rows;

    el.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Verifications Archive</h1>
          <p class="subtitle">${rows.length} archived report${rows.length === 1 ? '' : 's'}</p>
        </div>
        <button class="btn-primary" onclick="openCreateArchivePdfModal()">${ICONS.plus} Create PDF</button>
      </div>
      <div class="toolbar">
        <select id="archive-project-filter" onchange="filterArchiveByProject()" style="max-width:260px;width:auto">
          <option value="">All projects</option>
          ${archiveProjectOptions(rows, _archiveProjectFilter)}
        </select>
      </div>
      <div class="bulk-bar hidden" id="pa-bulkbar">
        <span class="bulk-count"><b id="pa-sel-count">0</b> selected</span>
        <div class="btn-row" style="margin-left:auto">
          ${canDeleteArchive() ? `<button class="btn-danger btn-sm" onclick="bulkDeleteArchive()">${ICONS.trash} Delete</button>` : ''}
          <button class="btn-ghost btn-sm" onclick="clearArchiveSelection()">Clear</button>
        </div>
      </div>
      <div class="page-body">
        <div id="archive-table">${renderArchiveTable(rows)}</div>
      </div>`;
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

function canDeleteArchive() {
  return ['ADMIN', 'APPROVER'].includes(currentUser?.role);
}

function archiveProjectOptions(rows, selected) {
  const projects = new Map();
  for (const r of rows) projects.set(r.projectId, r.projectName);
  return [...projects.entries()]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([id, name]) => `<option value="${esc(id)}" ${id === selected ? 'selected' : ''}>${esc(name)}</option>`)
    .join('');
}

async function filterArchiveByProject() {
  const projectId = document.getElementById('archive-project-filter').value;
  navigate('verifications-archive', projectId ? { projectId } : {});
}

function formatBytes(n) {
  if (!n && n !== 0) return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function renderArchiveTable(rows) {
  if (!rows.length) return emptyState('No archived reports yet',
    'Export a version\'s PDF report to Google Drive, or create one here, to start the archive.', {
      action: { label: 'Create PDF', onclick: 'openCreateArchivePdfModal()' },
    });

  return `
    <div class="card flush">
      <div class="table-wrap">
        <table>
          <thead><tr>
            <th style="width:34px"><input type="checkbox" id="pa-check-all" title="Select all" onclick="toggleAllArchive(this)"></th>
            ${sortableTH('Project')}
            ${sortableTH('Version')}
            <th>Filename</th>
            ${sortableTH('Date')}
            <th>Drive</th>
            <th>Size</th>
            <th>Created by</th>
            <th style="width:120px">Actions</th>
          </tr></thead>
          <tbody>
            ${rows.map(r => `
              <tr>
                <td><input type="checkbox" class="pa-check" value="${r.id}" onclick="onArchiveSelect()"></td>
                <td>${esc(r.projectName)}</td>
                <td class="mono">${esc(r.versionName)}</td>
                <td style="max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.filename)}">${esc(r.filename)}</td>
                <td data-sort="${esc(r.createdAt || '')}"><span title="${esc(relTime(r.createdAt))}">${esc(fmtDate(r.createdAt))}</span></td>
                <td>${r.driveLink
                  ? `<a href="${esc(r.driveLink)}" target="_blank" rel="noopener" class="badge badge-info">${ICONS.link} On Drive</a>`
                  : '<span class="text-muted text-sm">Local only</span>'}</td>
                <td class="tabular text-muted text-sm">${formatBytes(r.fileSize)}</td>
                <td class="text-sm">${esc(r.createdByName || '-')}</td>
                <td>
                  <div style="display:flex;gap:2px;flex-wrap:nowrap">
                    <button class="icon-btn" title="Download" aria-label="Download" onclick="window.open(API.pdfArchive.downloadUrl('${r.id}'),'_blank')">${ICONS.download}</button>
                    <button class="icon-btn" title="Export to Drive" aria-label="Export to Drive" onclick="exportArchiveToDrive('${r.id}')">${ICONS.upload}</button>
                    ${canDeleteArchive()
                      ? `<button class="icon-btn" title="Delete" aria-label="Delete" style="color:var(--fail)" onclick="deleteArchiveEntry('${r.id}')">${ICONS.trash}</button>`
                      : ''}
                  </div>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>`;
}

// ── Row actions ──────────────────────────────────────────────────────────

async function exportArchiveToDrive(id) {
  const row = _archiveRows.find(r => r.id === id);
  const ok = await confirmDialog('Export to Google Drive?',
    `Upload "${row?.filename || 'this report'}" to your configured Drive export folder.`,
    { note: 'This empties the destination folder first - its current contents are moved to "MagentiQA trashcan" in your Drive root, not deleted.', confirmLabel: 'Export', danger: false });
  if (!ok) return;
  try {
    await API.pdfArchive.exportToDrive(id);
    toast('Exported to Google Drive', 'success');
    renderVerificationsArchive(_archiveProjectFilter ? { projectId: _archiveProjectFilter } : {});
  } catch (err) { toast(err.message, 'error'); }
}

async function deleteArchiveEntry(id) {
  const ok = await confirmDialog('Delete archived report?',
    'Permanently delete this archived PDF and its local file. This cannot be undone.',
    { confirmLabel: 'Delete' });
  if (!ok) return;
  try {
    await API.pdfArchive.delete(id);
    toast('Archived report deleted', 'info');
    renderVerificationsArchive(_archiveProjectFilter ? { projectId: _archiveProjectFilter } : {});
  } catch (err) { toast(err.message, 'error'); }
}

// ── Bulk selection ───────────────────────────────────────────────────────

function selectedArchiveIds() {
  return [...document.querySelectorAll('#archive-table .pa-check:checked')].map(c => c.value);
}

function onArchiveSelect() {
  const ids   = selectedArchiveIds();
  const boxes = document.querySelectorAll('#archive-table .pa-check');
  const bar   = document.getElementById('pa-bulkbar');
  const count = document.getElementById('pa-sel-count');
  if (count) count.textContent = ids.length;
  if (bar)   bar.classList.toggle('hidden', ids.length === 0);
  const all = document.getElementById('pa-check-all');
  if (all) {
    all.checked = boxes.length > 0 && ids.length === boxes.length;
    all.indeterminate = ids.length > 0 && ids.length < boxes.length;
  }
}

function toggleAllArchive(cb) {
  document.querySelectorAll('#archive-table .pa-check').forEach(c => { c.checked = cb.checked; });
  onArchiveSelect();
}

function clearArchiveSelection() {
  document.querySelectorAll('#archive-table .pa-check').forEach(c => { c.checked = false; });
  onArchiveSelect();
}

async function bulkDeleteArchive() {
  const ids = selectedArchiveIds();
  if (!ids.length) return;
  const ok = await confirmDialog('Delete archived reports?',
    `Permanently delete ${ids.length} archived report${ids.length === 1 ? '' : 's'} and their local files? This cannot be undone.`,
    { confirmLabel: 'Delete' });
  if (!ok) return;
  let done = 0, fail = 0;
  for (const id of ids) { try { await API.pdfArchive.delete(id); done++; } catch { fail++; } }
  toast(`Deleted ${done} report${done === 1 ? '' : 's'}${fail ? `, ${fail} failed` : ''}`, fail ? 'info' : 'success');
  renderVerificationsArchive(_archiveProjectFilter ? { projectId: _archiveProjectFilter } : {});
}

// ── Create PDF (local-only, no Drive export) ────────────────────────────────

async function openCreateArchivePdfModal() {
  openModal('Create PDF', `<p class="text-muted text-sm">Loading projects…</p>`);
  try {
    const projects = await API.projects.list();
    openModal('Create PDF', `
      <div class="field-group">
        <label for="cap-project">Project</label>
        <select id="cap-project" onchange="onCreateArchiveProjectChange()">
          <option value="">Select a project…</option>
          ${projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field-group">
        <label for="cap-version">Version</label>
        <select id="cap-version" disabled><option value="">Select a project first…</option></select>
      </div>
      <p class="text-muted text-sm">Generates that version's PDF verification report and adds it to the Verifications Archive. It is not exported to Google Drive - use the archive's "Export to Drive" action for that afterward.</p>
      <div id="cap-error" class="form-error hidden"></div>
      <div class="modal-footer">
        <button class="btn-secondary" onclick="closeModal()">Cancel</button>
        <button class="btn-primary" id="cap-submit" onclick="submitCreateArchivePdf()">Generate</button>
      </div>`);
  } catch (err) {
    openModal('Create PDF', `<div class="form-error">${ICONS.alert} ${esc(err.message)}</div>`);
  }
}

async function onCreateArchiveProjectChange() {
  const projectId = document.getElementById('cap-project').value;
  const versionSel = document.getElementById('cap-version');
  if (!projectId) {
    versionSel.disabled = true;
    versionSel.innerHTML = '<option value="">Select a project first…</option>';
    return;
  }
  versionSel.disabled = true;
  versionSel.innerHTML = '<option value="">Loading…</option>';
  try {
    const versions = await API.projects.versions(projectId);
    versionSel.innerHTML = versions.length
      ? versions.map(v => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')
      : '<option value="">No versions in this project</option>';
    versionSel.disabled = versions.length === 0;
  } catch (err) {
    versionSel.innerHTML = `<option value="">${esc(err.message)}</option>`;
  }
}

async function submitCreateArchivePdf() {
  const versionId = document.getElementById('cap-version')?.value;
  const errEl = document.getElementById('cap-error');
  errEl.classList.add('hidden');
  if (!versionId) {
    errEl.textContent = 'Choose a project and version first';
    errEl.classList.remove('hidden');
    return;
  }
  const btn = document.getElementById('cap-submit');
  btn.disabled = true;
  btn.textContent = 'Generating…';
  try {
    await API.pdfArchive.generate(versionId);
    closeModal();
    toast('PDF added to the Verifications Archive', 'success');
    renderVerificationsArchive(_archiveProjectFilter ? { projectId: _archiveProjectFilter } : {});
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
    btn.disabled = false;
    btn.textContent = 'Generate';
  }
}

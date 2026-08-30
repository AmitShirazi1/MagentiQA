// public/js/pages/tests.js - Version detail, verifications library, execute views

// Status badge for a verification row. Setup-tracked verifications append a
// setup count so a partially-covered verification reads clearly:
//   In Progress 2/3  → 2 of 3 setups executed (rest still pending)
//   Partial 1/3      → all executed, only 1 passed (others failed/blocked)
//   Passed 3/3       → every setup passed
function statusBadgeWithCount(vt) {
  const b = badge(vt.status);
  const c = vt.versionCoverage;
  if (!c || !c.total) return b;
  const inProgress = vt.status === 'IN_PROGRESS';
  const n = inProgress ? c.executed : c.covered;
  const hint = inProgress ? 'setups executed' : 'setups passed';
  return `${b} <span class="text-muted text-sm tabular" title="${n}/${c.total} ${hint}">${n}/${c.total}</span>`;
}

// ── Version-view unit helpers ─────────────────────────────────────────────────
// The version view counts *units*: a standard verification is one unit; each
// setup of a setup-tracked verification is its own unit. These helpers keep the
// hierarchical list, the KPI filters and the counts speaking the same vocabulary
// (PASSED / FAILED / BLOCKED / IN_PROGRESS / NOT_STARTED - no PARTIAL at the unit
// level; PARTIAL survives only as a setup-tracked verification's rolled-up badge).
function unitKey(status) {
  return ['PASSED', 'FAILED', 'BLOCKED', 'IN_PROGRESS', 'NOT_APPLICABLE'].includes(status) ? status : 'NOT_STARTED';
}

// Semantic sort rank for the Status column - parents sort by their rollup
// status and setup rows by their unit status, so a shared numeric scale keeps
// the two vocabularies from interleaving alphabetically.
const STATUS_RANK = {
  NOT_STARTED: 0, IN_PROGRESS: 1, BLOCKED: 2, FAILED: 3,
  PARTIAL: 4, NOT_APPLICABLE: 5, PASSED: 6,
};
function statusRank(status) { return STATUS_RANK[status] ?? 0; }
// A verification's units as sent by the API (fallback: treat as a single unit).
function vtUnits(vt) {
  return Array.isArray(vt.units) && vt.units.length
    ? vt.units : [{ setupId: null, status: vt.status || 'NOT_STARTED' }];
}
// A setup-tracked verification shown as an expandable parent (has ≥1 setup unit).
function vtIsTracked(vt) {
  return vt.test?.type === 'SETUP_TRACKED' && Array.isArray(vt.units) && vt.units.length > 0;
}
function cssEsc(s) { return (window.CSS && CSS.escape) ? CSS.escape(String(s)) : String(s); }
// Debug "Execution time" column: format a duration in ms as a compact, readable
// string (empty when there's no time - execution not started). Not an average -
// the actual time this unit took in this version.
function fmtExecTime(ms) {
  if (ms == null) return '<span class="text-muted">-</span>';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), rs = s % 60;
  if (m < 60) return `${m}m ${String(rs).padStart(2, '0')}s`;
  const h = Math.floor(m / 60), rm = m % 60;
  return `${h}h ${String(rm).padStart(2, '0')}m`;
}
function setupDetailFrom(data) {
  if (!data || typeof data !== 'object') return '';
  // Prefer the descriptive "Setup Details" column; the id column is already shown.
  for (const k of Object.keys(data)) {
    if (/setup\s*details?/i.test(k) && String(data[k] ?? '').trim()) return String(data[k]).trim();
  }
  const vals = Object.values(data).map(v => String(v ?? '').trim()).filter(Boolean);
  return vals[0] || '';
}

// Execute control whose label tracks the status; a setupId deep-links to that setup.
// It opens another page, so it is a link wearing a button's clothes (navLink,
// app.js) - a run can be started in its own tab, leaving this list where it is.
function vdExecBtn(vt, versionId, projectId, status, setupId) {
  const params = { versionTestId: vt.id, versionId, projectId, ...(setupId ? { setupId } : {}) };
  return `<a class="btn-secondary btn-sm" href="${navHref('test-execute', params)}"
    onclick="event.stopPropagation();return navLink(event,'test-execute',${navParams(params)})"
    >${ICONS.play} ${execActionLabel(status)}</a>`;
}
// Verification-level manage actions (reset / unlink) - never per-setup.
function vdManageBtns(vt, versionId, projectId, started) {
  // escJs, not esc: the title lands inside a single-quoted JS argument.
  const title = escJs(vt.test?.title || '');
  return `${started ? `<button class="icon-btn" title="Reset to Not Started (deletes this version's executions)" aria-label="Reset verification to Not Started" onclick="resetVerification('${projectId}','${versionId}','${vt.id}','${title}')">${ICONS.reset}</button>` : ''}
    <button class="icon-btn" title="Unlink from this version" aria-label="Unlink verification from this version" onclick="unlinkVerification('${projectId}','${versionId}','${vt.id}','${title}')">${ICONS.unlink}</button>`;
}

// Table row(s) for one verification: a leaf row for standard tests, or an
// expandable parent + one nested sub-row per setup for setup-tracked tests.
function vdRowsFor(vt, versionId, projectId) {
  const units = vtUnits(vt);
  const tags = (vt.test?.tags || []).slice(0, 3).map(t => `<span class="tag">${esc(t)}</span>`).join(' ');
  const titleLink = `<span class="clickable-title" onclick="openTestContentModal('${vt.id}','${versionId}')">${esc(vt.test?.title || '-')}</span>`;

  // A setup-tracked verification with no setups has no executable units - show a
  // clear warning row (executing it would record a run that never shows anywhere).
  if (vt.test?.type === 'SETUP_TRACKED' && !(vt.units || []).length) {
    return `
      <tr class="vd-top vd-leaf" data-vt="${vt.id}" data-status="NOT_STARTED">
        <td class="mono">${esc(vt.test?.testId || '-')}</td>
        <td class="vd-title" title="${esc(vt.test?.title || '')}">${titleLink}</td>
        <td><div class="vd-actions">
          <button class="btn-secondary btn-sm" onclick="openEditTestModal('${vt.test?.id}')">${ICONS.edit} Add setups</button>
          ${vdManageBtns(vt, versionId, projectId, false)}
        </div></td>
        <td>${tags}</td>
        <td colspan="3"><span class="text-muted text-sm">${ICONS.alert} No setups defined - add setups to make this verification executable</span></td>
      </tr>`;
  }

  if (!vtIsTracked(vt)) {
    const st = units[0].status;
    const started = unitKey(st) !== 'NOT_STARTED';
    return `
      <tr class="vd-top vd-leaf" data-vt="${vt.id}" data-status="${unitKey(st)}">
        <td class="mono">${esc(vt.test?.testId || '-')}</td>
        <td class="vd-title" title="${esc(vt.test?.title || '')}">${titleLink}</td>
        <td><div class="vd-actions">${vdExecBtn(vt, versionId, projectId, st, null)} ${vdManageBtns(vt, versionId, projectId, started)}</div></td>
        <td>${tags}</td>
        <td data-sort="${statusRank(unitKey(st))}">${badge(st)}</td>
        <td class="t-meta" data-sort="${vt.lastExecutedAt || ''}">${relTimeTitled(vt.lastExecutedAt)}</td>
        <td class="t-meta tabular" data-sort="${units[0].execMs ?? -1}">${fmtExecTime(units[0].execMs)}</td>
      </tr>`;
  }

  const statusesAttr = [...new Set(units.map(u => unitKey(u.status)))].join(' ');
  const started = units.some(u => unitKey(u.status) !== 'NOT_STARTED');
  const parent = `
      <tr class="vd-top vd-parent" data-vt="${vt.id}" data-unit-statuses="${statusesAttr}" data-rollup-status="${esc(vt.status || '')}">
        <td class="mono">
          <button class="vd-disclosure" onclick="toggleSetupRows('${vt.id}')" aria-label="Show setups" title="Show setups">${ICONS.chevR}</button>
          ${esc(vt.test?.testId || '-')}
        </td>
        <td class="vd-title" title="${esc(vt.test?.title || '')}">${titleLink}</td>
        <td><div class="vd-actions">${vdExecBtn(vt, versionId, projectId, vt.status, null)} ${vdManageBtns(vt, versionId, projectId, started)}</div></td>
        <td>${tags}</td>
        <td data-sort="${statusRank(vt.status)}">${statusBadgeWithCount(vt)}</td>
        <td class="t-meta" data-sort="${vt.lastExecutedAt || ''}">${relTimeTitled(vt.lastExecutedAt)}</td>
        <td></td>
      </tr>`;
  const kids = units.map(u => {
    const detail = setupDetailFrom(u.setupData);
    return `
      <tr class="vd-setup-row" data-parent="${vt.id}" data-status="${unitKey(u.status)}" style="display:none">
        <td class="mono vd-setup-id">${esc(u.setupId || '-')}</td>
        <td class="vd-setup-detail" title="${esc(detail)}">${detail ? esc(detail) : '<span class="text-muted">-</span>'}</td>
        <td><div class="vd-actions">${vdExecBtn(vt, versionId, projectId, u.status, u.setupId)}</div></td>
        <td>${u.testerName ? `<span class="t-meta">${esc(u.testerName)}</span>` : ''}</td>
        <td data-sort="${statusRank(unitKey(u.status))}">${badge(u.status)}</td>
        <td class="t-meta" data-sort="${u.lastExecutedAt || ''}">${relTimeTitled(u.lastExecutedAt)}</td>
        <td class="t-meta tabular" data-sort="${u.execMs ?? -1}">${fmtExecTime(u.execMs)}</td>
      </tr>`;
  }).join('');
  return parent + kids;
}

// Order verifications by their full tag hierarchy, then alphabetically by title -
// the same rule the PDF report uses. Each tag level is compared in turn, so a
// verification with no deeper tag (e.g. just "services") sorts before ones that
// extend it ("services" › "desktop background"); ties fall back to the title.
function cmpTagsThenTitle(tagsA, titleA, tagsB, titleB) {
  const pa = tagsA || [], pb = tagsB || [];
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = (pa[i] || '').toLowerCase(), y = (pb[i] || '').toLowerCase();
    if (x !== y) return x.localeCompare(y);
  }
  return (titleA || '').localeCompare(titleB || '');
}

// ── Version Detail ────────────────────────────────────────────────────────────
async function renderVersionDetail(params = {}) {
  const { projectId, versionId } = params;
  const el = document.getElementById('page-version-detail');
  el.innerHTML = skeletonPage();

  document.querySelectorAll('.page').forEach(p => { p.classList.remove('active'); p.classList.add('hidden'); });
  el.classList.remove('hidden'); el.classList.add('active');
  // Version detail lives under Projects in the nav
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === 'projects'));

  try {
    const [version, vTests] = await Promise.all([
      API.projects.getVersion(projectId, versionId),
      API.tests.forVersion(versionId),
    ]);

    // Group by primary tag, then general
    const byTag = {};
    for (const vt of vTests) {
      const tags = vt.test?.tags || [];
      const group = tags[0] || 'general';
      if (!byTag[group]) byTag[group] = [];
      byTag[group].push(vt);
    }
    // Within each primary-tag card, order by the full tag hierarchy then title:
    // secondary-tagless verifications first, then each secondary category in turn.
    for (const group of Object.values(byTag)) {
      group.sort((a, b) => cmpTagsThenTitle(a.test?.tags, a.test?.title, b.test?.tags, b.test?.title));
    }

    // A fresh visit starts unfiltered.
    _vdFilter = null;

    // KPI cards double as status filters. They count *units* (each setup on its
    // own), matching the Execution Progress bar exactly - no Partial at unit level.
    const statsHtml = `
      <div class="kpi-grid" id="vd-kpis">
        ${kpiCard('Total', version.testCount,        { filter: true, status: 'ALL',         selected: true })}
        ${kpiCard('Not Started', version.notStarted, { tone: 'neutral', filter: true, status: 'NOT_STARTED' })}
        ${kpiCard('In Progress', version.inProgress, { tone: 'info',    filter: true, status: 'IN_PROGRESS' })}
        ${kpiCard('Blocked', version.blocked || 0,   { tone: 'blocked', filter: true, status: 'BLOCKED' })}
        ${kpiCard('Failed', version.failed,          { tone: 'fail',    filter: true, status: 'FAILED', alert: version.failed > 0 })}
        ${version.na ? kpiCard('N/A', version.na,    { tone: 'neutral', filter: true, status: 'NOT_APPLICABLE' }) : ''}
        ${kpiCard('Passed', version.passed,          { tone: 'pass',    filter: true, status: 'PASSED' })}
      </div>
      <div class="card mb-16">
        <div class="card-header"><span class="card-title">Execution Progress</span></div>
        ${progressOverview(version.unitStats || {})}
      </div>`;

    const testsByTag = Object.entries(byTag).sort(([a], [b]) => a.localeCompare(b)).map(([tag, tests], gi) => {
      const groupUnits = tests.flatMap(vtUnits);
      const groupPassed = groupUnits.filter(u => unitKey(u.status) === 'PASSED').length;
      // Fully-verified categories collapse and colour themselves; the rest open.
      const gtone = groupTerminalTone(tests);
      return `
      <div class="card flush mb-16 test-group" data-terminal="${gtone ? '1' : ''}">
        <div class="card-header collapsible-header${gtone ? '' : ' open'}${gtone ? ' tg-' + gtone : ''}" onclick="toggleTestGroup(this, 'tg-${gi}')">
          <span class="collapsible-arrow">${ICONS.chevR}</span>
          <span class="card-title"><span class="path-crumb">${esc(tag)}</span></span>
          <span class="t-meta ml-auto tabular">${groupPassed}/${groupUnits.length} passed</span>
        </div>
        <div class="table-wrap${gtone ? ' hidden' : ''}" id="tg-${gi}">
          <table class="vd-table">
            <colgroup>
              <col class="vd-col-id">
              <col class="vd-col-title">
              <col class="vd-col-actions">
              <col class="vd-col-tags">
              <col class="vd-col-status">
              <col class="vd-col-lastrun">
              <col class="vd-col-exectime">
            </colgroup>
            <thead><tr>
              ${sortableTH('ID')}
              ${sortableTH('Title')}
              <th>Actions</th>
              <th>Tags</th>
              ${sortableTH('Status')}
              ${sortableTH('Last Run')}
              ${sortableTH('Execution time')}
            </tr></thead>
            <tbody>
              ${tests.map(vt => vdRowsFor(vt, versionId, projectId)).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
    }).join('');

    setPageDetail(version.name);

    el.innerHTML = `
      <div class="page-header">
        <div>
          <div class="breadcrumbs">
            <a href="#/projects" onclick="navigate('projects');return false">Projects</a>
            ${ICONS.chevR}
            <a href="#" onclick="navigate('project-versions',{projectId:'${projectId}'});return false">Versions</a>
            ${ICONS.chevR}
            <span>${esc(version.name)}</span>
          </div>
          <h1 style="display:flex;align-items:center;gap:12px">${esc(version.name)} ${badge(version.status)}</h1>
          <p class="subtitle">${vTests.length} verification${vTests.length === 1 ? '' : 's'}${version.testCount !== vTests.length ? ` · ${version.testCount} execution units (setups counted individually)` : ''} in this version</p>
          <div class="vd-setup-toggle" onclick="toggleTestGroup(this,'vd-setup')">
            <span class="collapsible-arrow">${ICONS.chevR}</span>
            <span>Default Setup</span>
          </div>
          <div class="vd-setup-body hidden" id="vd-setup">${setupTextHtml(version.defaultSetup || '')}</div>
        </div>
        <div class="btn-row">
          ${isVersionFrozen(version) ? '' :
            `<button class="btn-secondary" onclick="openAddTestToVersionModal('${versionId}','${projectId}')">${ICONS.plus} Add Test</button>`}
          <button class="btn-secondary" title="Download the PDF report (results + approvals)" onclick="downloadReportPdf('${versionId}')">${ICONS.download} Download PDF</button>
          <button class="btn-secondary" title="Export the PDF report to Google Drive" onclick="exportReportPdfToDrive('${versionId}', this)">${ICONS.upload} PDF to Drive</button>
          <button class="btn-secondary" title="Export blank verification templates (no results) to Google Drive" onclick="exportTemplatesToDrive('${versionId}', this)">${ICONS.upload} Templates to Drive</button>
          <button class="btn-secondary" onclick="requestVersionApproval('${versionId}', this)">${ICONS.sign} Request approval</button>
          <button class="btn-secondary" onclick="openEditVersionModal('${projectId}','${versionId}')">${ICONS.edit} Edit version</button>
        </div>
      </div>
      <div class="page-body">
        ${statsHtml}
        <div id="vd-filter-note" class="vd-filter-note hidden"></div>
        ${vTests.length === 0
          ? (isVersionFrozen(version)
            ? emptyState('No tests in this version',
                `This version is ${esc(badgeLabel(version.status))} - its verification scope is closed, so nothing can be added to it.`)
            : emptyState('No tests in this version', 'Add tests from the library or import verification files.', {
                action: { label: 'Add Test', onclick: `openAddTestToVersionModal('${versionId}','${projectId}')` },
              }))
          : testsByTag}
      </div>`;

    // Arriving from the main dashboard with a status pre-selected.
    if (params.status && params.status !== 'ALL') filterVersionTests(params.status);
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

// Unlink a verification from this version - drops the link (and its runs in this
// Execute-button label reflects how far along the verification is:
//   Not Started            → Execute
//   In Progress / Blocked  → Continue
//   Passed/Failed/Partial  → Re-execute (a finished run; start a fresh attempt)
function execActionLabel(status) {
  if (status === 'IN_PROGRESS' || status === 'BLOCKED') return 'Continue';
  if (status === 'PASSED' || status === 'FAILED' || status === 'PARTIAL') return 'Re-execute';
  return 'Execute';
}

// Reset a verification to NOT_STARTED, deleting its executions/signatures/evidence
// for this version (a clean slate). Server-gated to ADMIN / QA_ENGINEER.
async function resetVerification(projectId, versionId, vtId, title) {
  const ok = await confirmDialog('Reset verification to Not Started?',
    `This permanently deletes “${title}”’s executions, signatures and uploaded evidence in this version, returning it to Not Started. The verification definition and its other versions are untouched. This cannot be undone. Continue?`,
    { confirmLabel: 'Reset', danger: true });
  if (!ok) return;
  try {
    await API.tests.resetVT(versionId, vtId);
    toast('Verification reset to Not Started', 'info');
    renderVersionDetail({ projectId, versionId });
  } catch (err) { toast(err.message, 'error'); }
}

// version) without touching the verification definition in the library.
async function unlinkVerification(projectId, versionId, vtId, title) {
  const ok = await confirmDialog('Unlink verification from this version?',
    `“${title}” will be removed from this version, along with its executions and signatures in this version. The verification stays in the library and in other versions. Continue?`,
    { confirmLabel: 'Unlink' });
  if (!ok) return;
  try {
    await API.tests.removeFromVersion(versionId, vtId);
    toast('Verification unlinked from this version', 'info');
    renderVersionDetail({ projectId, versionId });
  } catch (err) { toast(err.message, 'error'); }
}

// Request a version-level sign-off (the report approval). Approvers resolve it
// on the Approvals page; the auto-trigger also requests one at 100% coverage.
async function requestVersionApproval(versionId, btn) {
  try {
    await API.requestVersionApproval(versionId);
    toast('Approval requested - awaiting sign-off', 'success');
    if (btn) btn.disabled = true;
  } catch (err) {
    toast(err.message, err.message && /already pending/i.test(err.message) ? 'info' : 'error');
  }
}

function toggleTestGroup(header, bodyId) {
  const body = document.getElementById(bodyId);
  const isOpen = header.classList.toggle('open');
  if (body) body.classList.toggle('hidden', !isOpen);
}

// A tag category is "done" when every verification in it reached a terminal
// verdict (Passed/Failed/Partial - any other status, e.g. Not Started / In
// Progress / Blocked / N/A, keeps it open). Such a category auto-collapses and its
// header takes the colour of its outcome: all-passed → green, all-failed → red,
// anything else (a pass/fail mix, or any Partial) → orange. Returns the tone
// ('pass'|'fail'|'warn') or null when the category isn't fully done.
function groupTerminalTone(tests) {
  const TERMINAL = new Set(['PASSED', 'FAILED', 'PARTIAL']);
  const sts = (tests || []).map(vt => vt.status);
  if (!sts.length || !sts.every(s => TERMINAL.has(s))) return null;
  if (sts.every(s => s === 'PASSED')) return 'pass';
  if (sts.every(s => s === 'FAILED')) return 'fail';
  return 'warn';
}

function setGroupCollapse(group, collapsed) {
  const header = group.querySelector('.collapsible-header');
  const body = group.querySelector('.table-wrap');
  if (header) header.classList.toggle('open', !collapsed);
  if (body) body.classList.toggle('hidden', collapsed);
}

// ── Setup expand/collapse ─────────────────────────────────────────────────────
// Setup-tracked verifications render as a parent row with nested setup sub-rows.
// A sub-row is visible when its parent is expanded and it matches any active
// filter. Parents collapse by default; a status filter auto-expands matches.
function setupChildrenOf(vtId) {
  return document.querySelectorAll(`#page-version-detail tr.vd-setup-row[data-parent="${cssEsc(vtId)}"]`);
}
function showSetupChildren(vtId, open) {
  setupChildrenOf(vtId).forEach(k => {
    // Under a 'PARTIAL' filter the parent matched on its mixed rollup, so show all
    // of its setups (that mix is the point); other filters show only matching setups.
    const match = !_vdFilter || _vdFilter === 'PARTIAL' || k.dataset.status === _vdFilter;
    k.style.display = (open && match) ? '' : 'none';
  });
}
function toggleSetupRows(vtId) {
  const parent = document.querySelector(`#page-version-detail tr.vd-parent[data-vt="${cssEsc(vtId)}"]`);
  if (!parent) return;
  const open = !parent.classList.contains('expanded');
  parent.classList.toggle('expanded', open);
  showSetupChildren(vtId, open);
}

// ── Version dashboard status filter ───────────────────────────────────────────
// Clicking a KPI card filters the grouped verification tables below by unit
// status. A standard verification matches its own status; a setup-tracked one
// matches (and auto-expands, showing only the matching setups) when any of its
// setups is in that status. 'PARTIAL' is special - it has no unit-level card and
// arrives only from the dashboard's "Open in version view": it matches a
// setup-tracked verification whose rolled-up status is PARTIAL (mixed setup
// results) and reveals all of its setups. 'ALL' (Total) clears; re-clicking the
// active filter clears.
let _vdFilter = null;

// Friendly labels for filters that light no KPI card (so the filter note reads well).
const VD_FILTER_LABELS = { PARTIAL: 'partially passed' };

function filterVersionTests(status) {
  _vdFilter = (status === 'ALL' || status === _vdFilter) ? null : status;

  // Highlight the matching KPI card (Total when cleared). Track whether anything
  // matched: PARTIAL has no card, so we surface a filter note instead.
  let cardMatched = false;
  document.querySelectorAll('#vd-kpis .kpi-card').forEach(c => {
    const on = _vdFilter ? c.dataset.status === _vdFilter : c.dataset.status === 'ALL';
    if (on) cardMatched = true;
    c.classList.toggle('selected', on);
  });

  const page = document.getElementById('page-version-detail');
  if (!page) return;
  page.querySelectorAll('tr.vd-top').forEach(top => {
    if (top.classList.contains('vd-parent')) {
      const show = !_vdFilter || (_vdFilter === 'PARTIAL'
        ? top.dataset.rollupStatus === 'PARTIAL'
        : (top.dataset.unitStatuses || '').split(' ').filter(Boolean).includes(_vdFilter));
      top.style.display = show ? '' : 'none';
      const open = show && !!_vdFilter;   // auto-expand to reveal the matching setups
      top.classList.toggle('expanded', open);
      showSetupChildren(top.dataset.vt, open);
    } else {
      top.style.display = (!_vdFilter || top.dataset.status === _vdFilter) ? '' : 'none';
    }
  });

  // A filter that lit no card (PARTIAL) would otherwise look like an unexplained
  // subset - show a note naming it, with a one-click way back to the full list.
  const note = document.getElementById('vd-filter-note');
  if (note) {
    if (_vdFilter && !cardMatched) {
      note.innerHTML = `Showing <strong>${esc(VD_FILTER_LABELS[_vdFilter] || _vdFilter.toLowerCase())}</strong> verifications. <a href="#" onclick="filterVersionTests('ALL');return false">Clear filter</a>`;
      note.classList.remove('hidden');
    } else {
      note.classList.add('hidden');
      note.innerHTML = '';
    }
  }
  // Hide tag groups left with no matching verification under the active filter
  // (check top-level rows - parents have no data-status of their own). For the
  // groups that do have matches: while a filter is active, expand them so the
  // matching rows are actually visible (even auto-collapsed "done" categories);
  // when the filter is cleared, restore the default state (done categories
  // re-collapse, the rest stay open).
  page.querySelectorAll('.test-group').forEach(g => {
    const anyVisible = [...g.querySelectorAll('tr.vd-top')]
      .some(tr => tr.style.display !== 'none');
    g.style.display = anyVisible ? '' : 'none';
    if (anyVisible) setGroupCollapse(g, _vdFilter ? false : g.dataset.terminal === '1');
  });
}

// Show full content of a test (usable for passed tests and for "View")
async function openTestContentModal(vtId, versionId) {
  try {
    const vTests = await API.tests.forVersion(versionId);
    const vt = vTests.find(v => v.id === vtId);
    if (!vt) { toast('Test not found', 'error'); return; }
    const test = vt.test;
    const execs = await API.executions.list(vtId);
    const lastExec = execs[0];

    let stepResultMap = {};
    if (lastExec) {
      const full = await API.executions.get(lastExec.id);
      for (const sr of full.stepResults || []) stepResultMap[sr.stepId] = sr;
    }

    const metaFields = [
      ['Configuration', test?.configuration],
      ['Files', test?.files],
      ['Pre conditions', test?.preconditions],
      ['Notes', test?.notes],
    ].filter(([, v]) => v).map(([k, v]) => `
      <div class="field-group">
        <label>${k}</label>
        <div class="text-sm text-secondary" style="padding:2px 0;line-height:1.55;white-space:pre-wrap">${esc(v)}</div>
      </div>`).join('');

    const stepsHtml = (test?.steps || []).map((s, i) => {
      const sr = stepResultMap[s.id] || {};
      const res = sr.result || '-';
      return `<tr>
        <td class="mono">${s.order || i + 1}</td>
        <td>${esc(s.action)}</td>
        <td class="text-secondary">${esc(s.expectedResult || '-')}</td>
        <td>${res === '-' ? '<span class="text-muted">-</span>' : badge(res)}</td>
        <td class="text-secondary">${esc(sr.actual || '-')}</td>
      </tr>`;
    }).join('');

    openModal(`${test?.testId} - ${test?.title}`, `
      ${test?.description ? `<p class="text-secondary" style="margin:0 0 14px;line-height:1.55;white-space:pre-wrap">${esc(test.description)}</p>` : ''}
      <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap;align-items:center">
        ${badge(vt.status)}
        ${(test?.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}
        ${lastExec ? `<span class="t-meta">Step results from the latest run${lastExec.setupId ? ` (setup <span class="mono">${esc(lastExec.setupId)}</span>)` : ''} · ${relTimeTitled(lastExec.executedAt)}</span>` : ''}
        ${lastExec?.evidenceCount ? `<a href="#" class="t-meta" onclick="openEvidenceList('${lastExec.id}');return false">${ICONS.download} ${lastExec.evidenceCount} evidence file${lastExec.evidenceCount === 1 ? '' : 's'}</a>` : ''}
      </div>
      ${metaFields}
      ${test?.type === 'SETUP_TRACKED' ? `
        <div class="divider"></div>
        <h4 class="h-card" style="margin-bottom:10px">Setups</h4>
        ${setupMatrixHtml(test)}` : ''}
      ${test?.steps?.length ? `
        <div class="divider"></div>
        <h4 class="h-card" style="margin-bottom:10px">Steps</h4>
        <div style="overflow-x:auto;max-height:320px;overflow-y:auto;border:1px solid var(--border-subtle);border-radius:var(--radius)">
          <table class="steps-table">
            <thead><tr><th>#</th><th>Action</th><th>Expected Result</th><th>Result</th><th>Actual / Note</th></tr></thead>
            <tbody>${stepsHtml}</tbody>
          </table>
        </div>` : ''}
      <div class="modal-footer">
        <button class="btn-secondary" onclick="closeModal()">Close</button>
      </div>`);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openEditVersionModal(projectId, versionId) {
  const v = await API.projects.getVersion(projectId, versionId);
  const labels = VERSION_STATE_LABELS;
  openModal('Edit Version', `
    <div class="field-group">
      <label for="vs-name">Version Name</label>
      <input type="text" id="vs-name" value="${esc(v.name)}">
    </div>
    <div class="field-group">
      <label for="vs-status">Status</label>
      <select id="vs-status">
        ${Object.entries(labels).map(([s, l]) =>
          `<option value="${s}" ${s === v.status ? 'selected' : ''}>${l}</option>`).join('')}
      </select>
    </div>
    <div class="field-group">
      <label for="vs-setup">Default Setup <span class="label-hint">shown on the opening page of the verification report; new versions inherit it from the previous version</span></label>
      <textarea id="vs-setup" rows="12">${esc(v.defaultSetup || '')}</textarea>
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="saveVersion('${projectId}','${versionId}')">Save Changes</button>
    </div>`);
}

async function saveVersion(projectId, versionId) {
  const name = document.getElementById('vs-name').value.trim();
  const status = document.getElementById('vs-status').value;
  const defaultSetup = document.getElementById('vs-setup').value;
  if (!name) { toast('Version name required', 'error'); return; }
  try {
    await API.projects.updateVersion(projectId, versionId, { name, status, defaultSetup });
    closeModal();
    toast('Version updated', 'success');
    // Stay where the edit was launched from: the project's version list or the
    // version detail page.
    if (currentPage === 'project-versions') openProjectVersions(projectId);
    else navigate('version-detail', { projectId, versionId });
  } catch (err) { toast(err.message, 'error'); }
}

async function openAddTestToVersionModal(versionId, projectId) {
  // The button is hidden on a closed (Verified / Released / Obsolete) version, but
  // the empty state and the URL can still reach this - say why instead of opening
  // a picker whose every choice the server would refuse.
  const version = await API.projects.getVersion(projectId, versionId).catch(() => null);
  if (isVersionFrozen(version)) {
    toast(`${version.name} is ${badgeLabel(version.status)} - its verification scope is closed. `
      + 'Add verifications to a Draft or In Verification version.', 'error');
    return;
  }
  const tests = await API.tests.list();
  const linked = await API.tests.forVersion(versionId);
  const linkedIds = linked.map(vt => vt.testDefId);
  const available = tests.filter(t => !linkedIds.includes(t.id));

  openModal('Add Test to Version', `
    <div class="field-group">
      <label for="add-test-filter">Search</label>
      <input type="text" id="add-test-filter" placeholder="Filter by title, ID or path…" oninput="filterAddTestList()">
    </div>
    <div class="field-group">
      <label for="add-test-select">Select Test</label>
      <select id="add-test-select" size="8" style="height:220px">
        ${available.map(t => `<option value="${t.id}" data-text="${esc((t.testId + ' ' + t.title + ' ' + (t.path || '')).toLowerCase())}">[${esc(t.testId)}] ${esc(t.title)} - ${esc(t.path)}</option>`).join('')}
      </select>
    </div>
    ${available.length === 0 ? '<p class="text-muted text-sm">All tests are already in this version.</p>' : ''}
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="addTestToVersion('${versionId}','${projectId}')">Add to Version</button>
    </div>`);
}

function filterAddTestList() {
  const q = document.getElementById('add-test-filter').value.trim().toLowerCase();
  document.querySelectorAll('#add-test-select option').forEach(o => {
    o.hidden = q && !(o.dataset.text || '').includes(q);
  });
}

async function addTestToVersion(versionId, projectId) {
  const sel = document.getElementById('add-test-select');
  const testDefId = sel?.value;
  if (!testDefId) { toast('Select a test', 'error'); return; }
  // Read the title from the definition rather than parsing it back out of the
  // option label (titles may themselves contain " - ").
  const picked = await API.tests.get(testDefId).catch(() => null);
  if (picked?.title && !await confirmSameTitleInVersion(versionId, picked.title, 'This version')) return;
  try {
    await API.tests.addToVersion(versionId, { testDefId });
    closeModal();
    toast('Test added', 'success');
    navigate('version-detail', { projectId, versionId });
  } catch (err) { toast(err.message, 'error'); }
}

// Re-render whichever verification list is currently visible (the library or
// the Setup Trackers page), so edits made from a shared modal stay in sync.
function afterTestMutation() {
  if (document.getElementById('page-trackers')?.classList.contains('active')) {
    if (typeof renderTrackers === 'function') return renderTrackers();
  }
  renderTests(currentTestLibraryFilter());
}

// ── Verifications Library: view state ────────────────────────────────────────
// The library filters and sorts entirely in the browser over one fetch of the
// full definition list (the endpoint is unpaged, and the page already loaded all
// of it). That keeps the active sort alive while filtering - a server round trip
// per keystroke used to re-render the table and silently drop it - and lets the
// whole view be described by the URL.
let _testLibAll = [];        // every definition, unfiltered: the option sets and
                             // the "N of M" count are derived from this
let _testLibFilters = {};    // see TEST_LIB_FILTERS
let _testLibSort = null;     // { col, dir } or null = the default tag order

const TEST_LIB_FILTERS = ['search', 'path', 'testId', 'title', 'type', 'tag', 'project', 'version', 'steps'];

// One sort key per column. Values are compared numerically when both are
// numbers, otherwise as natural-order text.
const TEST_LIB_SORTERS = {
  testId:   t => t.testId || '',
  title:    t => t.title || '',
  type:     t => (t.type === 'SETUP_TRACKED' ? 'Setup-tracked' : 'Standard'),
  tags:     t => (t.tags || []).join(', '),            // all tags, not just the rendered ones
  project:  t => [...new Set((t.links || []).map(l => l.projectName))].sort().join(', '),
  versions: t => [...new Set((t.links || []).map(l => l.versionName))].join(', '),
  steps:    t => (t.steps || []).length,
};

// The view state as URL params - fed back into renderTests() after an edit or
// delete (which re-renders the whole page) and into the address bar, so a
// filtered, sorted view survives a reload and can be shared as a link.
function currentTestLibraryFilter() {
  const out = {};
  for (const k of TEST_LIB_FILTERS) if (_testLibFilters[k]) out[k] = _testLibFilters[k];
  if (_testLibSort) { out.sort = _testLibSort.col; out.dir = _testLibSort.dir; }
  return out;
}

function testLibHasFilters() {
  return TEST_LIB_FILTERS.some(k => _testLibFilters[k]);
}

// Read the toolbar + per-column controls. When they aren't on screen (a mutation
// made from another page) the last known state stands.
function readTestLibFilters() {
  if (!document.getElementById('test-search')) return _testLibFilters;
  const v = id => (document.getElementById(id)?.value || '').trim();
  return {
    search: v('test-search'), path: v('test-path-filter'),
    testId: v('cf-testId'),   title: v('cf-title'),   type:    v('cf-type'),
    tag:    v('cf-tag'),      project: v('cf-project'), version: v('cf-version'),
    steps:  v('cf-steps'),
  };
}

/** Step-count filter: "3", "=3", ">3", ">=3", "<3", "<=3". */
function matchesStepCount(n, expr) {
  const m = expr.match(/^(>=|<=|>|<|=)?\s*(\d+)$/);
  if (!m) return true;    // not a count expression yet - don't hide everything
  const val = Number(m[2]);
  switch (m[1]) {
    case '>':  return n > val;
    case '<':  return n < val;
    case '>=': return n >= val;
    case '<=': return n <= val;
    default:   return n === val;
  }
}

function testLibMatches(t, f) {
  const has = (val, q) => (val || '').toLowerCase().includes(q.toLowerCase());
  if (f.search && !(has(t.testId, f.search) || has(t.title, f.search) || has(t.description, f.search))) return false;
  if (f.path    && !(t.path || '').startsWith(f.path)) return false;
  if (f.testId  && !has(t.testId, f.testId)) return false;
  if (f.title   && !(has(t.title, f.title) || has(t.description, f.title))) return false;
  if (f.type    && (t.type || 'STANDARD') !== f.type) return false;
  if (f.tag     && !(t.tags || []).includes(f.tag)) return false;
  if (f.project && !(t.links || []).some(l => l.projectId === f.project)) return false;
  if (f.version && !(t.links || []).some(l => l.versionId === f.version)) return false;
  if (f.steps   && !matchesStepCount((t.steps || []).length, f.steps)) return false;
  return true;
}

function sortTestLibRows(rows) {
  if (!_testLibSort) {
    // Default order: by full tag hierarchy then alphabetical by title (untagged
    // last) - the same order the page has always opened in.
    rows.sort((a, b) => {
      const ta = a.tags || [], tb = b.tags || [];
      if (!ta.length !== !tb.length) return ta.length ? -1 : 1;
      return cmpTagsThenTitle(ta, a.title, tb, b.title);
    });
    return;
  }
  const key = TEST_LIB_SORTERS[_testLibSort.col];
  const sign = _testLibSort.dir === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
    const va = key(a), vb = key(b);
    const cmp = (typeof va === 'number' && typeof vb === 'number')
      ? va - vb
      : String(va).localeCompare(String(vb), undefined, { numeric: true, sensitivity: 'base' });
    return sign * cmp;
  });
}

// asc → desc → back to the default order, so a sort can always be undone.
function sortTestLibrary(col) {
  if (!TEST_LIB_SORTERS[col]) return;
  if (_testLibSort?.col !== col)        _testLibSort = { col, dir: 'asc' };
  else if (_testLibSort.dir === 'asc')  _testLibSort = { col, dir: 'desc' };
  else                                  _testLibSort = null;
  applyTestLibraryView();
}

function clearTestLibraryFilters() {
  for (const k of TEST_LIB_FILTERS) _testLibFilters[k] = '';
  ['test-search', 'test-path-filter', 'cf-testId', 'cf-title', 'cf-type', 'cf-tag', 'cf-project', 'cf-version', 'cf-steps']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  applyTestLibraryView();
}

// ── Verifications Library ─────────────────────────────────────────────────────
async function renderTests(params = {}) {
  const el = document.getElementById('page-tests');
  el.innerHTML = skeletonPage();

  try {
    _testLibAll = await API.tests.list();

    _testLibFilters = {};
    for (const k of TEST_LIB_FILTERS) _testLibFilters[k] = params[k] || '';
    // Links used to be one combined 'p:<id>' / 'v:<id>' filter - keep older
    // links and bookmarks working by mapping them onto the two column filters.
    if (params.link?.startsWith('p:')) _testLibFilters.project = params.link.slice(2);
    if (params.link?.startsWith('v:')) _testLibFilters.version = params.link.slice(2);
    _testLibSort = TEST_LIB_SORTERS[params.sort]
      ? { col: params.sort, dir: params.dir === 'desc' ? 'desc' : 'asc' }
      : null;

    el.innerHTML = `
      <div class="page-header">
        <div><h1>Verifications Library</h1><p class="subtitle" id="test-lib-count"></p></div>
        <button class="btn-primary" onclick="openNewTestModal()">${ICONS.plus} New Verification</button>
      </div>
      <div class="toolbar">
        <div class="search-bar">
          ${ICONS.search}
          <input type="text" id="test-search" placeholder="Search verifications…" value="${esc(_testLibFilters.search)}" oninput="debounceFilterTests()">
        </div>
        <select id="test-path-filter" onchange="applyTestLibraryView()" style="max-width:220px;width:auto">
          <option value="">All paths</option>
          ${[...new Set(_testLibAll.map(t => t.path).filter(Boolean))].sort().map(p =>
            `<option value="${esc(p)}" ${p === _testLibFilters.path ? 'selected' : ''}>${esc(p)}</option>`).join('')}
        </select>
        <button class="btn-ghost hidden" id="test-clear-filters" onclick="clearTestLibraryFilters()">${ICONS.reset} Clear filters</button>
        <button class="btn-ghost ml-auto" onclick="window.open(API.exportTests(),'_blank')">${ICONS.download} Export JSON</button>
      </div>
      <div class="bulk-bar hidden" id="vt-bulkbar">
        <span class="bulk-count"><b id="vt-sel-count">0</b> selected</span>
        <div class="btn-row" style="margin-left:auto">
          <button class="btn-secondary btn-sm" id="vt-compare-btn" onclick="compareSelected(event)"
                  onauxclick="compareSelected(event)">${ICONS.compare} Compare</button>
          <button class="btn-secondary btn-sm" onclick="openBulkAddToVersion()">${ICONS.plus} Add to version</button>
          <button class="btn-secondary btn-sm" onclick="openBulkRemoveFromVersion()">Remove from version</button>
          <button class="btn-danger btn-sm" onclick="bulkDeleteTests()">${ICONS.trash} Delete</button>
          <button class="btn-ghost btn-sm" onclick="clearVerifSelection()">Clear</button>
        </div>
      </div>
      <div class="page-body">
        <div id="test-library-table"></div>
      </div>`;

    applyTestLibraryView({ rebuild: true });
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

// Links of the rows currently on screen (test id → links), so the bulk actions
// can tell which project the selection belongs to without re-fetching.
let _testLinkIndex = new Map();

/** Sortable header for a library column, painted with the active direction. */
function libTH(label, col, attrs = '') {
  return sortableTH(label, {
    onclick: `sortTestLibrary('${col}')`,
    dir: _testLibSort?.col === col ? _testLibSort.dir : null,
    attrs: `data-col="${col}" ${attrs}`,
  });
}

function libTextFilter(id, value, placeholder) {
  return `<input type="text" class="col-filter" id="${id}" value="${esc(value)}"
    placeholder="${esc(placeholder)}" aria-label="Filter by ${esc(placeholder)}" oninput="debounceFilterTests()">`;
}

function libSelectFilter(id, value, allLabel, optionsHtml) {
  return `<select class="col-filter" id="${id}" onchange="applyTestLibraryView()" aria-label="${esc(allLabel)}">
    <option value="">${esc(allLabel)}</option>${optionsHtml}</select>`;
}

// Filter option sets, always derived from the full definition list so the
// choices stay put while filtering, and only values that actually occur are
// offered. No extra requests - the links come with each definition.
function libProjectIndex() {
  const projects = new Map();
  for (const t of _testLibAll) {
    for (const l of t.links || []) {
      if (!projects.has(l.projectId)) projects.set(l.projectId, { name: l.projectName, versions: new Map() });
      projects.get(l.projectId).versions.set(l.versionId, l.versionName);
    }
  }
  return [...projects.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
}

function libTagOptions(selected) {
  const tags = [...new Set(_testLibAll.flatMap(t => t.tags || []))].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }));
  return tags.map(tag =>
    `<option value="${esc(tag)}"${tag === selected ? ' selected' : ''}>${esc(tag)}</option>`).join('');
}

function libProjectOptions(selected) {
  return libProjectIndex().map(([pid, p]) =>
    `<option value="${esc(pid)}"${pid === selected ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
}

function libVersionOptions(selected) {
  return libProjectIndex().map(([, p]) => `
    <optgroup label="${esc(p.name)}">
      ${[...p.versions].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }))
        .map(([vid, name]) => `<option value="${esc(vid)}"${vid === selected ? ' selected' : ''}>${esc(name)}</option>`).join('')}
    </optgroup>`).join('');
}

function renderTestTable(tests) {
  // Empty because nothing exists yet vs. empty because of the filters: only the
  // former replaces the table, so the filter controls never vanish under the
  // user (that would leave no way to widen the filter again).
  if (!_testLibAll.length) return emptyState('No verifications found', 'Import verification files or create definitions manually.', {
    action: { label: 'New Verification', onclick: 'openNewTestModal()' },
  });
  const f = _testLibFilters;
  return `
    <div class="card flush">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:34px"><input type="checkbox" id="vt-check-all" title="Select all" onclick="toggleAllVerifs(this)"></th>
              ${libTH('Test ID', 'testId')}
              ${libTH('Title', 'title')}
              <th style="width:142px">Actions</th>
              ${libTH('Type', 'type')}
              ${libTH('Tags', 'tags')}
              ${libTH('Project', 'project')}
              ${libTH('Versions', 'versions', 'style="width:180px"')}
              ${libTH('Steps', 'steps')}
            </tr>
            <tr class="filter-row">
              <th></th>
              <th>${libTextFilter('cf-testId', f.testId, 'ID')}</th>
              <th>${libTextFilter('cf-title', f.title, 'Title or description')}</th>
              <th></th>
              <th>${libSelectFilter('cf-type', f.type, 'All types', `
                <option value="STANDARD"${f.type === 'STANDARD' ? ' selected' : ''}>Standard</option>
                <option value="SETUP_TRACKED"${f.type === 'SETUP_TRACKED' ? ' selected' : ''}>Setup-tracked</option>`)}</th>
              <th>${libSelectFilter('cf-tag', f.tag, 'All tags', libTagOptions(f.tag))}</th>
              <th>${libSelectFilter('cf-project', f.project, 'All projects', libProjectOptions(f.project))}</th>
              <th>${libSelectFilter('cf-version', f.version, 'All versions', libVersionOptions(f.version))}</th>
              <th>${libTextFilter('cf-steps', f.steps, 'e.g. >3')}</th>
            </tr>
          </thead>
          <tbody>${testLibRowsHtml(tests)}</tbody>
        </table>
      </div>
    </div>`;
}

function testLibRowsHtml(tests) {
  _testLinkIndex = new Map(tests.map(t => [t.id, t.links || []]));
  if (!tests.length) return `<tr><td colspan="9" class="table-empty-cell">No verifications match these filters</td></tr>`;
  return tests.map(t => `
    <tr>
      <td><input type="checkbox" class="vt-check" value="${t.id}" onclick="onVerifSelect()"></td>
      <td class="mono">${esc(t.testId)}</td>
      <td>
        <div class="clickable-title" onclick="openEditTestModal('${t.id}')">${esc(t.title)}</div>
        ${t.description ? `<div class="text-muted text-sm" style="margin-top:2px">${esc(trunc(t.description))}</div>` : ''}
      </td>
      <td>
        <div style="display:flex;gap:2px;flex-wrap:nowrap">
          <button class="icon-btn" title="Edit" aria-label="Edit verification" onclick="openEditTestModal('${t.id}')">${ICONS.edit}</button>
          <button class="icon-btn" title="Duplicate" aria-label="Duplicate verification" onclick="openDuplicateTestModal('${t.id}')">${ICONS.copy}</button>
          <button class="icon-btn" title="Compare with…" aria-label="Compare with another verification" onclick="openCompareWithModal('${t.id}')">${ICONS.compare}</button>
          <button class="icon-btn" title="Delete" aria-label="Delete verification" style="color:var(--fail)" onclick="deleteTest('${t.id}')">${ICONS.trash}</button>
        </div>
      </td>
      <td>${t.type === 'SETUP_TRACKED'
        ? `<span class="tag">Setup-tracked</span> <span class="text-muted text-sm tabular">${(t.setupCoverage?.passed || 0)}/${(t.setupCoverage?.total || 0)}</span>`
        : '<span class="text-muted text-sm">Standard</span>'}</td>
      <td>${(t.tags || []).slice(0, 4).map(tag => `<span class="tag">${esc(tag)}</span>`).join(' ')}</td>
      <td style="white-space:normal">${linkedProjectCell(t.links)}</td>
      <td style="white-space:normal">${linkedVersionsCell(t.links)}</td>
      <td class="tabular">${(t.steps || []).length}</td>
    </tr>`).join('');
}

let _testFilterTimer = null;
function debounceFilterTests() {
  clearTimeout(_testFilterTimer);
  _testFilterTimer = setTimeout(applyTestLibraryView, 250);
}

// Filter + sort + repaint. Only the row bodies are replaced: re-rendering the
// header would throw away the filter control the user is typing in.
function applyTestLibraryView({ rebuild = false } = {}) {
  const target = document.getElementById('test-library-table');
  if (!target) return;

  // On a rebuild the state was just set from the URL params and the per-column
  // controls don't exist yet - reading them would wipe a deep-linked filter.
  if (!rebuild) _testLibFilters = readTestLibFilters();
  const rows = _testLibAll.filter(t => testLibMatches(t, _testLibFilters));
  sortTestLibRows(rows);

  const table = target.querySelector('table');
  if (rebuild || !table) {
    target.innerHTML = renderTestTable(rows);
  } else {
    table.querySelector('tbody').innerHTML = testLibRowsHtml(rows);
    paintTestLibHeaders(table);
  }

  onVerifSelect();   // the selection resets with the rows - refresh the bulk bar

  const count = document.getElementById('test-lib-count');
  if (count) {
    count.textContent = testLibHasFilters()
      ? `${rows.length} of ${_testLibAll.length} verification definition${_testLibAll.length === 1 ? '' : 's'}`
      : `${_testLibAll.length} verification definition${_testLibAll.length === 1 ? '' : 's'}`;
  }
  document.getElementById('test-clear-filters')?.classList.toggle('hidden', !testLibHasFilters());
  document.querySelectorAll('#test-library-table .col-filter')
    .forEach(el => el.classList.toggle('filled', !!el.value));

  if (currentPage === 'tests') syncUrlParams(currentTestLibraryFilter());
}

/** Paint the sorted column's arrow after a body-only re-render. */
function paintTestLibHeaders(table) {
  table.querySelectorAll('th.sortable[data-col]').forEach(th => {
    const active = _testLibSort?.col === th.dataset.col;
    th.classList.toggle('sorted', !!active);
    if (active) th.dataset.dir = _testLibSort.dir; else delete th.dataset.dir;
    const arrow = th.querySelector('.sort-arrow');
    if (arrow) arrow.textContent = active && _testLibSort.dir === 'desc' ? '▼' : '▲';
  });
}

// ── Bulk operations (Verifications library) ──────────────────────────────────
function selectedTestIds() {
  return [...document.querySelectorAll('#test-library-table .vt-check:checked')].map(c => c.value);
}

// Reflect the current selection in the bulk bar + the select-all checkbox state.
function onVerifSelect() {
  const ids   = selectedTestIds();
  const boxes = document.querySelectorAll('#test-library-table .vt-check');
  const bar   = document.getElementById('vt-bulkbar');
  const count = document.getElementById('vt-sel-count');
  if (count) count.textContent = ids.length;
  if (bar)   bar.classList.toggle('hidden', ids.length === 0);
  const all = document.getElementById('vt-check-all');
  if (all) {
    all.checked = boxes.length > 0 && ids.length === boxes.length;
    all.indeterminate = ids.length > 0 && ids.length < boxes.length;
  }
  // Comparing is a two-sided screen, so it needs exactly two. The button stays
  // visible and explains itself on hover rather than vanishing (the same
  // soft-disabled treatment the Create button uses).
  const cmpBtn = document.getElementById('vt-compare-btn');
  if (cmpBtn) {
    cmpBtn.classList.toggle('is-disabled', ids.length !== 2);
    cmpBtn.title = ids.length === 2
      ? 'Compare these two verifications side by side'
      : `Select exactly two verifications to compare (${ids.length} selected)`;
  }
}

/**
 * Bulk-bar action: open the two selected verifications side by side. Which two is
 * decided by the ticks on screen, so this cannot carry an href - but a modified
 * click still opens the comparison in its own tab (navGo, app.js), keeping the
 * selection here intact.
 */
function compareSelected(e) {
  const ids = selectedTestIds();
  if (ids.length !== 2) {
    toast(`Select exactly two verifications to compare - ${ids.length} selected`, 'error');
    return;
  }
  const params = { left: ids[0], right: ids[1] };
  if (e && e.type === 'auxclick') return navAux(e, 'compare', params);
  navGo(e, 'compare', params);
}

/**
 * Row action: compare this verification against one picked from the library.
 * Same shape as the "add a test to a version" picker - a filterable list rather
 * than a dropdown, because the catalogue runs to hundreds of entries.
 */
function openCompareWithModal(testId) {
  const all = [..._testLibAll || []].filter(t => t.id !== testId);
  const self = (_testLibAll || []).find(t => t.id === testId);
  openModal(`Compare ${self ? self.testId : 'verification'} with…`, `
    <p class="text-muted text-sm" style="margin-bottom:10px">
      Pick the verification to line up against <b>${esc(self ? `${self.testId} · ${self.title}` : '')}</b>.</p>
    <div class="field-group">
      <input type="text" id="cw-filter" placeholder="Filter by ID, title or tag…" oninput="filterCompareWithList()">
      <select id="cw-target" size="8"></select>
    </div>
    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="compareWithGo('${testId}')">${ICONS.compare} Compare</button>
    </div>`, { onOpen: () => { _compareWithPool = all; filterCompareWithList(); } });
}

let _compareWithPool = [];

function filterCompareWithList() {
  const sel = document.getElementById('cw-target');
  if (!sel) return;
  const q = (document.getElementById('cw-filter')?.value || '').toLowerCase().trim();
  const keep = _compareWithPool.filter(t => !q
    || (t.testId || '').toLowerCase().includes(q)
    || (t.title || '').toLowerCase().includes(q)
    || (t.tags || []).some(tag => tag.toLowerCase().includes(q)));
  sel.innerHTML = keep.map(t => `<option value="${esc(t.id)}">${esc(t.testId)} · ${esc(t.title)}</option>`).join('')
    || '<option disabled>No verification matches</option>';
}

function compareWithGo(testId) {
  const other = document.getElementById('cw-target')?.value || '';
  if (!other) { toast('Pick a verification to compare against', 'error'); return; }
  closeModal();
  navigate('compare', { left: testId, right: other });
}

function toggleAllVerifs(cb) {
  document.querySelectorAll('#test-library-table .vt-check').forEach(c => { c.checked = cb.checked; });
  onVerifSelect();
}

function clearVerifSelection() {
  document.querySelectorAll('#test-library-table .vt-check').forEach(c => { c.checked = false; });
  onVerifSelect();
}

async function bulkDeleteTests() {
  const ids = selectedTestIds();
  if (!ids.length) return;
  const ok = await confirmDialog('Delete verifications?',
    `Permanently delete ${ids.length} verification${ids.length === 1 ? '' : 's'} and their definitions (and unlink them from every version)? This cannot be undone.`,
    { confirmLabel: 'Delete' });
  if (!ok) return;
  let done = 0, fail = 0;
  for (const id of ids) { try { await API.tests.delete(id); done++; } catch { fail++; } }
  toast(`Deleted ${done} verification${done === 1 ? '' : 's'}${fail ? `, ${fail} failed` : ''}`, fail ? 'info' : 'success');
  renderTests(currentTestLibraryFilter());
}

const openBulkAddToVersion      = () => openBulkVersionModal('add');
const openBulkRemoveFromVersion = () => openBulkVersionModal('remove');

/** The distinct projects the selected verifications already belong to. */
function selectionProjects(ids) {
  const owners = new Map();
  for (const id of ids) {
    for (const l of _testLinkIndex.get(id) || []) owners.set(l.projectId, l.projectName);
  }
  return owners;
}

// Version picker (grouped by project) for bulk link / unlink. A verification
// belongs to one project, so the picker only offers the project the selection is
// already in - a selection spanning two projects can't be linked in one go.
// In 'add' mode frozen versions are left out (their scope is closed); in 'remove'
// mode they stay, since unlinking is how a mis-placed link is undone.
async function openBulkVersionModal(mode) {
  const ids = selectedTestIds();
  if (!ids.length) { toast('Select verifications first', 'error'); return; }
  const owners = selectionProjects(ids);
  if (owners.size > 1) {
    const verb = mode === 'add' ? 'link' : 'unlink';
    openModal(mode === 'add' ? 'Add to version' : 'Remove from version', `
      <div class="form-error" style="margin-bottom:12px">${ICONS.alert} The selection spans ${owners.size} projects:
        ${[...owners.values()].map(n => `<b>${esc(n)}</b>`).join(', ')}.</div>
      <p class="text-sm text-secondary">A verification can only be linked to versions of one project, so ${verb}
        one project's verifications at a time. Narrow the selection - the <b>All projects</b> filter in the toolbar
        makes that easy.</p>
      <div class="modal-footer"><button class="btn-secondary" onclick="closeModal()">Close</button></div>`);
    return;
  }
  try {
    let projects = await API.projects.list();
    const [ownerId] = [...owners.keys()];
    if (ownerId) projects = projects.filter(p => p.id === ownerId);
    let groups = '';
    for (const p of projects) {
      const all = await API.projects.versions(p.id);
      const versions = mode === 'add' ? openVersions(all) : all;
      if (!versions.length) continue;
      groups += `<optgroup label="${esc(p.name)}">` +
        versions.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('') +
        `</optgroup>`;
    }
    const verb = mode === 'add' ? 'Add to version' : 'Remove from version';
    openModal(verb, `
      <p class="text-sm text-secondary" style="margin-bottom:12px">${ids.length} verification${ids.length === 1 ? '' : 's'} selected.
        ${ownerId ? `They belong to <b>${esc(owners.get(ownerId))}</b>${mode === 'add' ? ' - only its versions can be linked' : ''}.`
                  : (mode === 'add' ? "They aren't linked to any project yet - the version you pick decides which project they join." : '')}</p>
      <div class="field-group">
        <label for="bulk-version">Version <span class="label-hint">grouped by project</span></label>
        <select id="bulk-version">${groups ||
          `<option value="">${mode === 'add' ? 'No open versions available' : 'No versions available'}</option>`}</select>
      </div>
      <div class="modal-footer">
        <button class="btn-secondary" onclick="closeModal()">Cancel</button>
        <button class="${mode === 'add' ? 'btn-primary' : 'btn-danger'}" onclick="submitBulkVersion('${mode}')">${verb}</button>
      </div>`);
  } catch (err) { toast(err.message, 'error'); }
}

async function submitBulkVersion(mode) {
  const vid = document.getElementById('bulk-version')?.value;
  const ids = selectedTestIds();
  if (!vid || !ids.length) { closeModal(); return; }
  try {
    const linked = await API.tests.forVersion(vid);
    if (mode === 'add') {
      const have = new Set(linked.map(vt => vt.testDefId));
      let added = 0, skipped = 0, failed = 0, lastError = '';
      for (const id of ids) {
        if (have.has(id)) { skipped++; continue; }
        try { await API.tests.addToVersion(vid, { testDefId: id }); added++; }
        catch (err) { failed++; lastError = err.message; }
      }
      // Don't swallow rejections - a link refused because the verification
      // belongs to another project has to be visible.
      toast(`Linked ${added} to the version${skipped ? `, ${skipped} already linked` : ''}` +
        (failed ? `, ${failed} refused: ${lastError}` : ''), failed ? 'error' : 'success');
    } else {
      const vtByTest = new Map(linked.map(vt => [vt.testDefId, vt.id]));
      let removed = 0, missing = 0;
      for (const id of ids) {
        const vtId = vtByTest.get(id);
        if (!vtId) { missing++; continue; }
        try { await API.tests.removeFromVersion(vid, vtId); removed++; } catch { /* skip */ }
      }
      toast(`Unlinked ${removed} from the version${missing ? `, ${missing} weren't linked` : ''}`, 'success');
    }
    closeModal();
    clearVerifSelection();
  } catch (err) { toast(err.message, 'error'); }
}

// Opens the create-verification modal. Pass `opts.source` (a full test object) to
// pre-fill every field from an existing verification - this is how "Duplicate"
// works: same form as a fresh create (POST → brand-new record with its own Test
// ID), just populated so the user can tweak name/tags/steps before creating.
//
// A duplicate copies the *definition* only, never any recorded outcome: the copy
// is a verification nobody has run yet. Its setups therefore start with a blank
// Status / Tester (see the onOpen hook) - carrying the source's verdicts over
// would show them as this version's results in the report, signed by a tester who
// never ran the copy.
//
// opts.linkVersion  { projectId, versionId } to open the link picker already
//                   pointing at that version (Compare Versions duplicates a
//                   verification straight into the other project this way).
// opts.onCreated    called with the new definition instead of the library
//                   refresh, for callers that own the screen underneath.
function openNewTestModal(opts = {}) {
  const src = opts.source || null;
  const presetTracked = opts.type === 'SETUP_TRACKED' || src?.type === 'SETUP_TRACKED';
  // Definition fields the form doesn't show (imported/API-only) - carried through
  // a duplicate rather than silently dropped. See createTest.
  _ntCarryFields = src ? { objective: src.objective || '', setup: src.setup || '' } : null;
  _ntOnCreated = opts.onCreated || null;
  const v = {
    title:   src?.title || '',
    path:    src?.path || '',
    tags:    (src?.tags || []).join(', '),
    config:  src?.configuration || '',
    files:   src?.files || '',
    desc:    src?.description || '',
    precond: src?.preconditions || '',
    notes:   src?.notes || '',
  };
  openModal(src ? 'Duplicate Verification' : 'New Verification Definition', `
    <div class="form-grid">
      <div class="field-group span-2">
        <label>Verification type</label>
        <div class="type-toggle">
          <label class="type-opt"><input type="radio" name="nt-type" value="STANDARD" ${presetTracked ? '' : 'checked'} onchange="toggleNewTestType()"> Standard</label>
          <label class="type-opt"><input type="radio" name="nt-type" value="SETUP_TRACKED" ${presetTracked ? 'checked' : ''} onchange="toggleNewTestType()"> Setup-tracked <span class="label-hint">runs across multiple setups</span></label>
        </div>
      </div>
      <div class="field-group span-2">
        <label for="nt-title">Title</label>
        <input type="text" id="nt-title" placeholder="e.g. Logo + Version Appearance" value="${esc(v.title)}" oninput="validateNewTest()" required>
      </div>
      <div class="field-group">
        <label for="nt-path">Path <span class="label-hint">subject folder</span></label>
        <input type="text" id="nt-path" placeholder="features/appearances" value="${esc(v.path)}">
      </div>
      <div class="field-group">
        <label for="nt-tags">Tags <span class="label-hint">comma-separated</span></label>
        <input type="text" id="nt-tags" placeholder="ui, logo, appearance" value="${esc(v.tags)}" oninput="validateNewTest()">
      </div>
      <div class="field-group span-2">
        <label for="nt-config">Configuration</label>
        <textarea id="nt-config" rows="2">${esc(v.config)}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="nt-files">Files</label>
        <textarea id="nt-files" rows="1">${esc(v.files)}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="nt-desc">Description</label>
        <textarea id="nt-desc" rows="2">${esc(v.desc)}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="nt-precond">Pre conditions</label>
        <textarea id="nt-precond" rows="2">${esc(v.precond)}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="nt-notes">Notes</label>
        <textarea id="nt-notes" rows="2">${esc(v.notes)}</textarea>
      </div>
    </div>
    <div class="divider"></div>
    <h4 class="h-card" style="margin-bottom:10px">Test Steps</h4>
    <div id="nt-steps-list"></div>
    <button class="btn-ghost" onclick="addStepRow('nt-steps-list')">${ICONS.plus} Add Step</button>

    <div id="nt-setup-section" class="${presetTracked ? '' : 'hidden'}">
      <div class="divider"></div>
      <h4 class="h-card" style="margin-bottom:6px">Setups</h4>
      <p class="text-muted text-sm" style="margin-bottom:10px">Each row is one setup/condition this verification must be performed under. Columns are free-form; a <span class="mono">Status</span> column tracks coverage.</p>
      <div id="nt-setup-editor"></div>
    </div>

    <div class="divider"></div>
    <h4 class="h-card" style="margin-bottom:6px">Link to version <span class="label-hint">optional</span></h4>
    <p class="text-muted text-sm" style="margin-bottom:10px">${src
      ? `This copy starts out linked to nothing, so you can put it in any project - pick a version now, or leave it unlinked and link it later.`
      : `Add this verification to a version now, or leave it unlinked and add it from a version later.`}
      Whichever version you pick decides the project this verification belongs to.</p>
    <div class="form-grid">
      <div class="field-group">
        <label for="nt-link-project">Project</label>
        <select id="nt-link-project" onchange="ntLinkProjectChanged()"><option value="">Don't link to a version</option></select>
      </div>
      <div class="field-group">
        <label for="nt-link-version">Version</label>
        <select id="nt-link-version" disabled><option value="">—</option></select>
      </div>
    </div>

    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" id="nt-create-btn" onclick="createTest()">Create Verification</button>
    </div>`, { wide: presetTracked, onOpen: () => {
      if (src && (src.steps || []).length) {
        document.getElementById('nt-steps-list').innerHTML =
          src.steps.map(s => stepRowHTML('nt-steps-list', s.action, s.expectedResult || '')).join('');
        renumberSteps('nt-steps-list'); growAllSteps('nt-steps-list');
      } else {
        addStepRow('nt-steps-list');
      }
      // Copy the setups (their identity and details), never their recorded
      // outcome - a duplicate has not been executed anywhere yet.
      initSetupModel('nt-setup-editor', src?.setupColumns || [],
        (src?.setups || []).map(s => ({ ...s, status: '', testerName: '' })));
      if (presetTracked) {
        setupEnsureRow('nt-setup-editor');
        renderSetupEditor('nt-setup-editor');
      }
      validateNewTest();
      loadNtLinkTargets({ preselect: opts.linkVersion });
    } });
}

// Definition fields the new/duplicate form has no inputs for (they only ever
// arrive by import or API). Set by openNewTestModal, merged in createTest, null
// for a fresh create.
let _ntCarryFields = null;

// What to do once the definition exists, when the caller owns the screen behind
// the modal and must not have the library rendered over it. Set by
// openNewTestModal, consumed (and cleared) by createTest.
let _ntOnCreated = null;

// A verification is identified by its Test ID (VT-0001, VT-0002, ...), which the
// server assigns and which is unique by construction. No combination of title and
// tags makes a new verification a duplicate of an existing one - two verifications
// may freely share a name, a tag set, or both. All a create needs is a title.
// Sharing a name *inside one version* is still legal but ambiguous, so it is
// confirmed rather than blocked - see confirmSameTitleInVersion.
function newTestCollision() {
  const title = (document.getElementById('nt-title')?.value || '').trim();
  if (!title) return { blocked: true, reason: 'Enter a title to create this verification.' };
  return { blocked: false, reason: 'Create this verification' };
}

// Reflect that on the Create button: a blocked button reads as disabled and its
// hover tooltip explains why (the click is also guarded in createTest).
function validateNewTest() {
  const btn = document.getElementById('nt-create-btn');
  if (!btn) return;
  const { blocked, reason } = newTestCollision();
  btn.classList.toggle('is-disabled', blocked);
  btn.title = reason;
}

async function openDuplicateTestModal(testId) {
  try {
    const test = await API.tests.get(testId);   // full definition incl. steps + setups
    openNewTestModal({ source: test });
  } catch (err) { toast(err.message, 'error'); }
}

// ── "Link to version" picker (New verification) ───────────────────────────────
// Optionally link the verification being created into a version, using the same
// Project → Version cascade as the dashboard. A brand-new definition is linked
// nowhere yet, so one target is all it needs; the Edit modal, whose verification
// may already sit in several versions, uses the rows editor further down.
// Loaded once when the modal opens, and the map lets the version dropdown
// re-populate without another fetch.
let _ntLinkVersions = {};   // projectId -> [{ id, name }]

// Verified / Released / Obsolete versions are left out entirely: their scope is
// closed, so the server would refuse the link (see lib/versions.js). A project
// whose every version is closed therefore drops out of the project dropdown too.
async function loadNtLinkTargets(opts = {}) {
  const projSel = document.getElementById('nt-link-project');
  if (!projSel) return;
  try {
    const projects = await API.projects.list();
    const versionLists = await Promise.all(projects.map(p =>
      API.projects.versions(p.id)
        .then(vs => openVersions(vs).map(v => ({ id: v.id, name: v.name })))
        .catch(() => [])
    ));
    if (!document.getElementById('nt-link-project')) return;   // modal closed mid-load
    _ntLinkVersions = {};
    projects.forEach((p, i) => { _ntLinkVersions[p.id] = versionLists[i]; });
    // Only projects with at least one still-open version can be linked to.
    const linkable = projects.filter(p => (_ntLinkVersions[p.id] || []).length);
    const want = opts.preselect;
    const preselect = want && linkable.some(p => p.id === want.projectId)
      && (_ntLinkVersions[want.projectId] || []).some(v => v.id === want.versionId) ? want : null;
    projSel.innerHTML = `<option value="">Don't link to a version</option>` +
      linkable.map(p => `<option value="${p.id}" ${preselect?.projectId === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    ntLinkProjectChanged();
    // Only after the version dropdown has been repopulated for that project.
    if (preselect) {
      const verSel = document.getElementById('nt-link-version');
      if (verSel) verSel.value = preselect.versionId;
    }
  } catch { /* leave the default "Don't link" option in place */ }
}

// Repopulate the version dropdown for the chosen project (disabled until one is).
function ntLinkProjectChanged() {
  const pid = document.getElementById('nt-link-project')?.value || '';
  const verSel = document.getElementById('nt-link-version');
  if (!verSel) return;
  const versions = _ntLinkVersions[pid] || [];
  verSel.disabled = !pid;
  verSel.innerHTML = pid
    ? versions.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')
    : '<option value="">—</option>';
}

// ── Linked-versions editor (Edit verification) ────────────────────────────────
// A verification belongs to exactly one project and may be linked to any number
// of that project's versions. The editor shows ONE ROW PER EXISTING LINK, with
// the project and version it points at already selected, so an existing link can
// be switched or removed and new ones added - all from the same place.
//
// Two consequences the UI has to be honest about, both surfaced as a live notice
// under the rows and confirmed again before anything is sent:
//   - Switching a row's version MOVES that link. The old one is unlinked on save,
//     and unlinking deletes that link's executions, signatures, evidence, drafts
//     and approvals (DELETE /api/tests/version/:versionId/:vtId).
//   - Switching a row's PROJECT can't be done per row: the one-project rule means
//     every other row goes with it, so the other rows are dropped there and then.
//
// State lives here rather than in the DOM so it survives the confirm dialog,
// which reuses (and therefore clears) the modal body.
let _etLink = null;   // { projects, versions: {pid:[…]}, original: […], rows: […], seq }

// Load every project and version once, then seed one row per existing link.
async function loadEtLinkEditor(links) {
  if (!document.getElementById('et-link-rows')) return;
  try {
    const projects = await API.projects.list();
    const versionLists = await Promise.all(projects.map(p => API.projects.versions(p.id).catch(() => [])));
    if (!document.getElementById('et-link-rows')) return;   // modal closed mid-load
    _etLink = {
      projects: projects.map(p => ({ id: p.id, name: p.name })),
      versions: {},
      // Frozen versions are kept in the map: a link that already points at one
      // must still be displayable (and removable), it just can't be a target.
      original: (links || []).map(l => ({
        projectId: l.projectId, projectName: l.projectName,
        versionId: l.versionId, versionName: l.versionName,
      })),
      rows: [],
      seq: 0,
    };
    projects.forEach((p, i) => {
      _etLink.versions[p.id] = versionLists[i].map(v => ({ id: v.id, name: v.name, status: v.status }));
    });
    _etLink.rows = _etLink.original.map(l => ({ key: ++_etLink.seq, projectId: l.projectId, versionId: l.versionId }));
    renderEtLinks();
  } catch (err) {
    const host = document.getElementById('et-link-rows');
    if (host) host.innerHTML = `<p class="form-error">${ICONS.alert} Couldn't load projects and versions: ${esc(err.message)}</p>`;
  }
}

// Versions offered for one row: the project's still-open ones, plus whatever this
// row already points at (which may be a closed version - unlinking from one is
// allowed, linking into it is not). A version another row already claims is shown
// but disabled, so the same link can't be entered twice.
function etLinkVersionOptions(row) {
  const taken = new Set(_etLink.rows.filter(r => r.key !== row.key && r.versionId).map(r => r.versionId));
  const options = [`<option value="" ${row.versionId ? '' : 'selected'}>— pick a version —</option>`];
  for (const v of _etLink.versions[row.projectId] || []) {
    const current = v.id === row.versionId;
    const frozen = isVersionFrozen(v);
    if (frozen && !current) continue;
    const disabled = taken.has(v.id) && !current;
    options.push(`<option value="${v.id}" ${current ? 'selected' : ''} ${disabled ? 'disabled' : ''}>${esc(v.name)}` +
      `${frozen ? ` (${esc(VERSION_STATE_LABELS[v.status] || v.status)} - closed)` : ''}` +
      `${disabled ? ' - already listed' : ''}</option>`);
  }
  return options.join('');
}

function etLinkRowHTML(row) {
  // A project is a candidate if it still has an open version, or if this row is
  // already in it (so a link into a project whose versions have all closed keeps
  // showing where it lives).
  const projects = _etLink.projects.filter(p =>
    p.id === row.projectId || (_etLink.versions[p.id] || []).some(v => !isVersionFrozen(v)));
  return `
    <div class="link-edit-row" data-key="${row.key}">
      <select class="link-edit-project" aria-label="Project" onchange="etLinkProjectChanged(${row.key}, this.value)">
        <option value="" ${row.projectId ? '' : 'selected'}>— pick a project —</option>
        ${projects.map(p => `<option value="${p.id}" ${p.id === row.projectId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>
      <select class="link-edit-version" aria-label="Version" ${row.projectId ? '' : 'disabled'}
              onchange="etLinkVersionChanged(${row.key}, this.value)">
        ${row.projectId ? etLinkVersionOptions(row) : '<option value="">—</option>'}
      </select>
      <button type="button" class="icon-btn" aria-label="Remove this link" title="Remove this link"
              onclick="etLinkRemoveRow(${row.key})">${ICONS.trash}</button>
    </div>`;
}

// focusKey/focusField re-focus the control the user just used, since every change
// re-renders the whole list (the rows affect each other's option lists).
function renderEtLinks(focusKey = null, focusField = 'version') {
  const host = document.getElementById('et-link-rows');
  if (!host || !_etLink) return;
  const losing = etLinkPlan().remove;
  host.innerHTML =
    (_etLink.rows.length
      ? _etLink.rows.map(etLinkRowHTML).join('')
      : `<p class="text-muted text-sm" style="margin:0">Not linked to any version.</p>`) +
    (losing.length ? `<div class="form-error" style="margin-top:10px">${ICONS.alert} On save this verification is
        unlinked from ${losing.map(l => `<b>${esc(l.projectName)} ${esc(l.versionName)}</b>`).join(', ')} -
        everything recorded there (executions, signatures, evidence) is deleted.</div>` : '');
  if (focusKey) host.querySelector(`[data-key="${focusKey}"] .link-edit-${focusField}`)?.focus();
}

// A verification lives in one project, so pointing a row at a different one takes
// the whole verification with it - the rows still in the old project are dropped
// (and the notice then spells out what that unlinks).
function etLinkProjectChanged(key, projectId) {
  const row = _etLink?.rows.find(r => r.key === key);
  if (!row) return;
  row.projectId = projectId;
  row.versionId = '';
  if (projectId) _etLink.rows = _etLink.rows.filter(r => r.key === key || r.projectId === projectId);
  renderEtLinks(key, 'version');
}

function etLinkVersionChanged(key, versionId) {
  const row = _etLink?.rows.find(r => r.key === key);
  if (!row) return;
  row.versionId = versionId;
  renderEtLinks(key, 'version');
}

function etLinkAddRow() {
  if (!_etLink) return;
  // One project only, so a new row starts out in the project the others are in.
  const projectId = _etLink.rows.find(r => r.projectId)?.projectId || '';
  _etLink.rows.push({ key: ++_etLink.seq, projectId, versionId: '' });
  renderEtLinks(_etLink.seq, projectId ? 'version' : 'project');
}

function etLinkRemoveRow(key) {
  if (!_etLink) return;
  _etLink.rows = _etLink.rows.filter(r => r.key !== key);
  renderEtLinks();
}

/** Diff the rows against the links the verification opened with. */
function etLinkPlan() {
  if (!_etLink) return { add: [], remove: [] };
  const wanted = [];
  for (const r of _etLink.rows) {
    if (!r.projectId || !r.versionId) continue;                       // half-filled row
    if (!wanted.some(w => w.versionId === r.versionId)) wanted.push(r);
  }
  return {
    add:    wanted.filter(w => !_etLink.original.some(o => o.versionId === w.versionId)),
    remove: _etLink.original.filter(o => !wanted.some(w => w.versionId === o.versionId)),
  };
}

// Resolve each link being dropped to its versionTest row - needed for the DELETE
// (which is addressed by versionTest id) and for how much signed history the
// confirm has to warn about. A link that has vanished meanwhile is skipped.
async function etResolveRemovals(testId, remove) {
  const out = [];
  for (const link of remove) {
    const vt = (await API.tests.forVersion(link.versionId)).find(v => v.testDefId === testId);
    if (vt) out.push({ ...link, vtId: vt.id, executions: vt.executionCount || 0 });
  }
  return out;
}

/** Consent for the destructive half of the plan. Additive changes need none. */
function confirmLinkChanges(plan, removals) {
  if (!removals.length) return Promise.resolve(true);
  const list = removals.map(r => `${r.projectName} ${r.versionName}`).join(', ');
  const these = removals.length === 1 ? 'that link' : 'those links';
  const runs = removals.reduce((n, r) => n + r.executions, 0);
  // Worth its own line only when the verification is actually leaving a project -
  // i.e. nothing is being linked back into it.
  const keeping = new Set(plan.add.map(a => a.projectId));
  const leaving = [...new Set(removals.map(r => r.projectId))]
    .filter(id => !keeping.has(id))
    .map(id => _etLink.projects.find(p => p.id === id)?.name)
    .filter(Boolean);
  return confirmDialog(
    removals.length === 1 ? 'Unlink from this version?' : `Unlink from ${removals.length} versions?`,
    `Saving unlinks this verification from ${list}. ` + (runs
      ? `That deletes the ${runs} signed execution${runs === 1 ? '' : 's'} recorded there, along with their ` +
        'signatures, evidence files, drafts and approvals. This cannot be undone.'
      : `Nothing has been signed there yet, so no results are lost - but any run in progress and any approval ` +
        `raised for ${these} goes too. This cannot be undone.`),
    {
      note: leaving.length && plan.add.length
        ? 'A verification belongs to one project, so linking it elsewhere removes every link it has to ' +
          `${leaving.join(' and ')}.`
        : undefined,
      confirmLabel: 'Unlink and save',
    });
}

// Apply the plan. Removals go first: while the verification still has links in
// its old project, the server refuses a link into a different one.
async function applyLinkPlan(testId, plan, removals) {
  const notes = [];
  for (const r of removals) await API.tests.removeFromVersion(r.versionId, r.vtId);
  if (removals.length) notes.push(`unlinked from ${removals.length} version${removals.length === 1 ? '' : 's'}`);
  let linked = 0, already = 0;
  for (const a of plan.add) {
    // The link endpoint doesn't dedupe, so a link added elsewhere in the meantime
    // would otherwise become a duplicate row.
    if ((await API.tests.forVersion(a.versionId)).some(v => v.testDefId === testId)) { already++; continue; }
    await API.tests.addToVersion(a.versionId, { testDefId: testId });
    linked++;
  }
  if (linked)  notes.push(`linked to ${linked} version${linked === 1 ? '' : 's'}`);
  if (already) notes.push(`${already} already linked`);
  return notes.length ? ` · ${notes.join(', ')}` : '';
}

function toggleNewTestType() {
  const tracked = document.querySelector('input[name="nt-type"]:checked')?.value === 'SETUP_TRACKED';
  document.getElementById('nt-setup-section').classList.toggle('hidden', !tracked);
  // The setups table needs room for several columns of wrapping text.
  document.getElementById('modal-box').classList.toggle('modal-wide', tracked);
  if (tracked) {
    setupEnsureRow('nt-setup-editor');
    renderSetupEditor('nt-setup-editor');   // rendered while visible, so cells size correctly
  }
}

// Markup for one editable step row. The action/expected boxes are auto-growing
// textareas (wrap long text instead of truncating) with keyboard navigation
// (see stepKey). Rows are drag-reorderable via the grip handle; `collectSteps`
// reads DOM order, so reordering the DOM is all that's needed to persist the new
// order. Shared by the new- and edit-verification forms.
function stepRowHTML(containerId, action = '', expected = '') {
  return `
    <div class="step-edit-row"
         ondragover="stepDragOver(event, this)"
         ondrop="stepDrop(event, '${containerId}')">
      <span class="step-grip" draggable="true" title="Drag to reorder" aria-label="Drag to reorder"
            ondragstart="stepDragStart(event, this)" ondragend="stepDragEnd('${containerId}')">${ICONS.grip}</span>
      <span class="mono step-edit-num"></span>
      <textarea rows="1" class="step-edit-field step-edit-action" placeholder="Action / step description"
                onkeydown="stepKey(event, this)" oninput="autoGrowStep(this)">${esc(action)}</textarea>
      <textarea rows="1" class="step-edit-field step-edit-expected" placeholder="Expected result"
                onkeydown="stepKey(event, this)" oninput="autoGrowStep(this)">${esc(expected)}</textarea>
      <button class="icon-btn" aria-label="Remove step" onclick="this.closest('.step-edit-row').remove();renumberSteps('${containerId}')">${ICONS.trash}</button>
    </div>`;
}

function addStepRow(containerId) {
  const container = document.getElementById(containerId);
  container.insertAdjacentHTML('beforeend', stepRowHTML(containerId));
  const row = container.lastElementChild;
  renumberSteps(containerId);
  const ta = row.querySelector('.step-edit-action');
  autoGrowStep(ta);
  ta.focus();
}

// Number the real steps only. The Compare screen pads each pane with placeholder
// rows so the two verifications stay aligned side by side; those carry no action
// field and must not consume a step number. Every row in the new/edit forms has
// one, so numbering there is unchanged.
function renumberSteps(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;
  let n = 0;
  [...container.children].forEach(row => {
    const numEl = row.querySelector('.step-edit-num');
    if (numEl) numEl.textContent = row.querySelector('.step-edit-action') ? `${++n}.` : '';
  });
}

// ── Step drag-to-reorder ──────────────────────────────────────────────────────
let _draggedStepRow = null;

function stepDragStart(e, grip) {
  _draggedStepRow = grip.closest('.step-edit-row');
  _draggedStepRow.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function stepDragOver(e, row) {
  if (!_draggedStepRow || row === _draggedStepRow) return;
  // Never let a row cross into another step list. On the Compare screen the two
  // verifications' steps are separate lists side by side, and reparenting a row
  // there would silently move a step from one verification into the other.
  if (row.parentElement !== _draggedStepRow.parentElement) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const rect = row.getBoundingClientRect();
  const after = (e.clientY - rect.top) > rect.height / 2;
  row.parentElement.insertBefore(_draggedStepRow, after ? row.nextSibling : row);
}

function stepDrop(e) { e.preventDefault(); }

function stepDragEnd(containerId) {
  if (_draggedStepRow) _draggedStepRow.classList.remove('dragging');
  _draggedStepRow = null;
  renumberSteps(containerId);
}

function collectSteps(containerId) {
  const container = document.getElementById(containerId);
  return [...container.children].map((row, i) => ({
    order: i + 1,
    action: row.querySelector('.step-edit-action')?.value.trim() || '',
    expectedResult: row.querySelector('.step-edit-expected')?.value.trim() || '',
  })).filter(s => s.action);
}

// ── Step editor: auto-grow + keyboard navigation ──────────────────────────────
// Textareas grow to fit their content so nothing is truncated.
function autoGrowStep(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}
function growAllSteps(containerId) {
  document.getElementById(containerId)?.querySelectorAll('.step-edit-field').forEach(autoGrowStep);
}

// Insert a fresh step row immediately below `row` and focus it (Enter behaviour).
function insertStepRowAfter(row) {
  const containerId = row.parentElement.id;
  row.insertAdjacentHTML('afterend', stepRowHTML(containerId));
  const newRow = row.nextElementSibling;
  renumberSteps(containerId);
  const ta = newRow.querySelector('.step-edit-action');
  autoGrowStep(ta);
  ta.focus();
}

function focusStepField(el, where) {
  if (!el) return;
  el.focus();
  const pos = where === 'end' ? el.value.length : 0;
  el.setSelectionRange(pos, pos);
}

// Whether the caret sits on the first / last visual (wrapped) line of a textarea,
// so ↑/↓ only leave the box from its top/bottom edge and otherwise move line by
// line as usual. A hidden mirror reproduces the textarea's exact wrapping, then we
// compare the caret's vertical position against zero-width markers pinned to the
// first and last lines - no line-height or first-line-offset guesswork.
function stepCaretLine(el) {
  const pos = el.selectionStart;
  const cs = getComputedStyle(el);
  const mirror = document.createElement('div');
  ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing',
   'textTransform', 'lineHeight', 'tabSize', 'wordBreak', 'textIndent'].forEach(p => { mirror.style[p] = cs[p]; });
  mirror.style.position = 'absolute';
  mirror.style.top = '-9999px';
  mirror.style.left = '-9999px';
  mirror.style.visibility = 'hidden';
  mirror.style.boxSizing = 'content-box';
  // Wrap at the textarea's true content width. clientWidth includes padding but
  // not the border/scrollbar; getComputedStyle('width') can report the border-box
  // value, so derive the content width from clientWidth instead.
  const contentW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  mirror.style.width = Math.max(0, contentW) + 'px';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  const mark = () => { const s = document.createElement('span'); s.textContent = '\u200b'; return s; };
  const startM = mark(), caretM = mark(), endM = mark();  // pinned to first / caret / last line
  mirror.append(
    startM,
    document.createTextNode(el.value.slice(0, pos)),
    caretM,
    document.createTextNode(el.value.slice(pos)),
    endM,
  );
  document.body.appendChild(mirror);
  const first = caretM.offsetTop <= startM.offsetTop;
  const last = caretM.offsetTop >= endM.offsetTop;
  document.body.removeChild(mirror);
  return { first, last };
}

// Keyboard navigation across the step boxes:
//  • Enter        → add a step below this one (Shift+Enter = literal newline).
//  • ←/→          → move within the text, then cross to the previous/next box
//                   (action ⇄ expected ⇄ next row) once at the text boundary.
//  • ↑/↓          → move within a wrapped box, then to the same box in the
//                   step above/below once on the first/last line.
function stepKey(e, el) {
  const key = e.key;
  const row = el.closest('.step-edit-row');
  const rows = [...row.parentElement.children].filter(r => r.classList.contains('step-edit-row'));
  const ri = rows.indexOf(row);
  const isAction = el.classList.contains('step-edit-action');

  if (key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    insertStepRowAfter(row);
    return;
  }

  if (!key.startsWith('Arrow')) return;

  const flat = rows.flatMap(r => [r.querySelector('.step-edit-action'), r.querySelector('.step-edit-expected')]);
  const fi = flat.indexOf(el);
  const collapsed = el.selectionStart === el.selectionEnd;
  const atStart = collapsed && el.selectionStart === 0;
  const atEnd = collapsed && el.selectionStart === el.value.length;
  const sameCol = r => r.querySelector(isAction ? '.step-edit-action' : '.step-edit-expected');

  if (key === 'ArrowRight' && atEnd && fi < flat.length - 1) {
    e.preventDefault();
    focusStepField(flat[fi + 1], 'start');
  } else if (key === 'ArrowLeft' && atStart && fi > 0) {
    e.preventDefault();
    focusStepField(flat[fi - 1], 'end');
  } else if (key === 'ArrowUp' && ri > 0 && stepCaretLine(el).first) {
    e.preventDefault();
    focusStepField(sameCol(rows[ri - 1]), 'end');
  } else if (key === 'ArrowDown' && ri < rows.length - 1 && stepCaretLine(el).last) {
    e.preventDefault();
    focusStepField(sameCol(rows[ri + 1]), 'start');
  }
}

// ── Setups editor (dynamic tracker table) ─────────────────────────────────────
// A setup-tracked verification owns a dynamic table: ordered columns + rows.
// The editor keeps an in-memory model and re-renders on structural changes
// (add/remove column or row); cell + column-name edits update the model in place.
// More than one setups table can be on screen at once (the Compare screen shows
// two), so each editor's model is keyed by the id of the element it renders into
// rather than held in a module-level singleton. Mutators take that key.
const _setupEditors = new Map();   // editorId -> { columns: [], rows: [[cell, ...], ...] }

const DEFAULT_SETUP_COLUMNS = ['Test ID', 'Setup Details', 'Status', 'Tester Name'];

/**
 * The model for one editor, created empty on first use. A missing id would
 * otherwise mint a throwaway model and swallow the edit silently, so it throws -
 * every caller and every rendered handler must name its editor.
 */
function setupModelFor(id) {
  if (!id) throw new Error('setup editor id missing');
  if (!_setupEditors.has(id)) _setupEditors.set(id, { columns: [...DEFAULT_SETUP_COLUMNS], rows: [] });
  return _setupEditors.get(id);
}

/**
 * The editor an element belongs to, for the handlers that receive `this` instead
 * of an id (setupKey / setupColKey). Deriving it from the DOM rather than baking
 * it in keeps those handlers correct wherever the row ends up.
 */
function setupEditorId(el) { return el.closest('.setup-editor')?.id || null; }

function statusColIndex(cols)  { return cols.findIndex(c => /status/i.test(c)); }
function testerColIndex(cols)  { return cols.findIndex(c => /tester/i.test(c)); }
function idColIndex(cols)      { const i = cols.findIndex(c => /^test\s*id$/i.test(c)); return i >= 0 ? i : 0; }

function initSetupModel(id, columns, setups) {
  // Modals are destroyed when they close, so drop the model of any editor whose
  // element is gone - otherwise the next modal to claim that id inherits the
  // previous one's table. Only modal editors are swept: the Compare screen keys
  // a model per side without rendering an element of that id (it draws the two
  // trackers interleaved into one table), and those are its own to discard.
  for (const key of [..._setupEditors.keys()]) {
    if (key !== id && key.endsWith('-setup-editor') && !document.getElementById(key)) _setupEditors.delete(key);
  }
  const cols = (columns && columns.length) ? [...columns] : [...DEFAULT_SETUP_COLUMNS];
  const sIdx = statusColIndex(cols), tIdx = testerColIndex(cols);
  // Status and Tester aren't part of `data` - they're the setup's recorded
  // verdict/signer, surfaced into their own columns here.
  _setupEditors.set(id, {
    columns: cols,
    rows: (setups || []).map(s => cols.map((c, ci) =>
      ci === sIdx ? (s.status || '')
      : ci === tIdx ? (s.testerName || '')
      : ((s.data && s.data[c] != null) ? s.data[c] : '')
    )),
  });
}

// Cells are auto-growing textareas (like the step boxes) so a long setup detail
// wraps and is readable in full instead of scrolling through one line, and the
// whole table is keyboard-drivable - see setupKey / setupColKey.
//   focus  optional { r, c, where } cell or { col } column name to focus once
//          rendered, since every structural change re-renders the container
function renderSetupEditor(containerId, focus = null) {
  const m = setupModelFor(containerId);
  const sIdx = statusColIndex(m.columns);
  const el = document.getElementById(containerId);
  if (!el) return;
  el.classList.add('setup-editor');    // how setupEditorId() finds us from a cell
  el.innerHTML = `
    <div class="setup-editor-scroll">
      <table class="setup-editor-table steps-table">
        <thead><tr>
          <th style="width:30px"></th>
          ${m.columns.map((c, ci) => `
            <th>
              <div class="setup-col-head">
                <input class="setup-col-name" data-c="${ci}" value="${esc(c)}" placeholder="Column"
                       oninput="setupSetColName('${containerId}', ${ci}, this.value)" onkeydown="setupColKey(event, this)">
                <button type="button" class="icon-btn" tabindex="-1" title="Remove column" onclick="setupRemoveColumn('${containerId}', ${ci})">${ICONS.trash}</button>
              </div>
            </th>`).join('')}
        </tr></thead>
        <tbody>
          ${m.rows.map((row, ri) => `
            <tr>
              <td><button type="button" class="icon-btn" tabindex="-1" title="Remove setup" onclick="setupRemoveRow('${containerId}', ${ri})">${ICONS.trash}</button></td>
              ${m.columns.map((_, ci) => `<td>${
                ci === sIdx
                  ? `<select class="setup-cell" data-r="${ri}" data-c="${ci}" onchange="setupSetCell('${containerId}',${ri},${ci},this.value)">
                       ${['', 'PASSED', 'FAILED', 'PENDING'].map(o =>
                         `<option value="${o}" ${o === (row[ci] || '') ? 'selected' : ''}>${o || '-'}</option>`).join('')}
                     </select>`
                  : `<textarea rows="1" class="setup-cell setup-cell-area" data-r="${ri}" data-c="${ci}"
                       oninput="setupSetCell('${containerId}',${ri},${ci},this.value); autoGrowStep(this)"
                       onkeydown="setupKey(event, this)">${esc(row[ci] || '')}</textarea>`
              }</td>`).join('')}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="btn-row" style="margin-top:8px">
      <button type="button" class="btn-ghost btn-sm" onclick="setupAddColumn('${containerId}')">${ICONS.plus} Column</button>
      <button type="button" class="btn-ghost btn-sm" onclick="setupAddRow('${containerId}')">${ICONS.plus} Setup</button>
    </div>
    <p class="setup-editor-hint"><kbd>Enter</kbd> new setup · <kbd>${MOD_KEY}</kbd><kbd>Enter</kbd> new column ·
      <kbd>Shift</kbd><kbd>Enter</kbd> line break · arrows move between boxes</p>`;

  growAllSetupCells(containerId);
  if (!focus) return;
  if (focus.col != null) {
    const head = el.querySelector(`.setup-col-name[data-c="${focus.col}"]`);
    if (head) { head.focus(); head.select(); }   // typing replaces the placeholder name
  } else if (focus.r != null) {
    setupFocusCell(containerId, focus.r, focus.c || 0, focus.where);
  }
}

function growAllSetupCells(containerId) {
  document.getElementById(containerId)?.querySelectorAll('.setup-cell-area').forEach(autoGrowStep);
}

/** Focus one setup cell by position. Returns false when there is no such cell. */
function setupFocusCell(containerId, r, c, where = 'start') {
  const el = document.getElementById(containerId)?.querySelector(`.setup-cell[data-r="${r}"][data-c="${c}"]`);
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') focusStepField(el, where);
  else el.focus();      // the Status column is a <select>
  return true;
}

// Keyboard navigation across the setup cells, mirroring the step editor:
//   Enter          → add a setup below this one (Shift+Enter = literal newline)
//   ⌘/Ctrl+Enter   → add a column
//   ←/→            → move within the text, then to the previous/next cell
//   ↑/↓            → move within a wrapped cell, then to the same column of the
//                    setup above/below (↑ from the first setup reaches its header)
function setupKey(e, el) {
  const cid = setupEditorId(el);
  const container = cid && document.getElementById(cid);
  if (!container) return;
  const r = Number(el.dataset.r), c = Number(el.dataset.c);

  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) setupAddColumn(cid);
    else setupInsertRow(cid, r);
    return;
  }
  if (!e.key.startsWith('Arrow')) return;

  // Row-major order of the editable cells (the Status <select> handles its own keys).
  const cells = [...container.querySelectorAll('.setup-cell-area')];
  const i = cells.indexOf(el);
  const collapsed = el.selectionStart === el.selectionEnd;
  const atStart = collapsed && el.selectionStart === 0;
  const atEnd   = collapsed && el.selectionStart === el.value.length;

  if (e.key === 'ArrowRight' && atEnd && i < cells.length - 1) {
    e.preventDefault();
    focusStepField(cells[i + 1], 'start');
  } else if (e.key === 'ArrowLeft' && atStart && i > 0) {
    e.preventDefault();
    focusStepField(cells[i - 1], 'end');
  } else if (e.key === 'ArrowUp' && stepCaretLine(el).first) {
    if (r > 0) { e.preventDefault(); setupFocusCell(cid, r - 1, c, 'end'); }
    else {
      const head = container.querySelector(`.setup-col-name[data-c="${c}"]`);
      if (head) { e.preventDefault(); focusStepField(head, 'end'); }
    }
  } else if (e.key === 'ArrowDown' && stepCaretLine(el).last) {
    if (setupFocusCell(cid, r + 1, c, 'start')) e.preventDefault();
  }
}

// Same keys on the column-name inputs, so a column can be named, moved away from
// and added without reaching for the mouse.
function setupColKey(e, el) {
  const cid = setupEditorId(el);
  const container = cid && document.getElementById(cid);
  if (!container) return;
  const c = Number(el.dataset.c);

  if (e.key === 'Enter') {
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) setupAddColumn(cid);
    else if (!setupFocusCell(cid, 0, c, 'end')) setupAddRow(cid);
    return;
  }
  if (!e.key.startsWith('Arrow')) return;

  const heads = [...container.querySelectorAll('.setup-col-name')];
  const i = heads.indexOf(el);
  const collapsed = el.selectionStart === el.selectionEnd;

  if (e.key === 'ArrowDown') {
    if (setupFocusCell(cid, 0, c, 'start')) e.preventDefault();
  } else if (e.key === 'ArrowRight' && collapsed && el.selectionStart === el.value.length && i < heads.length - 1) {
    e.preventDefault();
    focusStepField(heads[i + 1], 'start');
  } else if (e.key === 'ArrowLeft' && collapsed && el.selectionStart === 0 && i > 0) {
    e.preventDefault();
    focusStepField(heads[i - 1], 'end');
  }
}

/** Seed one empty setup in the model (no re-render - the caller renders). */
function setupEnsureRow(containerId) {
  const m = setupModelFor(containerId);
  if (!m.rows.length) m.rows.push(m.columns.map(() => ''));
}

function setupSetColName(containerId, ci, val) { setupModelFor(containerId).columns[ci] = val; }
function setupSetCell(containerId, ri, ci, val) { setupModelFor(containerId).rows[ri][ci] = val; }

// ── Structural operations ─────────────────────────────────────────────────────
// Model mutation and rendering are kept apart so a renderer other than
// renderSetupEditor (the Compare screen draws the two verifications' setups
// interleaved) can reuse the mutations without triggering a modal-shaped
// re-render. Each setupModel* returns the cell/column the caller should focus.

// Extra columns always live between the Test ID column and the descriptive
// Setup Details (and the Status/Tester columns that follow), so a new column is
// inserted just after Test ID rather than appended at the end.
function setupModelAddColumn(containerId) {
  const m = setupModelFor(containerId);
  const at = idColIndex(m.columns) + 1;
  m.columns.splice(at, 0, 'New Column');
  m.rows.forEach(r => r.splice(at, 0, ''));
  return at;
}
function setupModelRemoveColumn(containerId, ci) {
  const m = setupModelFor(containerId);
  if (m.columns.length <= 1) { toast('A setups table needs at least one column', 'error'); return false; }
  m.columns.splice(ci, 1);
  m.rows.forEach(r => r.splice(ci, 1));
  return true;
}
function setupModelAddRow(containerId) {
  const m = setupModelFor(containerId);
  m.rows.push(m.columns.map(() => ''));
  return m.rows.length - 1;
}
function setupModelInsertRow(containerId, ri) {
  const m = setupModelFor(containerId);
  m.rows.splice(ri + 1, 0, m.columns.map(() => ''));
  return ri + 1;
}
function setupModelRemoveRow(containerId, ri) { setupModelFor(containerId).rows.splice(ri, 1); }

function setupAddColumn(containerId) {
  renderSetupEditor(containerId, { col: setupModelAddColumn(containerId) });
}
function setupRemoveColumn(containerId, ci) {
  if (setupModelRemoveColumn(containerId, ci)) renderSetupEditor(containerId);
}
function setupAddRow(containerId) {
  renderSetupEditor(containerId, { r: setupModelAddRow(containerId), c: 0 });
}
/** Enter behaviour: a new setup directly below row `ri`, ready to type into. */
function setupInsertRow(containerId, ri) {
  renderSetupEditor(containerId, { r: setupModelInsertRow(containerId, ri), c: 0 });
}
function setupRemoveRow(containerId, ri) {
  setupModelRemoveRow(containerId, ri);
  renderSetupEditor(containerId);
}

// Read the editor model back into { columns, setups, meta } for the API.
function collectSetupData(containerId) {
  const m = setupModelFor(containerId);
  const cols = m.columns.map((c, i) => (c || '').trim() || `Column ${i + 1}`);
  const sIdx = statusColIndex(cols), idIdx = idColIndex(cols), tIdx = testerColIndex(cols);
  const setups = m.rows
    .filter(row => row.some(v => (v || '').trim()))
    .map((row, ri) => {
      // Status / Tester are recorded as the setup's verdict / signer, not as
      // descriptive `data` - exclude them here (they re-appear as columns on export).
      const data = {};
      cols.forEach((c, ci) => { if (ci !== sIdx && ci !== tIdx) data[c] = (row[ci] || '').trim(); });
      const setupId = (row[idIdx] || '').trim() || `Setup ${ri + 1}`;
      const st = (row[sIdx] || '').toUpperCase();
      return {
        setupId, label: setupId,
        status: ['PASSED', 'FAILED', 'PENDING'].includes(st) ? st : '',
        testerName: tIdx >= 0 ? (row[tIdx] || '').trim() : '',
        data,
      };
    });
  return {
    columns: cols,
    setups,
    meta: { idColumn: cols[idIdx], statusColumn: sIdx >= 0 ? cols[sIdx] : null, testerColumn: tIdx >= 0 ? cols[tIdx] : null },
  };
}

// If the setups editor holds duplicate (or blank) Test IDs the server will
// silently rename them ("X (2)"), changing the identity that keys drafts and
// executions - warn before saving so the rename is never a surprise.
async function confirmSetupIdRenames(collected) {
  const seen = new Set();
  const dupes = new Set();
  for (const s of collected.setups) {
    const id = (s.setupId || '').trim();
    if (seen.has(id)) dupes.add(id);
    seen.add(id);
  }
  if (!dupes.size) return true;
  return confirmDialog('Duplicate setup Test IDs',
    `These Test IDs appear more than once: ${[...dupes].join(', ')}. Duplicates will be saved with a "(2)" suffix so each setup keeps its own identity. Save anyway?`,
    { confirmLabel: 'Save', danger: false });
}

// Two verifications may share a name across the library - identity is the Test ID.
// Sharing one *inside a single version* is legal too, but ambiguous: the version
// view and the report then list two identical titles, and a re-import of a file
// with that title can no longer tell which one it belongs to (it matches by title
// and tags), so it creates yet another verification instead of updating. Confirm
// before creating that state; a network hiccup on the check must not block the
// user, so an unreadable version list just proceeds.
// Returns true to go ahead, false when the user backed out.
async function confirmSameTitleInVersion(versionId, title, versionLabel) {
  let clashes = [];
  try {
    const linked = await API.tests.forVersion(versionId);
    const wanted = title.trim().toLowerCase();
    clashes = linked.filter(vt => (vt.test?.title || '').trim().toLowerCase() === wanted);
  } catch { return true; }
  if (!clashes.length) return true;
  const ids = clashes.map(vt => vt.test?.testId).filter(Boolean).join(', ');
  return confirmDialog('Same name already in that version',
    `${versionLabel} already has a verification named "${title}" (${ids}). ` +
    'Both will appear under the same name in the version view and in the report - only the Test ID tells them apart.',
    { note: 'Re-importing a file with this title into that version will no longer be able to tell the two apart, ' +
        'and will create a third verification instead of updating one. Give this one a distinct name if it is not deliberate.',
      confirmLabel: 'Use this name anyway', danger: false });
}

// Convert a verification between STANDARD and SETUP_TRACKED.
async function convertTest(id, to) {
  if (to === 'STANDARD') {
    const ok = await confirmDialog('Convert to standard test?',
      'This removes the setups table and all its rows. The verification, its fields and steps are kept.',
      { confirmLabel: 'Convert' });
    if (!ok) return;
  }
  try {
    await API.tests.convert(id, to);
    toast(to === 'SETUP_TRACKED' ? 'Now a setup-tracked test - add its setups' : 'Converted to standard test', 'success');
    closeModal();
    openEditTestModal(id);
  } catch (err) { toast(err.message, 'error'); }
}

// Read-only setups matrix + coverage (for the View modal & tracker page).
function setupMatrixHtml(test) {
  const cols = test.setupColumns || [];
  const setups = test.setups || [];
  const cov = test.setupCoverage || { passed: 0, total: setups.length };
  if (!cols.length && !setups.length) return '<p class="text-muted text-sm">No setups defined yet.</p>';
  const sIdx = statusColIndex(cols), tIdx = testerColIndex(cols);
  return `
    <div style="margin-bottom:10px">${progressBar(cov.passed || 0, cov.total || 0)}</div>
    <div style="overflow-x:auto;border:1px solid var(--border-subtle);border-radius:var(--radius)">
      <table class="steps-table">
        <thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
        <tbody>
          ${setups.map(s => `<tr>${cols.map((c, ci) =>
            ci === sIdx
              ? `<td>${s.status ? badge(s.status) : '<span class="text-muted">-</span>'}</td>`
              : ci === tIdx
              ? `<td>${esc(s.testerName || '')}</td>`
              : `<td>${esc((s.data && s.data[c]) || '')}</td>`
          ).join('')}</tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

async function createTest() {
  const title = document.getElementById('nt-title').value.trim();
  if (!title) { toast('Title required', 'error'); return; }

  // Guard the "blocked" state in case the disabled-looking button is clicked.
  const clash = newTestCollision();
  if (clash.blocked) { toast(clash.reason, 'error'); return; }

  const tags  = document.getElementById('nt-tags').value.split(',').map(t => t.trim()).filter(Boolean);
  const steps = collectSteps('nt-steps-list');
  const type  = document.querySelector('input[name="nt-type"]:checked')?.value || 'STANDARD';

  const payload = {
    title,
    path:          document.getElementById('nt-path').value.trim(),
    tags,
    configuration: document.getElementById('nt-config').value.trim(),
    files:         document.getElementById('nt-files').value.trim(),
    description:   document.getElementById('nt-desc').value.trim(),
    preconditions: document.getElementById('nt-precond').value.trim(),
    notes:         document.getElementById('nt-notes').value.trim(),
    steps,
    type,
    // Fields the form has no inputs for, kept when duplicating (null otherwise).
    ...(_ntCarryFields || {}),
  };
  if (type === 'SETUP_TRACKED') {
    const c = collectSetupData('nt-setup-editor');
    if (!await confirmSetupIdRenames(c)) return;
    payload.setupColumns = c.columns;
    payload.setupMeta = c.meta;
    payload.setups = c.setups;
  }

  // Optional: link the new verification straight into a chosen version.
  const linkVersionId = document.getElementById('nt-link-version')?.value || '';
  const linkVersionName = document.getElementById('nt-link-version')?.selectedOptions?.[0]?.textContent || 'that version';
  if (linkVersionId && !await confirmSameTitleInVersion(linkVersionId, title, linkVersionName)) return;

  // A caller that owns the screen behind this modal refreshes itself; everyone
  // else falls back to re-rendering the library.
  const onCreated = _ntOnCreated;
  const settle = (created) => { _ntOnCreated = null; if (onCreated) onCreated(created); else afterTestMutation(); };

  try {
    const created = await API.tests.create(payload);
    if (linkVersionId && created?.id) {
      try {
        await API.tests.addToVersion(linkVersionId, { testDefId: created.id });
      } catch (err) {
        // The definition was created; only the version link failed. Keep the
        // verification and tell the user rather than swallowing it.
        closeModal();
        toast(`Verification created, but linking to the version failed: ${err.message}`, 'error');
        settle(created);
        return;
      }
    }
    closeModal();
    toast(linkVersionId ? 'Verification created and linked to the version' : 'Verification created', 'success');
    settle(created);
  } catch (err) { toast(err.message, 'error'); }
}

async function openEditTestModal(testId) {
  const test = await API.tests.get(testId);
  const isTracked = test.type === 'SETUP_TRACKED';
  _etLink = null;   // discard any state left from the last verification edited
  openModal(`Edit: ${test.title}`, `
    <div class="type-banner">
      <span>${isTracked
        ? `<span class="tag">Setup-tracked</span> ${(test.setupCoverage?.passed || 0)}/${(test.setupCoverage?.total || 0)} setups passed`
        : '<span class="text-muted text-sm">Standard verification</span>'}</span>
      ${isTracked
        ? `<button type="button" class="btn-ghost btn-sm" onclick="convertTest('${testId}','STANDARD')">Convert to standard</button>`
        : `<button type="button" class="btn-ghost btn-sm" onclick="convertTest('${testId}','SETUP_TRACKED')">Convert to setup-tracked</button>`}
    </div>
    <div class="form-grid">
      <div class="field-group span-2">
        <label for="et-title">Title</label>
        <input type="text" id="et-title" value="${esc(test.title)}">
      </div>
      <div class="field-group">
        <label for="et-path">Path</label>
        <input type="text" id="et-path" value="${esc(test.path || '')}">
      </div>
      <div class="field-group">
        <label for="et-tags">Tags</label>
        <input type="text" id="et-tags" value="${esc((test.tags || []).join(', '))}">
      </div>
      <div class="field-group span-2">
        <label for="et-config">Configuration</label>
        <textarea id="et-config" rows="2">${esc(test.configuration || test.configurations || '')}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="et-files">Files</label>
        <textarea id="et-files" rows="1">${esc(test.files || '')}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="et-desc">Description</label>
        <textarea id="et-desc" rows="2">${esc(test.description || '')}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="et-precond">Pre conditions</label>
        <textarea id="et-precond" rows="2">${esc(test.preconditions || '')}</textarea>
      </div>
      <div class="field-group span-2">
        <label for="et-notes">Notes</label>
        <textarea id="et-notes" rows="2">${esc(test.notes || '')}</textarea>
      </div>
    </div>
    <div class="divider"></div>
    <h4 class="h-card" style="margin-bottom:10px">Steps</h4>
    <div id="et-steps-list">
      ${(test.steps || []).map(s => stepRowHTML('et-steps-list', s.action, s.expectedResult || '')).join('')}
    </div>
    <button class="btn-ghost" onclick="addStepRow('et-steps-list')">${ICONS.plus} Add Step</button>

    ${isTracked ? `
      <div class="divider"></div>
      <h4 class="h-card" style="margin-bottom:6px">Setups</h4>
      <p class="text-muted text-sm" style="margin-bottom:10px">Each row is one setup/condition this verification must be performed under.</p>
      <div id="et-setup-editor"></div>` : ''}

    <div class="divider"></div>
    <h4 class="h-card" style="margin-bottom:6px">Linked versions <span class="label-hint">optional</span></h4>
    <p class="text-muted text-sm" style="margin-bottom:10px">A verification belongs to one project and can be linked
      to any number of its open versions. Each row below is one link: change its <b>version</b> to move the link,
      change its <b>project</b> to move the whole verification (which drops its links to the old project), or remove
      the row to unlink. Anything that would delete recorded results is confirmed before it is saved.</p>
    <div id="et-link-rows"><p class="text-muted text-sm" style="margin:0">Loading…</p></div>
    <button type="button" class="btn-ghost" onclick="etLinkAddRow()">${ICONS.plus} Add version</button>

    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Cancel</button>
      <button class="btn-primary" onclick="saveTest('${testId}', ${isTracked})">Save Changes</button>
    </div>`, { wide: isTracked, onOpen: () => {
      renumberSteps('et-steps-list');
      growAllSteps('et-steps-list');
      if (isTracked) { initSetupModel('et-setup-editor', test.setupColumns, test.setups); renderSetupEditor('et-setup-editor'); }
      loadEtLinkEditor(test.links || []);
    } });
}

async function saveTest(id, isTracked = false) {
  const steps = collectSteps('et-steps-list');
  const tags  = document.getElementById('et-tags').value.split(',').map(t => t.trim()).filter(Boolean);
  const payload = {
    title:         document.getElementById('et-title').value.trim(),
    path:          document.getElementById('et-path').value.trim(),
    tags,
    configuration: document.getElementById('et-config').value.trim(),
    files:         document.getElementById('et-files').value.trim(),
    description:   document.getElementById('et-desc').value.trim(),
    preconditions: document.getElementById('et-precond').value.trim(),
    notes:         document.getElementById('et-notes').value.trim(),
    steps,
  };
  if (isTracked) {
    const c = collectSetupData('et-setup-editor');
    if (!await confirmSetupIdRenames(c)) return;
    payload.setupColumns = c.columns;
    payload.setupMeta = c.meta;
    payload.setups = c.setups;
  }
  // Version links: diff the rows editor against what the verification opened
  // with, and get consent for anything destructive BEFORE the save - the confirm
  // dialog reuses the modal body, so nothing may be read from the form after it
  // (which is also why the whole payload above is already collected).
  let plan = etLinkPlan();
  let removals = [];
  let linkNote = '';
  if (plan.remove.length) {
    // Only GETs, so the form is still on screen: a failure here can bail out
    // without losing anything, and the user can just hit Save again.
    try { removals = await etResolveRemovals(id, plan.remove); }
    catch (err) { toast(`Couldn't check the current version links: ${err.message}`, 'error'); return; }
    if (!await confirmLinkChanges(plan, removals)) {
      // Declining cancels the LINK changes only - the edits to the verification
      // itself are still saved, so a "no" to unlinking never costs the user their
      // typed work. The additions go with them: a switch is one move, and applying
      // half of it would leave the verification linked to both versions.
      plan = { add: [], remove: [] };
      removals = [];
      linkNote = ' · version links left unchanged';
    }
  }

  try {
    const saved = await API.tests.update(id, payload);

    try {
      linkNote = await applyLinkPlan(id, plan, removals) || linkNote;
    } catch (err) {
      // The edit was saved; only the link changes fell over - and some of them
      // may already have gone through, so say so rather than implying nothing did.
      closeModal();
      toast(`Verification saved, but changing its version links failed: ${err.message}`, 'error');
      afterTestMutation();
      return;
    }

    closeModal();
    const ar = saved?.autoReset;
    if (ar && ar.verifications) {
      // Editing steps/setups invalidated already-signed runs in open versions.
      toast(`Verification saved · reset to Not Started in ${ar.verifications} verification${ar.verifications === 1 ? '' : 's'} across ${ar.versions} open version${ar.versions === 1 ? '' : 's'}${linkNote}`, 'success');
    } else {
      toast(`Verification saved${linkNote}`, 'success');
    }
    afterTestMutation();
  } catch (err) { toast(err.message, 'error'); }
}

async function deleteTest(id) {
  const ok = await confirmDialog('Delete verification?',
    'This permanently deletes the verification definition. This cannot be undone.',
    { confirmLabel: 'Delete' });
  if (!ok) return;
  try {
    await API.tests.delete(id);
    toast('Verification deleted', 'info');
    renderTests(currentTestLibraryFilter());
  } catch (err) { toast(err.message, 'error'); }
}

// ── Verification Execution Workspace ─────────────────────────────────────────
// A step-first execution surface: sticky identity + progress header, a setup
// briefing, a preconditions instruction panel, one card per step (single-click
// status, inline note, inline evidence), a step navigator, and a review-and-sign
// flow.
//
// Setup-tracked verifications execute PER SETUP: step results / notes / evidence /
// summary / deviations are scoped per setup in _exec.bySetup[key] (key = setupId,
// or '__none__' for a standard verification's single setup-less run); switching
// the setup picker swaps the working set, and each setup finalises into its own
// execution (keyed by setupId). Signing one setup moves on to the next setup that
// still needs a run, and only leaves for the version view once none is left.
// In-progress marks are autosaved as drafts (server-side, separate
// executionDrafts collection) so they survive navigation - they're loaded on open
// and deleted once the run is signed.
//
// Data contract is unchanged: step results map Pass/Fail/Blocked/Not Tested →
// PASS/FAIL/BLOCKED/NOT_TESTED; per-step evidence uploads after create carry a
// "Step N - …" description; the overall result is derived (and overridable).

let _exec = null;

const STEP_STATES = [
  { r: 'PASS',       label: 'Pass' },
  { r: 'FAIL',       label: 'Fail' },
  { r: 'BLOCKED',    label: 'Blocked' },
  { r: 'NOT_TESTED', label: 'Not Tested' },
];

function _testerName()    { return currentUser?.name || currentUser?.username || 'Tester'; }
function _testerInitials() {
  return _testerName().split(/\s+/).map(w => w[0] || '').slice(0, 2).join('').toUpperCase() || '?';
}
function _stepIdByIdx(i)  { return _exec.steps[i]?.id; }

// Per-setup working state. key = setupId, or '__none__' for a standard
// verification, whose single run belongs to no setup.
function _setupKey(id) { return id || '__none__'; }
function curState()    { return _exec.bySetup[_setupKey(_exec.currentSetupId)]; }
function _stepStates() { return Object.values(curState().stepState); }

// ── Execution timing ──────────────────────────────────────────────────────────
// We accrue the wall-clock time the execution screen is open for a verification,
// banked PER SELECTED SETUP, to later compute its average execution time. A "live
// segment" runs from _exec.segmentStart; flushExecTiming() folds it into the
// current setup's accumulatedMs and re-baselines, so it can be called repeatedly
// (autosave, setup switch, leave, sign) without double-counting. Only the time a
// setup is the selected one counts toward that setup; switching setups (or leaving)
// closes the segment. Note: drafts are shared per (versionTest, setup) - if two
// users have the same run open at once, each banks against its own baseline and the
// last draft write wins, so time may be under/over-counted in that rare case.
function flushExecTiming() {
  if (!_exec || _exec.segmentStart == null) return;
  const now = Date.now();
  const st = curState();
  st.accumulatedMs = (st.accumulatedMs || 0) + (now - _exec.segmentStart);
  _exec.segmentStart = now;
}

// Persist the current setup's draft when the page is hidden (tab close / switch),
// banking the open segment first - with keepalive so the request survives a tab
// close. Timing then PAUSES (segmentStart = null) so hours spent in a background
// tab are never banked into the execution-time average; it resumes from the
// moment the tab becomes visible again. SPA navigation away is covered by
// navigate()'s leave hook (app.js) and the immediate save on each recorded result.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushExecTiming();
    if (_exec) _exec.segmentStart = null;   // pause while hidden
    saveDraftNow({ keepalive: true });
  } else if (_exec && _exec.segmentStart == null) {
    _exec.segmentStart = Date.now();        // resume on return
  }
});

async function renderTestExecute(params = {}) {
  const { versionTestId, versionId, projectId, setupId } = params;
  const el = document.getElementById('page-test-execute');
  el.innerHTML = skeletonPage();

  document.querySelectorAll('.page').forEach(p => { p.classList.remove('active'); p.classList.add('hidden'); });
  el.classList.remove('hidden'); el.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === 'projects'));

  try {
    const vTests = await API.tests.forVersion(versionId);
    const vt = vTests.find(v => v.id === versionTestId);
    if (!vt) throw new Error('Version test not found');

    const test = vt.test;
    const steps = test?.steps || [];

    // A setup-tracked verification with no setups can't be executed - a run would
    // roll up to NOT_STARTED and never appear anywhere. Send the user to fix it.
    if (test?.type === 'SETUP_TRACKED' && !(test.setups || []).length) {
      el.innerHTML = `<div class="page-body">${emptyState('No setups defined yet',
        'This setup-tracked verification has no setups, so there is nothing to execute. Add its setups first.', {
          action: { label: 'Add setups', icon: ICONS.edit, onclick: `openEditTestModal('${test.id}')` },
        })}
        <div style="text-align:center;margin-top:8px"><a href="#" onclick="navigate('version-detail',{projectId:'${projectId}',versionId:'${versionId}'});return false">${ICONS.arrowL} Back to version</a></div>
      </div>`;
      return;
    }

    const execHistory = await API.executions.list(versionTestId);
    // Software version is derived from the version this verification belongs to
    // (not entered by hand) - recorded on the execution for the audit trail.
    const version = await API.projects.getVersion(projectId, versionId).catch(() => null);
    // Shared in-progress drafts (per setup) for this verification - any user may
    // have started or edited them; the signer becomes the recorded performer.
    const drafts = await API.executions.drafts(versionTestId).catch(() => []);

    // Name the record in the browser tab, so several open executions are told apart.
    setPageDetail(test?.testId || '');

    // Remember this verification so the dashboard can offer "jump back in".
    recordRecentVerification({
      versionTestId, versionId, projectId,
      testId: test?.testId, title: test?.title,
    });

    const setups       = (test?.type === 'SETUP_TRACKED') ? (test.setups || []) : [];
    const setupColumns = test?.setupColumns || [];

    // Latest signed-execution result per setup in THIS version, and which setups
    // already have an in-progress draft - used by the "Setups in this version"
    // overview to show what's still to perform. execHistory is sorted newest-first.
    const execBySetup = {};
    for (const ex of execHistory) {
      if (ex.setupId && !(ex.setupId in execBySetup)) execBySetup[ex.setupId] = ex.result;
    }

    _exec = {
      ids: { versionTestId, versionId, projectId },
      vt, test, steps, setups, setupColumns,
      swVersion: version?.name || '',
      // Deep-link: open the requested setup if it exists, else the first one.
      currentSetupId: (setupId && setups.some(s => s.setupId === setupId)) ? setupId : (setups[0]?.setupId || null),
      bySetup: {},          // key → { stepState, generalEvidence, summary, deviations }
      execBySetup,
    };

    // Build per-setup working state, seeded from any saved draft.
    const draftByKey = {};
    for (const d of (drafts || [])) draftByKey[_setupKey(d.setupId)] = d;
    // Every setup of a setup-tracked verification is a run of its own; a standard
    // verification has the one setup-less run. There is nothing in between - a run
    // recorded against no setup would belong to no unit and never show anywhere.
    const keys = setups.length ? setups.map(s => s.setupId) : ['__none__'];
    for (const key of keys) {
      const d = draftByKey[key];
      const stepState = {};
      for (const s of steps) {
        const sr = d?.stepResults?.find(x => x.stepId === s.id);
        stepState[s.id] = { result: sr?.result || null, actual: sr?.actual || '', evidence: [] };
      }
      _exec.bySetup[key] = {
        stepState,
        generalEvidence: [],
        summary: d?.summary || '',
        deviations: d?.deviations || '',
        accumulatedMs: d?.accumulatedMs || 0,   // time banked by earlier sessions
      };
    }

    // Start timing the current setup's on-screen segment (open / continue / re-execute).
    _exec.segmentStart = Date.now();

    const tracked = setups.length > 0;
    el.innerHTML = `
      ${execHeaderHtml(test, vt)}
      ${setupBriefingHtml()}
      <div class="exec-workspace" id="exec-layout">
        <div class="exec-main">
          ${preExecInfoHtml(test)}
          ${steps.length ? `
            <div class="steps-head">
              <span class="card-title">Test Steps</span>
              <div class="btn-row">
                <span class="t-meta">${steps.length} step${steps.length === 1 ? '' : 's'}${tracked ? ' · recorded per setup' : ''} · single-click to record</span>
                <button class="btn-secondary btn-sm" id="pass-remaining-btn" onclick="passRemainingSteps()" title="Mark every step without a result as Pass${tracked ? ' (this setup only)' : ''}">${ICONS.check} Mark steps as passed</button>
              </div>
            </div>
            <div class="steps-colhead" aria-hidden="true">
              <span></span>
              <span>Action</span>
              <span class="col-expected">Expected result</span>
            </div>
            <div class="exec-steps" id="exec-steps">
              ${steps.map((s, i) => stepCardHtml(s, i)).join('')}
            </div>`
            : '<div class="card"><p class="text-muted text-sm">This verification has no defined steps. Record the overall result via Review &amp; Sign.</p></div>'}
          <div class="completion-panel hidden" id="exec-completion"></div>
        </div>
        ${execSideHtml(execHistory)}
      </div>`;

    renderBriefingGrid();
    hydrateSteps();          // reflect saved-draft results onto the cards
    updateExecProgress();
    renderGeneralEvidence();
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

// ── Draft autosave ────────────────────────────────────────────────────────────
let _draftTimer = null;

function buildDraftPayload() {
  flushExecTiming();   // bank on-screen time up to now before persisting
  const st = curState().stepState;
  const stepResults = _exec.steps
    .map(s => ({ stepId: s.id, result: st[s.id].result, actual: st[s.id].actual || '' }))
    .filter(r => r.result || r.actual);
  return {
    versionTestId: _exec.ids.versionTestId,
    setupId: _exec.currentSetupId || null,
    stepResults,
    summary: curState().summary || '',
    deviations: curState().deviations || '',
    accumulatedMs: curState().accumulatedMs || 0,
  };
}

function scheduleDraftSave() { clearTimeout(_draftTimer); _draftTimer = setTimeout(saveDraftNow, 500); }

// Best-effort persistence of the current setup's in-progress marks. A payload with
// no step results, summary, deviations AND no banked time (e.g. from just opening a
// setup and immediately leaving) is not persisted, so merely visiting a setup never
// creates a phantom draft that would misread as "in progress" in the version view.
// Once any on-screen time has accrued, the draft is saved so that time survives.
function draftIsEmpty(p) {
  return (!p.stepResults || p.stepResults.length === 0) && !p.summary && !p.deviations
    && !(p.accumulatedMs > 0);
}

// Tracks the in-flight save so signing can wait for it (a save landing after the
// server deleted the drafts would resurrect the run as a phantom "In progress").
let _draftInflight = null;
let _draftFailures = 0;

function setDraftStatus(state) {
  const el = document.getElementById('draft-status');
  if (!el) return;
  const map = {
    saving: ['Saving…', ''],
    saved:  ['Autosaved', 'ok'],
    error:  ['Autosave failed - retrying on next change', 'err'],
  };
  const [label, cls] = map[state] || ['', ''];
  el.textContent = label;
  el.className = `draft-status text-sm ${cls === 'err' ? 'text-fail' : 'text-muted'}`;
}

async function saveDraftNow(extra) {
  clearTimeout(_draftTimer);
  if (!_exec || _exec.signing) return;
  if (!document.getElementById('page-test-execute')?.classList.contains('active')) return;
  const payload = buildDraftPayload();
  if (draftIsEmpty(payload)) return;
  setDraftStatus('saving');
  _draftInflight = API.executions.saveDraft(payload, extra)
    .then(() => { _draftFailures = 0; setDraftStatus('saved'); })
    .catch(() => {
      // Drafts are best-effort, but silent failure isn't: surface it once after
      // a few consecutive misses (e.g. server down) so work isn't lost unknowingly.
      setDraftStatus('error');
      if (++_draftFailures === 3) toast('Autosave is failing - check your connection before leaving this page', 'error');
    });
  try { await _draftInflight; } finally { _draftInflight = null; }
}

// ── Sticky header ─────────────────────────────────────────────────────────────
function execHeaderHtml(test, vt) {
  return `
    <div class="exec-header">
      <div class="exec-header-top">
        <div class="breadcrumbs">
          <a href="#/projects" onclick="navigate('projects');return false">Projects</a>
          ${ICONS.chevR}
          <a href="#" onclick="navigate('project-versions',{projectId:'${_exec.ids.projectId}'});return false">Versions</a>
          ${ICONS.chevR}
          <a href="#" onclick="navigate('version-detail',{projectId:'${_exec.ids.projectId}',versionId:'${_exec.ids.versionId}'});return false">${esc(_exec.swVersion || 'Version')}</a>
          ${ICONS.chevR}
          <span>${esc(test?.testId || 'Execute')}</span>
        </div>
      </div>
      <div class="exec-header-main">
        <span class="exec-id-chip">${esc(test?.testId || '-')}</span>
        <span class="exec-title">${esc(test?.title || 'Execute Verification')}</span>
        <span id="exec-status-badge">${badge(vt.status)}</span>
        <div class="exec-header-context">
          ${_exec.swVersion ? `
          <div class="exec-tester" title="Software version under verification (from this version)">
            ${ICONS.folder} ${esc(_exec.swVersion)}
          </div>` : ''}
          <span id="draft-status" class="draft-status text-sm text-muted" aria-live="polite"></span>
          <div class="exec-tester" title="Tester (signs this execution)">
            <span class="user-avatar">${_testerInitials()}</span>${esc(_testerName())}
          </div>
          <button class="btn-primary" id="exec-sign-btn" onclick="openReviewAndSign()">${ICONS.sign} Review &amp; Sign</button>
        </div>
      </div>
      ${test?.description ? `<p class="exec-desc text-secondary">${esc(test.description)}</p>` : ''}
      <div class="exec-progress" id="exec-progress"></div>
    </div>`;
}

function progressStripHtml() {
  const states = _stepStates();
  const total = states.length;
  const pass    = states.filter(s => s.result === 'PASS').length;
  const fail    = states.filter(s => s.result === 'FAIL').length;
  const blocked = states.filter(s => s.result === 'BLOCKED').length;
  const recorded = states.filter(s => s.result).length;
  const left = total - recorded;
  const pct = (n) => total ? (n / total * 100).toFixed(2) : 0;
  const restCount = total - pass - fail - blocked;   // not_tested + unrecorded

  return `
    <div class="seg-bar" title="${recorded}/${total} recorded">
      ${pass    ? `<div class="seg-pass" style="width:${pct(pass)}%"></div>` : ''}
      ${fail    ? `<div class="seg-fail" style="width:${pct(fail)}%"></div>` : ''}
      ${blocked ? `<div class="seg-blocked" style="width:${pct(blocked)}%"></div>` : ''}
      ${restCount ? `<div class="seg-rest" style="width:${pct(restCount)}%"></div>` : ''}
    </div>
    <div class="exec-progress-stats">
      <span class="exec-stat"><span class="exec-recorded">${recorded}/${total}</span> recorded</span>
      <span class="exec-stat"><span class="dot pass"></span><b>${pass}</b> Pass</span>
      <span class="exec-stat"><span class="dot fail"></span><b>${fail}</b> Fail</span>
      <span class="exec-stat"><span class="dot blocked"></span><b>${blocked}</b> Blocked</span>
      <span class="exec-stat"><span class="dot left"></span><b>${left}</b> left</span>
    </div>`;
}

// ── Setup briefing ────────────────────────────────────────────────────────────
// A compact, horizontal metadata strip pinned directly under the execution
// header - it reflects the setup currently selected in the right-hand "Setups in
// this version" navigator (the single, authoritative selector). It carries no
// controls of its own; switching setups happens in the sidebar.
function setupBriefingHtml() {
  return `
    <div class="briefing-strip" id="briefing-grid" aria-label="Setup briefing"></div>`;
}

function briefingItem(label, valueHtml, opts = {}) {
  return `
    <div class="briefing-item${opts.wide ? ' wide' : ''}">
      <div class="briefing-label">${esc(label)}</div>
      <div class="briefing-value${opts.mono ? ' mono' : ''}">${valueHtml}</div>
    </div>`;
}

// Descriptive setup columns (everything that isn't the Test ID, Status, or
// Tester column) - used by both the briefing strip and the sidebar navigator.
function setupDetailText(s) {
  const cols = _exec.setupColumns;
  const sIdx = statusColIndex(cols), idIdx = idColIndex(cols), tIdx = testerColIndex(cols);
  return cols
    .map((c, i) => ({ c, i }))
    .filter(({ i }) => i !== sIdx && i !== idIdx && i !== tIdx)
    .map(({ c }) => (s.data && s.data[c]) || '')
    .filter(Boolean).join(' · ');
}

function setupTesterName(s) {
  return s.testerName || '';
}

function renderBriefingGrid() {
  const grid = document.getElementById('briefing-grid');
  if (!grid) return;
  let html = '';

  if (_exec.setups.length) {
    const s = _exec.setups.find(x => x.setupId === _exec.currentSetupId);
    if (s) {
      const cols = _exec.setupColumns.length ? _exec.setupColumns : Object.keys(s.data || {});
      const sIdx = statusColIndex(cols), tIdx = testerColIndex(cols);
      // The briefing describes the setup only. Its verdict (Status) and signer
      // (Tester) are runtime outcomes - recorded via Review & Sign, not shown here.
      html = cols.map((c, i) => {
        if (i === sIdx || i === tIdx) return '';
        const raw = (s.data && s.data[c]) || '';
        const value = raw ? esc(raw) : '<span class="text-muted">-</span>';
        return briefingItem(c, value, { wide: raw.length > 42 });
      }).join('');
    }
  }
  // For non-setup-tracked verifications the strip stays empty: their
  // Configuration / Files live in the "Before you begin" card (see
  // preExecInfoHtml), and an empty .briefing-strip hides itself.
  grid.innerHTML = html;
}

// Switch the setup being executed: persist what we're leaving, then load the
// chosen setup's own results / notes / evidence into the cards. `newId` is the
// setupId to switch to (null only for a standard verification's single run).
async function onSetupChange(newId) {
  await saveDraftNow();          // banks the open segment to the setup we're leaving
  _exec.currentSetupId = newId || null;
  _exec.segmentStart = Date.now(); // the newly selected setup starts accruing from now

  const cont = document.getElementById('exec-steps');
  if (cont) cont.innerHTML = _exec.steps.map((s, i) => stepCardHtml(s, i)).join('');
  const sum = document.getElementById('exec-summary'); if (sum) sum.value = curState().summary || '';
  const dev = document.getElementById('exec-dev');     if (dev) dev.value = curState().deviations || '';

  renderBriefingGrid();
  hydrateSteps();
  renderGeneralEvidence();
  _exec.currentStep = 0;
  updateExecProgress();
}

// Reflect the current setup's stored state onto the step cards.
function hydrateSteps() {
  const st = curState().stepState;
  _exec.steps.forEach((s, i) => {
    applyStepResult(s.id, i, st[s.id].result);
    const ta = document.querySelector(`#note-extra-${i} textarea`);
    if (ta) ta.value = st[s.id].actual || '';
    if (st[s.id].actual) {
      document.getElementById('note-extra-' + i)?.classList.remove('hidden');
      document.getElementById('note-toggle-' + i)?.classList.add('on');
    }
    renderStepEvidence(i);
  });
}

// ── Pre-execution briefing ──────────────────────────────────────────────────
// One uniform "Before you begin" card. Preconditions, Configuration, and Files
// are equal, must-know-before-you-start context, so they share a single
// presentation - none is emphasised over the others. The Description is not one
// of them: it introduces the verification and is shown under its title in the
// header (see execHeaderHtml). Renders only the fields that are present;
// returns '' when there are none.
function preExecInfoHtml(test) {
  const t = test || {};
  const rows = [
    ['Preconditions', t.preconditions],
    ['Configuration', t.configuration],
    ['Files', t.files],
  ].filter(([, v]) => v && String(v).trim());
  if (!rows.length) return '';
  return `
    <div class="preexec-card">
      ${rows.map(([label, value]) => `
        <div class="preexec-row">
          <div class="preexec-label">${esc(label)}</div>
          <div class="preexec-value">${esc(value)}</div>
        </div>`).join('')}
    </div>`;
}

// ── Step cards ──────────────────────────────────────────────────────────────
function stepCardHtml(s, i) {
  const stepId = s.id;
  return `
    <div class="step-card" id="step-card-${i}" data-step-id="${esc(stepId)}" data-idx="${i}">
      <div class="step-grid">
        <span class="step-num">${s.order || i + 1}</span>
        <div class="step-col step-col-action">
          <div class="step-col-label">Action</div>
          <div class="step-col-body">${esc(s.action)}</div>
        </div>
        <div class="step-col step-col-expected">
          <div class="step-col-label">Expected result</div>
          <div class="step-col-body">${s.expectedResult ? esc(s.expectedResult) : '<span class="text-muted">—</span>'}</div>
        </div>
      </div>
      <div class="step-actionbar">
        <div class="step-status-row">
          ${STEP_STATES.map(st => `
            <button class="step-status-btn" data-r="${st.r}" onclick="setStepResult('${esc(stepId)}','${st.r}',${i})">
              <span class="dot"></span>${st.label}
            </button>`).join('')}
        </div>
        <div class="step-toggles">
          <button class="step-toggle-btn" id="note-toggle-${i}" onclick="toggleStepExtra(${i},'note')">${ICONS.edit} Note</button>
          <button class="step-toggle-btn" id="ev-toggle-${i}" onclick="toggleStepExtra(${i},'ev')">${ICONS.upload} Evidence</button>
        </div>
      </div>
      <div class="step-extra step-note hidden" id="note-extra-${i}">
        <textarea placeholder="Observations / actual result for this step…" oninput="onStepNoteInput(${i}, this.value)" onchange="saveDraftNow()"></textarea>
      </div>
      <div class="step-extra step-evidence hidden" id="ev-extra-${i}">
        <div class="step-evidence-drop"
          onclick="document.getElementById('step-file-${i}').click()"
          ondragover="event.preventDefault();this.classList.add('drag-over')"
          ondragleave="this.classList.remove('drag-over')"
          ondrop="onStepEvidenceDrop(event,${i})">
          ${ICONS.upload} Drop files or click to attach evidence for this step
        </div>
        <input type="file" id="step-file-${i}" multiple class="hidden" onchange="onStepEvidencePick(event,${i})">
        <div class="ev-thumbs" id="ev-thumbs-${i}"></div>
      </div>
    </div>`;
}

function onStepNoteInput(i, val) {
  curState().stepState[_stepIdByIdx(i)].actual = val;
  scheduleDraftSave();
}

// Set a step's result and reflect it on its card (no toggle, no progress refresh -
// callers refresh progress so a batch can update once).
function applyStepResult(stepId, i, result) {
  curState().stepState[stepId].result = result;
  const card = document.getElementById('step-card-' + i);
  if (!card) return;
  card.querySelectorAll('.step-status-btn').forEach(b => b.classList.toggle('active', result && b.dataset.r === result));
  card.classList.remove('is-pass', 'is-fail', 'is-blocked');
  if (result === 'PASS') card.classList.add('is-pass');
  else if (result === 'FAIL') card.classList.add('is-fail');
  else if (result === 'BLOCKED') card.classList.add('is-blocked');
}

function setStepResult(stepId, result, i) {
  const cur = curState().stepState[stepId].result;
  applyStepResult(stepId, i, cur === result ? null : result);   // click active again → clear
  _exec.currentStep = i;
  updateExecProgress();
  saveDraftNow();
}

// Mark every step (in the CURRENT setup) that has no result yet as Pass. Steps
// already recorded are left untouched, so the order of recording a failure and
// clicking this button doesn't matter.
function passRemainingSteps() {
  const st = curState().stepState;
  let n = 0;
  _exec.steps.forEach((s, i) => {
    if (!st[s.id].result) { applyStepResult(s.id, i, 'PASS'); n++; }
  });
  updateExecProgress();
  if (n) saveDraftNow();
  toast(n ? `Marked ${n} remaining step${n === 1 ? '' : 's'} as Pass` : 'No remaining steps to mark', n ? 'success' : 'info');
}

function toggleStepExtra(i, kind) {
  const extra  = document.getElementById((kind === 'note' ? 'note-extra-' : 'ev-extra-') + i);
  const toggle = document.getElementById((kind === 'note' ? 'note-toggle-' : 'ev-toggle-') + i);
  const willShow = extra.classList.contains('hidden');
  extra.classList.toggle('hidden', !willShow);
  toggle.classList.toggle('on', willShow);
  if (willShow && kind === 'note') extra.querySelector('textarea')?.focus();
}

// ── Per-step evidence (current setup, in-memory until sign) ───────────────────
function onStepEvidencePick(e, i) { addStepEvidence(i, e.target.files); }
function onStepEvidenceDrop(e, i) {
  e.preventDefault();
  document.querySelector(`#ev-extra-${i} .step-evidence-drop`)?.classList.remove('drag-over');
  addStepEvidence(i, e.dataTransfer.files);
}
function addStepEvidence(i, files) {
  curState().stepState[_stepIdByIdx(i)].evidence.push(...files);
  renderStepEvidence(i);
  updateExecProgress();
}
function removeStepEvidence(i, idx) {
  curState().stepState[_stepIdByIdx(i)].evidence.splice(idx, 1);
  renderStepEvidence(i);
  updateExecProgress();
}
function renderStepEvidence(i) {
  const list = document.getElementById('ev-thumbs-' + i);
  if (!list) return;
  const ev = curState().stepState[_stepIdByIdx(i)].evidence;
  list.innerHTML = ev.map((f, idx) => evThumbHtml(f, `removeStepEvidence(${i},${idx})`)).join('');
}

function evThumbHtml(f, onRemove) {
  const ext = (f.name.split('.').pop() || '?').toUpperCase();
  return `
    <div class="ev-thumb">
      <span class="tag ev-tag">${esc(ext)}</span>
      <span class="ev-name" title="${esc(f.name)}">${esc(f.name)}</span>
      <button class="icon-btn" style="padding:2px" aria-label="Remove file" onclick="${onRemove}">${ICONS.trash}</button>
    </div>`;
}

function _evidenceCount() {
  let n = curState().generalEvidence.length;
  for (const s of _stepStates()) n += s.evidence.length;
  return n;
}

// Unsent evidence across ALL setups of the open run (files live only in memory
// until Sign & Submit) - used by the leave guards in app.js and beforeunload.
function execHasUnsentEvidence() {
  if (!_exec) return false;
  for (const state of Object.values(_exec.bySetup)) {
    if (state.generalEvidence.length) return true;
    for (const s of Object.values(state.stepState)) if (s.evidence.length) return true;
  }
  return false;
}

function clearAllExecEvidence() {
  if (!_exec) return;
  for (const state of Object.values(_exec.bySetup)) {
    state.generalEvidence = [];
    for (const s of Object.values(state.stepState)) s.evidence = [];
  }
}

// Browser-level guard (tab close / refresh) for the same in-memory files.
window.addEventListener('beforeunload', (e) => {
  if (execHasUnsentEvidence()) { e.preventDefault(); e.returnValue = ''; }
});

// ── General (non-step) evidence - side panel, current setup ───────────────────
function onGeneralEvidencePick(e) { addGeneralEvidence(e.target.files); }
function onGeneralEvidenceDrop(e) {
  e.preventDefault();
  document.getElementById('general-ev-drop')?.classList.remove('drag-over');
  addGeneralEvidence(e.dataTransfer.files);
}
function addGeneralEvidence(files) {
  curState().generalEvidence.push(...files);
  renderGeneralEvidence();
  updateExecProgress();
}
function removeGeneralEvidence(idx) {
  curState().generalEvidence.splice(idx, 1);
  renderGeneralEvidence();
  updateExecProgress();
}
function renderGeneralEvidence() {
  const list = document.getElementById('general-ev-list');
  if (!list) return;
  list.innerHTML = curState().generalEvidence.map((f, idx) => evThumbHtml(f, `removeGeneralEvidence(${idx})`)).join('');
}

// ── Progress / navigator / completion ─────────────────────────────────────────
function updateExecProgress() {
  const strip = document.getElementById('exec-progress');
  if (strip) strip.innerHTML = progressStripHtml();

  const st = curState().stepState;
  _exec.steps.forEach((step, i) => {
    const chip = document.getElementById('nav-chip-' + i);
    if (!chip) return;
    const r = st[step.id].result;
    chip.classList.remove('is-pass', 'is-fail', 'is-blocked');
    if (r === 'PASS') chip.classList.add('is-pass');
    else if (r === 'FAIL') chip.classList.add('is-fail');
    else if (r === 'BLOCKED') chip.classList.add('is-blocked');
    chip.classList.toggle('current', i === _exec.currentStep);
  });

  const evCount = document.getElementById('exec-ev-count');
  if (evCount) evCount.textContent = _evidenceCount();

  const states = _stepStates();
  const hasSteps = states.length > 0;
  const allRecorded = hasSteps && states.every(s => s.result);
  // Signing requires EVERY step to be Pass or Fail - Blocked / Not Tested /
  // unrecorded steps block the sign-off (per setup).
  const canSign = !hasSteps || states.every(s => s.result === 'PASS' || s.result === 'FAIL');

  const panel = document.getElementById('exec-completion');
  if (panel) {
    if (hasSteps && canSign)       { panel.classList.remove('hidden'); panel.innerHTML = completionPanelHtml(); }
    else if (hasSteps && !canSign) { panel.classList.remove('hidden'); panel.innerHTML = signBlockedHtml(); }
    else                           { panel.classList.add('hidden'); }
  }

  const passBtn = document.getElementById('pass-remaining-btn');
  if (passBtn) passBtn.disabled = allRecorded || !hasSteps;

  const signBtn = document.getElementById('exec-sign-btn');
  if (signBtn) {
    signBtn.disabled = !canSign;
    signBtn.title = canSign ? 'Review & sign this setup' : 'Mark every step Pass or Fail to sign';
  }

  renderSetupOverview();
}

// Shown instead of the completion panel when steps still need a Pass/Fail.
function signBlockedHtml() {
  const st = curState().stepState;
  const pending = _exec.steps
    .map((s, i) => ({ s, i, r: st[s.id].result }))
    .filter(x => x.r !== 'PASS' && x.r !== 'FAIL');
  return `
    <div class="completion-head" style="border-top-color:var(--warn)">
      <div style="background:var(--warn-dim);color:var(--warn);width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;flex-shrink:0">${ICONS.alert}</div>
      <h3>Not ready to sign</h3>
    </div>
    <p class="text-sm text-secondary" style="margin-bottom:12px">
      ${pending.length} step${pending.length === 1 ? '' : 's'} still need a <b>Pass</b> or <b>Fail</b> result -
      Blocked, Not Tested and unrecorded steps can't be signed.
    </p>
    <div class="completion-issues">
      ${pending.map(x => `
        <div class="completion-issue">
          ${x.r ? badge(x.r) : '<span class="badge badge-not_started no-dot">Unmarked</span>'}
          <span class="text-secondary" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Step ${x.s.order || x.i + 1} - ${esc(x.s.action)}</span>
          <button class="btn-ghost btn-sm" onclick="scrollToStep(${x.i})">Go to step</button>
        </div>`).join('')}
    </div>`;
}

// ── Setup coverage overview (which setups still need performing) ──────────────
// Precedence mirrors the version view exactly (lib/rollup.js versionTestUnits /
// draftMarkStatus) - the two must agree on every setup's displayed state:
//   1. live draft marks override everything (a re-execution in progress shows
//      In progress / Blocked even over an earlier signed result),
//   2. otherwise the latest signed execution's result,
//   3. otherwise not performed.
// A bare draft with no marks (from just opening the setup) counts as nothing.
// The current session's marks live in bySetup[setupId].stepState, seeded from any
// saved draft, so draft marks are already reflected here.
function setupStatus(setupId) {
  const ss = _exec.bySetup[setupId]?.stepState;
  const results = ss ? Object.values(ss).map(s => s.result).filter(Boolean) : [];
  if (results.length) {
    // Same rule as rollup.js draftMarkStatus: a Blocked mark wins; any other
    // recorded mark (including Not Tested) reads as a run in progress.
    if (results.includes('BLOCKED')) return { kind: 'result', value: 'BLOCKED' };
    return { kind: 'progress' };
  }
  const signed = _exec.execBySetup[setupId];
  if (signed) return { kind: 'result', value: signed };
  return { kind: 'none' };
}

function renderSetupOverview() {
  const el = document.getElementById('setup-overview');
  if (!el) return;
  const setups = _exec.setups;
  const performed = setups.filter(s => _exec.execBySetup[s.setupId]).length;
  const passed    = setups.filter(s => _exec.execBySetup[s.setupId] === 'PASSED').length;

  // Preserve the list's scroll position: this re-renders on every setup switch,
  // and rebuilding innerHTML would otherwise snap the scrolled list back to the
  // top, throwing the user away from the setup they just clicked.
  const prevScroll = el.querySelector('.setup-ov-list')?.scrollTop || 0;

  el.innerHTML = `
    <div class="setup-ov-head">
      <span class="t-meta"><b class="tabular">${performed}</b>/${setups.length} performed${passed ? ` · ${passed} passed` : ''}</span>
    </div>
    <div class="setup-ov-list">
      ${setups.map(s => {
        const st = setupStatus(s.setupId);
        const chip = st.kind === 'result'   ? badge(st.value)
                   : st.kind === 'progress' ? '<span class="badge badge-in_progress">In progress</span>'
                   :                          '<span class="badge badge-not_started no-dot">Not performed</span>';
        const details = setupDetailText(s);
        const tester  = setupTesterName(s);
        return `
          <div class="setup-ov-item${s.setupId === _exec.currentSetupId ? ' current' : ''}"
               onclick="selectSetup('${escJs(s.setupId)}')" title="${esc(s.setupId)} - click to execute">
            <div class="setup-ov-top">
              <span class="setup-ov-id">${esc(s.setupId)}</span>
              ${chip}
            </div>
            ${details ? `<div class="setup-ov-detail" title="${esc(details)}">${esc(details)}</div>` : ''}
            ${tester ? `<div class="setup-ov-tester"><span class="setup-ov-tlabel">Tester</span>${esc(tester)}</div>` : ''}
          </div>`;
      }).join('')}
    </div>`;

  if (prevScroll) {
    const list = el.querySelector('.setup-ov-list');
    if (list) list.scrollTop = prevScroll;
  }
}

// Jump to a setup from the sidebar navigator - the single, authoritative
// selector for the run being executed.
async function selectSetup(setupId) {
  await onSetupChange(setupId || null);
}

function scrollToStep(i) {
  const card = document.getElementById('step-card-' + i);
  if (!card) return;
  _exec.currentStep = i;
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 900);
  updateExecProgress();
}

function deriveOverallResult() {
  const states = _stepStates();
  if (!states.length) return 'PASSED';
  if (states.some(s => s.result === 'FAIL')) return 'FAILED';
  if (states.some(s => s.result === 'BLOCKED')) return 'BLOCKED';
  if (states.every(s => s.result === 'PASS')) return 'PASSED';
  return 'IN_PROGRESS';
}

function _counts() {
  const states = _stepStates();
  return {
    total: states.length,
    pass:    states.filter(s => s.result === 'PASS').length,
    fail:    states.filter(s => s.result === 'FAIL').length,
    blocked: states.filter(s => s.result === 'BLOCKED').length,
    recorded: states.filter(s => s.result).length,
  };
}

function completionPanelHtml() {
  const c = _counts();
  const st = curState().stepState;
  const issues = _exec.steps
    .map((s, i) => ({ s, i, r: st[s.id].result }))
    .filter(x => x.r === 'FAIL' || x.r === 'BLOCKED');
  const overall = deriveOverallResult();
  return `
    <div class="completion-head">
      ${ICONS.check} <h3>All steps recorded</h3>
      <span style="margin-left:auto">${badge(overall)}</span>
    </div>
    <div class="completion-stats">
      <div class="comp-stat pass"><div class="v">${c.pass}</div><div class="l">Passed</div></div>
      <div class="comp-stat fail"><div class="v">${c.fail}</div><div class="l">Failed</div></div>
      <div class="comp-stat blocked"><div class="v">${c.blocked}</div><div class="l">Blocked</div></div>
      <div class="comp-stat"><div class="v">${_evidenceCount()}</div><div class="l">Evidence</div></div>
    </div>
    ${issues.length ? `
      <div class="completion-issues">
        <div class="t-label" style="margin-bottom:6px">Outstanding issues</div>
        ${issues.map(x => `
          <div class="completion-issue">
            ${badge(x.r)}
            <span class="text-secondary" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.s.action)}</span>
            <button class="btn-ghost btn-sm" onclick="scrollToStep(${x.i})">Go to step ${x.s.order || x.i + 1}</button>
          </div>`).join('')}
      </div>` : '<p class="text-sm text-secondary" style="margin-bottom:16px">No failures or blocks recorded.</p>'}
    <div class="btn-row">
      <button class="btn-primary" onclick="openReviewAndSign()">${ICONS.sign} Review &amp; Sign</button>
    </div>`;
}

// ── Side panel ────────────────────────────────────────────────────────────────
function execSideHtml(execHistory) {
  const navChips = _exec.steps.length
    ? `<div class="step-nav">${_exec.steps.map((s, i) =>
        `<div class="step-nav-chip" id="nav-chip-${i}" title="Step ${s.order || i + 1}" onclick="scrollToStep(${i})">${s.order || i + 1}</div>`).join('')}</div>`
    : '<p class="text-muted text-sm">No steps to navigate.</p>';

  const historyHtml = execHistory.length === 0
    ? '<p class="text-muted text-sm">No executions yet.</p>'
    : execHistory.map(ex => `
        <div class="exec-history-item">
          <div class="eh-top">${badge(ex.result)}<span class="t-meta">${relTimeTitled(ex.executedAt)}</span></div>
          ${ex.setupId ? `<div class="mono text-sm" style="margin-top:4px" title="Setup">${esc(ex.setupId)}</div>` : ''}
          <div class="text-sm" style="margin-top:5px">${esc(ex.executorName)}</div>
          ${ex.swVersion ? `<div class="mono">${esc(ex.swVersion)}</div>` : ''}
          ${ex.evidenceCount ? `<a href="#" class="t-meta" onclick="openEvidenceList('${ex.id}');return false">${ICONS.download} ${ex.evidenceCount} evidence file${ex.evidenceCount === 1 ? '' : 's'}</a>` : ''}
        </div>`).join('');

  return `
    <div class="exec-side" id="exec-side">
      ${_exec.setups.length ? `
      <div class="side-group">
        <div class="side-group-head open" onclick="toggleSideGroup(this)">
          ${ICONS.check} Setups in this version
          <span class="collapsible-arrow">${ICONS.chevR}</span>
        </div>
        <div class="side-group-body" id="setup-overview"></div>
      </div>` : ''}

      <div class="side-group">
        <div class="side-group-head open" onclick="toggleSideGroup(this)">
          ${ICONS.folder} Step Navigator
          <span class="collapsible-arrow">${ICONS.chevR}</span>
        </div>
        <div class="side-group-body">${navChips}</div>
      </div>

      <div class="side-group">
        <div class="side-group-head open" onclick="toggleSideGroup(this)">
          ${ICONS.doc} Execution Details
          <span class="collapsible-arrow">${ICONS.chevR}</span>
        </div>
        <div class="side-group-body">
          <div class="field-group">
            <label for="exec-summary">Summary / Conclusion</label>
            <textarea id="exec-summary" rows="3" placeholder="Test summary and conclusion…" oninput="curState().summary=this.value;scheduleDraftSave()" onchange="saveDraftNow()"></textarea>
          </div>
          <div class="field-group" style="margin-bottom:0">
            <label for="exec-dev">Deviations / Comments</label>
            <textarea id="exec-dev" rows="2" placeholder="Any deviations from expected…" oninput="curState().deviations=this.value;scheduleDraftSave()" onchange="saveDraftNow()"></textarea>
          </div>
        </div>
      </div>

      <div class="side-group">
        <div class="side-group-head open" onclick="toggleSideGroup(this)">
          ${ICONS.upload} Evidence <span class="badge badge-count" id="exec-ev-count" style="margin-left:6px">0</span>
          <span class="collapsible-arrow">${ICONS.chevR}</span>
        </div>
        <div class="side-group-body">
          <p class="t-meta" style="margin-bottom:8px">General evidence (not tied to a single step). Per-step evidence attaches on each card.</p>
          <div class="step-evidence-drop" id="general-ev-drop"
            onclick="document.getElementById('general-ev-input').click()"
            ondragover="event.preventDefault();this.classList.add('drag-over')"
            ondragleave="this.classList.remove('drag-over')"
            ondrop="onGeneralEvidenceDrop(event)">
            ${ICONS.upload} Drop files or click to upload
          </div>
          <input type="file" id="general-ev-input" multiple class="hidden" onchange="onGeneralEvidencePick(event)">
          <div class="ev-thumbs" id="general-ev-list"></div>
        </div>
      </div>

      <div class="side-group">
        <div class="side-group-head" onclick="toggleSideGroup(this)">
          ${ICONS.clock} Execution History
          <span class="collapsible-arrow">${ICONS.chevR}</span>
        </div>
        <div class="side-group-body hidden">${historyHtml}</div>
      </div>
    </div>`;
}

function toggleSideGroup(head) {
  const body = head.nextElementSibling;
  const open = head.classList.toggle('open');
  if (body) body.classList.toggle('hidden', !open);
}

// ── Evidence viewer ───────────────────────────────────────────────────────────
// Lists a signed execution's evidence files with download links. Evidence is
// part of the permanent record, so there is no delete here - viewing only.
async function openEvidenceList(execId) {
  try {
    const evidence = await API.executions.evidence(execId);
    openModal('Evidence files', evidence.length ? `
      <div style="display:flex;flex-direction:column;gap:6px">
        ${evidence.map(ev => `
          <div style="display:flex;align-items:center;gap:10px;padding:7px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius)">
            <span class="tag ev-tag">${esc((ev.filename.split('.').pop() || '?').toUpperCase())}</span>
            <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(ev.filename)}">${esc(ev.filename)}</span>
            ${ev.description ? `<span class="t-meta" style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(ev.description)}">${esc(ev.description)}</span>` : ''}
            <a class="btn-ghost btn-sm" href="${API.executions.evidenceDownloadUrl(execId, ev.id)}" download>${ICONS.download} Download</a>
          </div>`).join('')}
      </div>` : '<p class="text-muted text-sm">No evidence files on this execution.</p>', {});
  } catch (err) { toast(err.message, 'error'); }
}

// ── Review & Sign ─────────────────────────────────────────────────────────────
function openReviewAndSign() {
  // Gate: every step must be Pass or Fail for the current setup.
  const states = _stepStates();
  if (states.length > 0 && !states.every(s => s.result === 'PASS' || s.result === 'FAIL')) {
    toast('Mark every step as Pass or Fail before signing', 'error');
    return;
  }
  const c = _counts();
  const overall = deriveOverallResult();
  const dev = document.getElementById('exec-dev')?.value.trim() || '';
  const st = curState().stepState;
  const setupLabel = _exec.currentSetupId
    ? (_exec.setups.find(s => s.setupId === _exec.currentSetupId)?.setupId || _exec.currentSetupId)
    : null;

  const issues = _exec.steps
    .map((s, i) => ({ s, i, r: st[s.id].result }))
    .filter(x => x.r === 'FAIL' || x.r === 'BLOCKED');

  const resultOptions = ['PASSED', 'FAILED', 'BLOCKED', 'IN_PROGRESS', 'NOT_APPLICABLE'];

  openModal('Review & Sign Execution', `
    <p class="text-sm text-secondary" style="margin-bottom:14px">
      Review the execution below. Signing makes this a permanent part of the formal quality record
      and applies your electronic signature as <b>${esc(_testerName())}</b>.
    </p>

    ${setupLabel ? `
      <div class="field-group">
        <label>Setup under test</label>
        <div class="text-sm"><span class="exec-id-chip">${esc(setupLabel)}</span></div>
      </div>` : ''}

    <div class="completion-stats" style="margin-bottom:16px">
      <div class="comp-stat pass"><div class="v">${c.pass}</div><div class="l">Passed</div></div>
      <div class="comp-stat fail"><div class="v">${c.fail}</div><div class="l">Failed</div></div>
      <div class="comp-stat blocked"><div class="v">${c.blocked}</div><div class="l">Blocked</div></div>
      <div class="comp-stat"><div class="v">${_evidenceCount()}</div><div class="l">Evidence</div></div>
    </div>

    ${issues.length ? `
      <div class="field-group">
        <label>Outstanding issues</label>
        ${issues.map(x => `
          <div class="completion-issue">
            ${badge(x.r)}
            <span class="text-secondary" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Step ${x.s.order || x.i + 1} - ${esc(x.s.action)}</span>
          </div>`).join('')}
      </div>` : ''}

    <div class="form-grid">
      ${_exec.swVersion ? `
      <div class="field-group span-2">
        <label>Software Version <span class="label-hint">from this version</span></label>
        <div class="text-sm text-secondary mono">${esc(_exec.swVersion)}</div>
      </div>` : ''}
      <div class="field-group span-2">
        <label for="review-result">Overall Result <span class="label-hint">derived from step results - override if needed</span></label>
        <select id="review-result">
          ${resultOptions.map(o => `<option value="${o}" ${o === overall ? 'selected' : ''}>${badgeLabel(o)}</option>`).join('')}
        </select>
      </div>
      ${dev ? `<div class="field-group span-2"><label>Deviations / Comments</label><div class="text-sm text-secondary" style="white-space:pre-wrap;line-height:1.55">${esc(dev)}</div></div>` : ''}
    </div>

    <div class="sig-block">
      <div class="sig-meaning">Electronic signature - VERIFIED BY</div>
      <div class="sig-name">${esc(_testerName())}</div>
      <div class="sig-date">Recorded at submission · appears as "Verified By" on this verification in the report</div>
    </div>

    <div class="modal-footer">
      <button class="btn-secondary" onclick="closeModal()">Keep editing</button>
      <button class="btn-primary" id="sign-submit-btn" onclick="submitExecution()">${ICONS.sign} Sign &amp; Submit</button>
    </div>`);
}

// Human label for a status without rendering the badge chrome (for <option>s).
function badgeLabel(status) {
  const tmp = document.createElement('div');
  tmp.innerHTML = badge(status);
  return tmp.textContent.trim();
}

// ── Submit (finalise the current setup's run) ─────────────────────────────────

// The setup this verification should move on to after `justSigned` was signed:
// the next one (in sidebar order, wrapping around) with no signed run yet in this
// version. Setups that already have a result are skipped - re-executing one is
// always a deliberate choice from the sidebar. Returns null when every setup is
// covered, and for standard verifications, which have no setups at all.
function nextSetupToPerform(justSigned) {
  const setups = _exec.setups;
  if (!setups.length) return null;
  const performed = new Set(Object.keys(_exec.execBySetup));
  performed.add(justSigned);
  const from = Math.max(0, setups.findIndex(s => s.setupId === justSigned));
  for (let i = 1; i <= setups.length; i++) {
    const s = setups[(from + i) % setups.length];
    if (!performed.has(s.setupId)) return s.setupId;
  }
  return null;
}

async function submitExecution() {
  const result      = document.getElementById('review-result')?.value || deriveOverallResult();
  const swVersion   = _exec.swVersion || '';   // derived from the version; not entered by hand
  const summary     = curState().summary || '';
  const deviations  = curState().deviations || '';
  const setupId     = _exec.currentSetupId || null;
  const st          = curState().stepState;

  const stepResults = _exec.steps.map(s => ({
    stepId: s.id,
    result: st[s.id].result || 'NOT_TESTED',
    actual: st[s.id].actual || '',
  }));

  const btn = document.getElementById('sign-submit-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Submitting…'; }

  flushExecTiming();   // bank the final open segment before recording the duration
  const durationMs = curState().accumulatedMs || 0;

  // From here on, no draft save may run or land: a save arriving after the server
  // deletes the drafts would resurrect this run as a phantom "In progress".
  _exec.signing = true;
  clearTimeout(_draftTimer);
  if (_draftInflight) { try { await _draftInflight; } catch { /* best-effort */ } }

  try {
    // Idempotent across retries: if the execution was already recorded and only
    // the evidence upload failed, clicking again must NOT sign a second run.
    if (!_exec.submittedExecId) {
      const exec = await API.executions.create({
        versionTestId: _exec.ids.versionTestId,
        result, swVersion, environment: '', summary, deviations, stepResults, setupId, durationMs,
      });
      _exec.submittedExecId = exec.id;
    }

    await uploadAllEvidence(_exec.submittedExecId);

    // The run is now signed and its draft deleted server-side. Tear down the run
    // state before navigating so navigate()'s leave hook doesn't re-save (and thus
    // resurrect) a draft for this completed run.
    const { projectId, versionId, versionTestId } = _exec.ids;
    const next = nextSetupToPerform(setupId);
    _exec = null;

    closeModal();
    // A setup-tracked verification is only finished when every one of its setups
    // has a signed run, so signing one setup continues straight to the next one
    // still to perform (re-entering the screen there, which reloads the sidebar
    // and history from the server). The version view is where signing the LAST
    // setup - and every standard verification - lands.
    if (next) {
      toast(`Execution recorded as ${badgeLabel(result)} - continuing with ${next}`, 'success');
      navigate('test-execute', { versionTestId, versionId, projectId, setupId: next });
    } else {
      toast(`Execution recorded as ${badgeLabel(result)}`, 'success');
      navigate('version-detail', { projectId, versionId });
    }
  } catch (err) {
    if (_exec?.submittedExecId) {
      // The signed record exists; only evidence is missing. Offer a retry that
      // uploads the remaining files without creating a second execution.
      if (btn) { btn.disabled = false; btn.innerHTML = `${ICONS.upload} Retry evidence upload`; }
      toast(`The execution was signed, but some evidence failed to upload: ${err.message}. Click "Retry evidence upload".`, 'error');
    } else {
      _exec.signing = false;
      if (btn) { btn.disabled = false; btn.innerHTML = `${ICONS.sign} Sign &amp; Submit`; }
      toast(err.message, 'error');
    }
  }
}

// Upload per-step evidence (description carries the step attribution) then
// general evidence - for the current setup's run. One request per step keeps the
// per-step description. Each batch is cleared as soon as it lands, so a retry
// after a mid-way failure only sends what's still missing (never duplicates).
async function uploadAllEvidence(execId) {
  const st = curState().stepState;
  for (let i = 0; i < _exec.steps.length; i++) {
    const s = _exec.steps[i];
    const files = st[s.id].evidence;
    if (!files.length) continue;
    const fd = new FormData();
    files.forEach(f => fd.append('files', f));
    fd.append('description', `Step ${s.order || i + 1} - ${trunc(s.action, 40)}`);
    await API.executions.uploadEvidence(execId, fd);
    st[s.id].evidence = [];
  }
  if (curState().generalEvidence.length) {
    const fd = new FormData();
    curState().generalEvidence.forEach(f => fd.append('files', f));
    fd.append('description', 'General evidence');
    await API.executions.uploadEvidence(execId, fd);
    curState().generalEvidence = [];
  }
}

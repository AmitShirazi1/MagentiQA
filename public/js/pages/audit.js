// public/js/pages/audit.js - Audit trail page
//
// Entries arrive from GET /api/audit already enriched with `context`
// (lib/auditContext.js): the actor, the record the entry is about, and the
// project / version / verification / setup around it - each with the IDs needed
// to open it. This page turns that into sentences and links; the immutable
// payload stays visible in the field table underneath.

const AUDIT_ENTITY_LABELS = {
  tests: 'Verification',
  versionTests: 'Version Link',
  versions: 'Version',
  projects: 'Project',
  executions: 'Execution',
  approvals: 'Approval',
  signatures: 'Signature',
  evidence: 'Evidence',
  users: 'User',
  settings: 'Settings',
  pdfArchives: 'Verifications Archive',
};

// Same entities, lower-case, for use inside a sentence.
const AUDIT_ENTITY_WORDS = {
  tests: 'verification',
  versionTests: 'version link',
  versions: 'version',
  projects: 'project',
  executions: 'execution',
  approvals: 'sign-off request',
  signatures: 'signature',
  evidence: 'evidence file',
  users: 'user account',
  settings: 'setting',
  pdfArchives: 'archived report',
};

const AUDIT_ACTION_COLORS = {
  CREATE: 'badge-info',
  UPDATE: 'badge-warn',
  DELETE: 'badge-fail',
  RESET: 'badge-warn',
  EXECUTE: 'badge-pass',
  APPROVE: 'badge-pass',
  SIGN: 'badge-info',
  IMPORT: 'badge-info',
  EXPORT: 'badge-info',
  LINK: 'badge-info',
  UNLINK: 'badge-warn',
};

// Every action the server writes (lib/audit.js AUDITED_ACTIONS, minus the
// LINK/UNLINK pair no route emits) - the filter offers them all, not just
// whichever happen to appear in the loaded page.
const AUDIT_ACTIONS = ['CREATE', 'UPDATE', 'DELETE', 'RESET', 'EXECUTE', 'APPROVE', 'SIGN', 'IMPORT', 'EXPORT'];

// Internal bookkeeping, or event metadata the card shows as context rather than
// as a field of the record (an import's target version is not part of the
// verification it wrote) - never a meaningful "change" to list.
const AUDIT_SKIP_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'passwordHash',
                                   'importedIntoVersionId']);

// Payload keys whose values are enums, printed as "Not started" rather than
// NOT_STARTED. Restricted to known keys so free text is never re-cased.
const AUDIT_ENUM_FIELDS = new Set(['status', 'workflowState', 'result', 'meaning', 'entityType',
                                   'role', 'scope', 'type', 'via', 'event', 'reason', 'source']);

// Enum values whose casing sentence-case would mangle ("Us software").
const AUDIT_ENUM_LABELS = {
  US_SOFTWARE: 'US Software', EU_SOFTWARE: 'EU Software',
  IMAGE_VERSION: 'Image version', INTERNAL_TOOL: 'Internal tool',
  SETUP_TRACKED: 'Setup-tracked', NOT_APPLICABLE: 'N/A',
  QA_ENGINEER: 'QA Engineer', CI: 'CI',
};

// Readable names for payload fields. Anything not listed falls back to
// camelCase → "Camel case".
const AUDIT_FIELD_LABELS = {
  testId: 'Verification ID', testDefId: 'Verification', versionId: 'Version',
  projectId: 'Project', versionTestId: 'Version link', executionId: 'Execution',
  setupId: 'Setup', signatureId: 'Signature', userId: 'User', executorId: 'Executed by',
  requestedBy: 'Requested by', resolvedBy: 'Resolved by', approverId: 'Approver',
  assignedTo: 'Assigned to', workflowState: 'Workflow state', defaultSetup: 'Baseline setup',
  expectedResult: 'Expected result', swVersion: 'Software version', buildNumber: 'Build number',
  isAutomated: 'Automated', ciJobUrl: 'CI job URL', ciJobId: 'CI job ID',
  durationMs: 'Duration', avgExecutionMs: 'Average execution time', execTimeSamples: 'Timing samples',
  executedAt: 'Executed at', resolvedAt: 'Resolved at', timestamp: 'Signed at',
  setupColumns: 'Tracker columns', setupMeta: 'Tracker mapping', setupSource: 'Tracker file',
  sourceFile: 'Source file', contentDigest: 'Content digest', entityType: 'Signed record type',
  entityId: 'Signed record', gitRepo: 'Git repository', gitBranch: 'Git branch',
  ipAddress: 'IP address', deleted: 'Records deleted', via: 'Created via',
  // Google Drive export payloads
  folderId: 'Drive folder', driveFileId: 'Drive file', driveLink: 'Drive link',
  created: 'Templates created', folders: 'Folders created',
  cleared: 'Files moved to trashcan', trashcanPath: 'Trashcan folder',
};

const AUDIT_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

const AUDIT_PAGE_SIZE = 200;
let _auditOffset = 0;
let _auditCount = 0;

async function renderAudit(params = {}) {
  const el = document.getElementById('page-audit');
  el.innerHTML = skeletonPage();
  _auditOffset = 0;
  _auditCount = 0;
  try {
    const logs = await API.audit({ limit: AUDIT_PAGE_SIZE });
    _auditOffset = logs.length;
    _auditCount = logs.length;
    el.innerHTML = `
      <div class="page-header">
        <div>
          <h1>Audit Trail</h1>
          <p class="subtitle">Immutable record of all verification events · <span id="audit-count">showing latest ${logs.length}</span></p>
        </div>
      </div>
      <div class="toolbar">
        <div class="search-bar">
          ${ICONS.search}
          <input type="text" id="audit-filter" placeholder="Filter by user, project, version, verification…"
                 value="${esc(params.q || '')}" oninput="filterAuditRows()">
        </div>
        <select id="audit-action-filter" onchange="filterAuditRows()" style="max-width:170px;width:auto">
          <option value="">All actions</option>
          ${AUDIT_ACTIONS.map(a => `<option value="${a}"${a === params.action ? ' selected' : ''}>${a}</option>`).join('')}
        </select>
        <select id="audit-entity-filter" onchange="filterAuditRows()" style="max-width:190px;width:auto">
          <option value="">All record types</option>
          ${Object.entries(AUDIT_ENTITY_LABELS).map(([k, v]) =>
            `<option value="${k}"${k === params.entity ? ' selected' : ''}>${esc(v)}</option>`).join('')}
        </select>
        <button class="btn-ghost hidden" id="audit-clear-filters" onclick="clearAuditFilters()">${ICONS.reset} Clear filters</button>
      </div>
      <div class="page-body">
        <div class="card flush">
          <div class="table-wrap">
            <table id="audit-table">
              <thead><tr>
                ${sortableTH('Time')}
                ${sortableTH('User')}
                ${sortableTH('Action')}
                ${sortableTH('Record')}
                <th>Details</th>
              </tr></thead>
              <tbody id="audit-tbody">
                ${logs.length === 0
                  ? `<tr><td colspan="5" class="table-empty-cell">No audit events yet</td></tr>`
                  : logs.map(auditRowHtml).join('')}
              </tbody>
            </table>
          </div>
          <div style="padding:10px 16px;border-top:1px solid var(--border-subtle);display:${logs.length < AUDIT_PAGE_SIZE ? 'none' : 'block'}" id="audit-more-wrap">
            <button class="btn-secondary btn-sm" id="audit-more-btn" onclick="loadMoreAudit()">Load ${AUDIT_PAGE_SIZE} older entries</button>
          </div>
        </div>
      </div>`;

    // A deep-linked or restored filter applies to the rows just rendered.
    if (params.q || params.action || params.entity) filterAuditRows();
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

function auditRowHtml(l) {
  const subject = auditRowSubject(l);
  const detail  = auditRowDetail(l, subject);
  return `
    <tr class="audit-row row-click" onclick="openAuditDetailModal('${l.id}')" title="Click for full details"
        data-filter="${esc(auditFilterText(l))}"
        data-action="${esc(l.action)}" data-entity="${esc(l.entity)}">
      <td class="mono" style="white-space:nowrap;font-size:11px" data-sort="${l.timestamp || l.createdAt || ''}">${fmtDate(l.timestamp || l.createdAt)}</td>
      <td>${esc(l.userName || l.userId || 'system')}</td>
      <td data-sort="${esc(l.action)}"><span class="badge ${AUDIT_ACTION_COLORS[l.action] || 'badge-info'}">${esc(l.action)}</span></td>
      <td data-sort="${esc(l.entity)}"><span class="tag">${esc(AUDIT_ENTITY_LABELS[l.entity] || l.entity)}</span></td>
      <td class="audit-detail-cell">
        <div class="audit-subject"${subject.length > 64 ? ` title="${esc(subject)}"` : ''}>${esc(trunc(subject, 64))}</div>
        ${detail ? `<div class="audit-subtext">${detail}</div>` : ''}
      </td>
    </tr>`;
}

// Append the next page of (older) entries under the ones already shown.
async function loadMoreAudit() {
  const btn = document.getElementById('audit-more-btn');
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = 'Loading…';
  try {
    const logs = await API.audit({ limit: AUDIT_PAGE_SIZE, offset: _auditOffset });
    _auditOffset += logs.length;
    _auditCount += logs.length;
    document.getElementById('audit-tbody')?.insertAdjacentHTML('beforeend', logs.map(auditRowHtml).join(''));
    if (logs.length < AUDIT_PAGE_SIZE) document.getElementById('audit-more-wrap').style.display = 'none';
    filterAuditRows();   // re-applies the active filter to the new rows and updates the count
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = original;
  }
}

function filterAuditRows() {
  const raw = (document.getElementById('audit-filter')?.value || '').trim();
  const q = raw.toLowerCase();
  const action = document.getElementById('audit-action-filter')?.value || '';
  const entity = document.getElementById('audit-entity-filter')?.value || '';
  let shown = 0;
  document.querySelectorAll('#audit-table tbody tr').forEach(tr => {
    const matchQ = !q || (tr.dataset.filter || '').includes(q);
    const matchA = !action || tr.dataset.action === action;
    const matchE = !entity || tr.dataset.entity === entity;
    const match = matchQ && matchA && matchE;
    tr.style.display = match ? '' : 'none';
    if (match) shown++;
  });

  const filtered = !!(q || action || entity);
  const count = document.getElementById('audit-count');
  if (count) count.textContent = filtered ? `showing ${shown} of ${_auditCount}` : `showing latest ${_auditCount}`;
  document.getElementById('audit-clear-filters')?.classList.toggle('hidden', !filtered);

  // Keep the view in the URL, so a reload or a shared link reproduces it.
  if (currentPage === 'audit') {
    syncUrlParams({ ...(raw && { q: raw }), ...(action && { action }), ...(entity && { entity }) });
  }
}

function clearAuditFilters() {
  ['audit-filter', 'audit-action-filter', 'audit-entity-filter']
    .forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  filterAuditRows();
}

// ── Payload helpers ──────────────────────────────────────────────────────────

/** Parsed before/after for one entry, memoised on the entry itself. */
function auditPayloads(l) {
  if (!l._payloads) {
    const parse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
    l._payloads = { before: parse(l.before), after: parse(l.after) };
  }
  return l._payloads;
}

/** Field names that differ between the two snapshots (UPDATE-style entries). */
function auditChangedFields(l) {
  const { before, after } = auditPayloads(l);
  if (!before || !after) return [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(k => !AUDIT_SKIP_FIELDS.has(k) && stringify(before[k]) !== stringify(after[k]));
}

// ── Sentences & labels ───────────────────────────────────────────────────────

/** The record an entry is about, by name ("VT-0045 · Tool Filters Detection"). */
function auditSubjectLabel(l) {
  const subject = l.context?.subject;
  if (subject?.label) return subject.label + (subject.deleted ? ' (deleted)' : '');
  const { before, after } = auditPayloads(l);
  const snap = { ...(before || {}), ...(after || {}) };
  return snap.title || snap.name || snap.username || snap.filename || l.entityId || '';
}

/**
 * Plain-English description of what happened, without the actor. A handful of
 * action+entity pairs read badly as verb + noun ("approved sign-off request"),
 * so they get their own wording driven by the payload.
 */
function auditVerbPhrase(l) {
  const { before, after } = auditPayloads(l);
  const snap = { ...(before || {}), ...(after || {}) };
  const word = AUDIT_ENTITY_WORDS[l.entity] || l.entity;
  const verb = FEED_VERBS[l.action] || (l.action || '').toLowerCase();
  const scope = snap.scope === 'VERSION' ? 'version sign-off' : 'verification sign-off';

  switch (l.entity) {
    case 'approvals':
      if (l.action === 'CREATE') return `requested a ${scope}`;
      if (l.action === 'APPROVE') {
        return snap.status === 'REJECTED' ? `rejected the ${scope}` : `granted the ${scope}`;
      }
      if (snap.status === 'WITHDRAWN') return `withdrew the ${scope} request`;
      return `${verb} the ${scope} request`;
    case 'signatures':
      return snap.entityType === 'VERSION' ? 'signed off the version' : 'signed the execution';
    case 'executions':
      return snap.isAutomated ? 'recorded an automated execution' : 'recorded an execution';
    case 'versionTests':
      if (l.action === 'CREATE') return 'linked a verification to a version';
      if (l.action === 'DELETE') return 'unlinked a verification from a version';
      if (l.action === 'RESET')  return 'reset the execution history of a version link';
      return 'updated a version link';
    case 'tests':
      if (l.action === 'IMPORT') return before ? 'imported over an existing verification' : 'imported a verification';
      return `${verb} a ${word}`;
    case 'users':
      if (snap.event === 'password-reset')  return "reset a user's password";
      if (snap.event === 'password-change') return 'changed their own password';
      if (snap.via === 'invite')            return 'invited a user';
      if (l.action === 'CREATE')            return 'created a user account';
      if (before?.active === true  && after?.active === false) return 'deactivated a user account';
      if (before?.active === false && after?.active === true)  return 'reactivated a user account';
      return `${verb} a ${word}`;
    case 'settings':
      if (l.entityId === 'google-drive') return after?.connected ? 'connected Google Drive' : 'disconnected Google Drive';
      return `${verb} a ${word}`;
    case 'evidence':
      return l.action === 'CREATE' ? 'attached an evidence file' : `${verb} an evidence file`;
    case 'pdfArchives':
      // A report enters the archive either as a side-effect of a Drive export
      // or on its own from the archive page - only the payload says which.
      if (l.action === 'CREATE') {
        return snap.source === 'export'
          ? 'archived the report it exported to Google Drive'
          : 'added a report to the Verifications Archive';
      }
      if (l.action === 'EXPORT') return 'exported an archived report to Google Drive';
      return `${verb} an ${word}`;
    case 'versions':
      // Three flows write an EXPORT: the PDF download, the same PDF to Drive,
      // and blank verification templates to Drive. Only the payload tells them apart.
      if (l.action === 'EXPORT') {
        if (snap.driveFileId) return 'uploaded the version report to Google Drive';
        if (snap.created !== undefined || snap.folders !== undefined) return 'exported blank verification templates to Google Drive';
        return 'downloaded the version report';
      }
      if (before?.status && after?.status && before.status !== after.status) {
        return `moved the version to ${auditPrettyEnum(after.status)}`;
      }
      return `${verb} a ${word}`;
    default:
      return `${verb} a ${word}`;
  }
}

/** "<b>Amit</b> updated a verification" - the modal's opening line. */
function auditSentenceHtml(l) {
  const who = esc(l.context?.actor?.label || l.userName || l.userId || 'system');
  return `<b>${who}</b> ${esc(auditVerbPhrase(l))}`;
}

/** Where the event happened, as one line: "Colon Detection › 2.4 · TEST-HW-001". */
function auditWhereText(l) {
  const c = l.context || {};
  const parts = [];
  if (c.version) parts.push(c.version.label);
  else if (c.project) parts.push(c.project.label);
  if (c.setup) parts.push(c.setup.label);
  return parts.join(' · ');
}

/**
 * The table's first line. A version link's full name repeats the version, which
 * the second line already carries - so the row names the verification and lets
 * the line below place it.
 */
function auditRowSubject(l) {
  const c = l.context || {};
  if (c.subject?.kind === 'versionTest' && c.test) {
    return c.test.label + (c.subject.deleted ? ' (deleted)' : '');
  }
  return auditSubjectLabel(l);
}

/** The row's second line: where it happened, and what changed. */
function auditRowDetail(l, subject = '') {
  const changed = auditChangedFields(l);
  const where = auditWhereText(l);
  const bits = [];
  if (where && !subject.includes(where)) bits.push(esc(where));
  if (changed.length) bits.push(esc(auditChangeSummary(l, changed)));
  else if (l.entity === 'tests' && (l.context?.versionLinks || []).length && !where) {
    const links = l.context.versionLinks;
    bits.push(esc(`linked to ${links.map(v => `${v.projectName} › ${v.versionName}`).join(', ')}`));
  }
  return bits.join(' · ');
}

/** "Status: Not started → Passed", or "4 fields: title, path, tags…". */
function auditChangeSummary(l, changed) {
  const { before, after } = auditPayloads(l);
  const idLabels = l.context?.idLabels;
  if (changed.length === 1) {
    const k = changed[0];
    const bv = auditFormatValue(k, before[k], idLabels).text;
    const av = auditFormatValue(k, after[k], idLabels).text;
    if (bv.length + av.length <= 44) return `${auditFieldLabel(k)}: ${bv} → ${av}`;
    return `${auditFieldLabel(k)} changed`;
  }
  return `${changed.length} fields: ${changed.map(auditFieldLabel).join(', ')}`;
}

/** Everything the free-text filter should match on for one row. */
function auditFilterText(l) {
  const c = l.context || {};
  const refs = [c.project, c.version, c.test, c.setup, c.execution, c.account]
    .filter(Boolean).map(r => r.label);
  return [
    l.userName, l.action, AUDIT_ENTITY_LABELS[l.entity] || l.entity,
    auditVerbPhrase(l), auditSubjectLabel(l), ...refs,
    ...(c.versionLinks || []).map(v => `${v.projectName} ${v.versionName}`),
    ...auditChangedFields(l).map(auditFieldLabel),
  ].filter(Boolean).join(' ').toLowerCase();
}

function auditFieldLabel(key) {
  if (AUDIT_FIELD_LABELS[key]) return AUDIT_FIELD_LABELS[key];
  return key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());
}

/** NOT_STARTED → "Not started" (enum-valued fields only). */
function auditPrettyEnum(v) {
  const s = String(v);
  return AUDIT_ENUM_LABELS[s] || s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
}

/**
 * One payload value, ready to print.
 * @returns {{text: string, sub?: string, muted?: boolean}} `sub` carries the raw
 *          ID when the value was resolved to a name.
 */
function auditFormatValue(key, raw, idLabels) {
  if (raw === null || raw === undefined || raw === '') return { text: '—', muted: true };
  if (typeof raw === 'boolean') return { text: raw ? 'Yes' : 'No' };
  if (typeof raw === 'string' && idLabels?.[raw]) return { text: idLabels[raw], sub: raw };
  if (typeof raw === 'number') {
    if (key === 'durationMs' || key === 'avgExecutionMs') return { text: fmtExecTime(raw) };
    return { text: String(raw) };
  }
  if (typeof raw === 'string') {
    if (AUDIT_ISO_RE.test(raw)) return { text: fmtDate(raw) };
    if (AUDIT_ENUM_FIELDS.has(key) && /^[A-Z][A-Z0-9_]+$/.test(raw)) return { text: auditPrettyEnum(raw) };
    // Several columns hold JSON (tags, tracker schema) - show their content.
    if (/^\s*[[{]/.test(raw)) {
      try { return auditFlatValue(JSON.parse(raw)); } catch { /* not JSON after all */ }
    }
    return { text: raw };
  }
  return auditFlatValue(raw);
}

/** A parsed object/array as a value cell - empty ones count as blank. */
function auditFlatValue(v) {
  const text = auditFlatten(v);
  return text === '—' ? { text, muted: true } : { text };
}

/** A parsed object/array as one readable line. */
function auditFlatten(v) {
  if (Array.isArray(v)) {
    if (!v.length) return '—';
    return v.every(x => x === null || typeof x !== 'object') ? v.join(', ') : JSON.stringify(v);
  }
  if (v && typeof v === 'object') {
    const entries = Object.entries(v);
    if (!entries.length) return '—';
    return entries.every(([, x]) => x === null || typeof x !== 'object')
      ? entries.map(([k, x]) => `${auditFieldLabel(k)}: ${x}`).join(', ')
      : JSON.stringify(v);
  }
  return String(v);
}

// ── Context chips ────────────────────────────────────────────────────────────

/** Open the record a chip points at. The modal closes first - unless the reader
 *  asked for a new tab, where nothing about this screen should change. */
function auditGoto(e, page, params) {
  if (navBrowserClick(e)) return true;
  closeModal();
  navigate(page, params);
  return false;
}

/** A clickable chip for a resolved reference; plain text when unreachable. */
function auditRefChip(ref, labelOverride) {
  if (!ref) return '';
  const text = esc(trunc(labelOverride || ref.label, 60));
  if (ref.deleted) return `<span class="tag" title="This record no longer exists">${text} (deleted)</span>`;

  // A ref's own `id` is the record; `projectId`/`versionId` locate it in the tree.
  // The target is a {page, params} pair, so the chip can carry both a real href and
  // the click that keeps a plain press inside the app.
  const version = (projectId, versionId) => ({ page: 'version-detail', params: { projectId, versionId } });
  let target = null;
  if (ref.kind === 'project') target = { page: 'project-versions', params: { projectId: ref.id } };
  else if (ref.kind === 'version' && ref.projectId) target = version(ref.projectId, ref.id);
  else if (ref.kind === 'versionTest' && ref.projectId && ref.versionId) target = version(ref.projectId, ref.versionId);
  else if (ref.kind === 'test' && ref.testId) target = { page: 'tests', params: { search: ref.testId } };
  else if (ref.kind === 'pdfArchive') {
    target = { page: 'verifications-archive', params: ref.projectId ? { projectId: ref.projectId } : {} };
  }

  if (!target) return `<span class="tag">${text}</span>`;
  return `<a class="tag link-chip" href="${navHref(target.page, target.params)}"
    onclick="return auditGoto(event,'${target.page}',${navParams(target.params)})"
    title="Open ${esc(ref.label)}">${text}</a>`;
}

/** The modal's "Where" block - one labelled row per resolved reference. */
function auditContextHtml(log) {
  const c = log.context || {};
  const rows = [];
  const add = (label, html) => { if (html) rows.push({ label, html }); };

  const links = c.versionLinks || [];
  // A verification carries no project of its own - it inherits one from the
  // versions it is linked to, which is what makes a CREATE/IMPORT entry
  // placeable at all.
  const linkProjects = [...new Map(links.map(v => [v.projectId, v])).values()];

  add('Project', c.project
    ? auditRefChip(c.project)
    : linkProjects.map(v => auditRefChip({ kind: 'project', id: v.projectId, label: v.projectName })).join(' '));
  add('Version', c.version
    ? auditRefChip(c.version, c.version.name) + (c.version.status ? ` ${badge(c.version.status)}` : '')
    : '');
  add('Verification', auditRefChip(c.test));
  add('Setup', c.setup ? `<span class="tag">${esc(c.setup.label)}</span>${c.setup.status ? ` ${badge(c.setup.status)}` : ''}` : '');
  add('Execution', c.execution
    ? `${badge(c.execution.result || 'unknown')}<span class="text-muted text-sm" style="margin-left:6px">${esc(fmtDate(c.execution.executedAt))}</span>`
    : '');
  if (log.entity === 'users') add('Account', c.account ? `<span class="tag">${esc(c.account.label)}</span>${c.account.role ? ` ${badge(c.account.role)}` : ''}` : '');
  // The report itself, as a way back into the archive it lives in.
  if (log.entity === 'pdfArchives') add('Archived report', auditRefChip(c.subject));

  // Where a created or imported verification lives. Resolved now rather than
  // recorded then, so the label says so.
  if (links.length) {
    const multiProject = linkProjects.length > 1;
    add('Linked versions', `
      <div class="link-chips">${links.map(v => auditRefChip({
        kind: 'version', id: v.versionId, projectId: v.projectId,
        label: multiProject ? `${v.projectName} › ${v.versionName}` : v.versionName,
      })).join('')}</div>
      <div class="text-muted" style="font-size:10.5px;margin-top:3px">links as they stand today</div>`);
  }

  if (!rows.length) return '';
  return `
    <div class="audit-ctx">
      ${rows.map(r => `
        <div class="audit-ctx-label">${esc(r.label)}</div>
        <div class="audit-ctx-value">${r.html}</div>`).join('')}
    </div>`;
}

// ── Detail modal ─────────────────────────────────────────────────────────────

async function openAuditDetailModal(logId) {
  try {
    const log = await API.get(`/audit/${logId}`);
    const { before, after } = auditPayloads(log);
    const c = log.context || {};
    const changed = auditChangedFields(log);
    const when = log.timestamp || log.createdAt;

    openModal('Audit Entry', `
      <div class="audit-head">
        <div class="feed-icon tone-${FEED_TONES[log.action] || 'info'}">${FEED_ICONS[log.action] || ICONS.doc}</div>
        <div>
          <div class="audit-head-text">${auditSentenceHtml(log)}</div>
          <div class="audit-head-subject">${esc(auditSubjectLabel(log))}</div>
          <div class="text-muted text-sm">${esc(fmtDate(when))} · ${esc(relTime(when))}</div>
        </div>
        <span class="badge ${AUDIT_ACTION_COLORS[log.action] || 'badge-info'}" style="margin-left:auto">${esc(log.action)}</span>
      </div>
      ${auditContextHtml(log)}
      ${auditDiffHtml(before, after, changed, c.idLabels)}
      <div class="divider"></div>
      <div class="audit-meta">
        <div><span class="t-label">Record type</span><div style="margin-top:4px"><span class="tag">${esc(AUDIT_ENTITY_LABELS[log.entity] || log.entity)}</span></div></div>
        <div><span class="t-label">Record ID</span><div class="mono" style="font-size:11px;margin-top:3px">${esc(log.entityId)}</div></div>
        <div><span class="t-label">Entry ID</span><div class="mono" style="font-size:11px;margin-top:3px">${esc(log.id)}</div></div>
        ${log.ipAddress ? `<div><span class="t-label">IP address</span><div class="mono" style="font-size:11px;margin-top:3px">${esc(log.ipAddress)}</div></div>` : ''}
        ${log.userAgent ? `<div class="span-2"><span class="t-label">User agent</span><div class="text-muted" style="font-size:11px;margin-top:3px">${esc(log.userAgent)}</div></div>` : ''}
      </div>
      <div class="modal-footer">
        <button class="btn-secondary" onclick="closeModal()">Close</button>
      </div>`);
  } catch (err) {
    toast('Could not load audit detail: ' + err.message, 'error');
  }
}

/**
 * The payload as a field table: before/after for an edit, a single value column
 * for a create/delete. Every ID keeps its raw value on a second line under the
 * name it resolves to, so the immutable record stays visible.
 */
function auditDiffHtml(before, after, changed, idLabels) {
  if (!before && !after) return '';
  const isDiff = !!(before && after);
  const changedSet = new Set(changed || []);

  const isBlank = (v) => !v || v.muted === true;
  const rows = [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])]
    .filter(k => !AUDIT_SKIP_FIELDS.has(k))
    .map(k => ({
      k,
      bv: before ? auditFormatValue(k, before[k], idLabels) : null,
      av: after  ? auditFormatValue(k, after[k],  idLabels) : null,
      changed: changedSet.has(k),
    }))
    .filter(r => !(isBlank(r.bv) && isBlank(r.av)));   // empty on both sides → nothing to say

  if (!rows.length) return '';

  // An edit opens on just the changed fields; the rest are one click away.
  const hidden = isDiff && changedSet.size > 0;
  const cell = (v, tone) => v
    ? `<td style="${tone ? `color:${tone}` : ''}">${esc(trunc(v.text, 90))}${v.sub ? `<div class="mono audit-raw-id">${esc(v.sub)}</div>` : ''}</td>`
    : '<td class="text-muted">—</td>';

  return `
    <div class="divider"></div>
    <div class="audit-diff-head">
      <h4 class="kpi-label">${isDiff
        ? `Changes${changedSet.size ? ` · ${changedSet.size} field${changedSet.size === 1 ? '' : 's'}` : ' · none'}`
        : after ? 'Created with' : 'Deleted record'}</h4>
      ${hidden ? `<label class="audit-toggle"><input type="checkbox" onchange="toggleAuditUnchanged(this)"> Show unchanged fields</label>` : ''}
    </div>
    <div class="audit-diff-wrap">
      <table style="font-size:11.5px">
        <thead>
          <tr>
            <th style="width:130px">Field</th>
            ${isDiff ? '<th>Before</th><th>After</th>' : '<th>Value</th>'}
          </tr>
        </thead>
        <tbody>
          ${rows.map(({ k, bv, av, changed }) => `
            <tr class="${isDiff && !changed ? 'audit-unchanged' : ''}"
                style="${changed ? 'background:var(--brand-soft)' : ''}${hidden && !changed ? ';display:none' : ''}">
              <td class="audit-field-name">${esc(auditFieldLabel(k))}</td>
              ${isDiff
                ? cell(bv, changed ? 'var(--fail)' : 'var(--text-secondary)') + cell(av, changed ? 'var(--pass)' : 'var(--text-secondary)')
                : cell(isBlank(av) ? bv : av)}
            </tr>`).join('')}
        </tbody>
      </table>
    </div>`;
}

function toggleAuditUnchanged(cb) {
  document.querySelectorAll('#modal-body tr.audit-unchanged')
    .forEach(tr => { tr.style.display = cb.checked ? '' : 'none'; });
}

function stringify(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

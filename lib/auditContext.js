/**
 * lib/auditContext.js - read-side enrichment for the audit trail.
 *
 * Entries are stored exactly as they happened: a version link is a `versionId`
 * plus a `testDefId`, an execution points at a `versionTestId`. That is what
 * keeps the trail immutable and self-contained, but it reads as a list of
 * UUIDs. describeAuditLog() resolves the project / version / verification /
 * execution an entry belongs to and labels every ID it mentions, so the UI can
 * print names beside the IDs and link straight to the record.
 *
 * Read-only: nothing here modifies a stored entry. Names are resolved as they
 * are *now* - if a project was renamed after the event, the current name is
 * shown; the immutable payload underneath still holds what was recorded.
 * Records that no longer exist are rebuilt from the entry's own before/after
 * snapshot and flagged `deleted`.
 */

const db = require('./db');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Which collection an ID-bearing payload field points at. Values are only
// looked up when they are UUIDs, so `testId` resolves for steps/setups rows
// (a test's UUID) and is left alone on a test definition, where it holds the
// human ID ("VT-0045"). `setupId` is likewise human ("TEST-HW-001") - it is
// resolved separately, against the verification that owns it.
const ID_FIELDS = {
  projectId:     'projects',
  versionId:     'versions',
  importedIntoVersionId: 'versions',   // the version an import targeted
  versionTestId: 'versionTests',
  testDefId:     'tests',
  testId:        'tests',
  executionId:   'executions',
  signatureId:   'signatures',
  userId:        'users',
  executorId:    'users',
  requestedBy:   'users',
  resolvedBy:    'users',
  approverId:    'users',
  assignedTo:    'users',
  invitedBy:     'users',
};

/** Per-request memo - the same version/project is referenced by many entries. */
function newAuditCache() { return new Map(); }

function get(cache, collection, id) {
  if (!id || typeof id !== 'string' || !db[collection]) return null;
  const key = `${collection}:${id}`;
  if (!cache.has(key)) cache.set(key, db[collection].findById(id));
  return cache.get(key);
}

function safeParse(json) {
  if (!json) return null;
  try { return JSON.parse(json); } catch { return null; }
}

// ── Reference builders ───────────────────────────────────────────────────────
// Every ref carries a label plus the IDs the SPA needs to open the record, and
// nothing else - a page of 200 entries repeats these, so empty fields are
// dropped rather than serialised.

function compact(ref) {
  for (const [k, v] of Object.entries(ref)) {
    if (v === '' || v === null || v === undefined || v === false) delete ref[k];
  }
  return ref;
}

function projectRef(p, deleted = false) {
  if (!p) return null;
  return compact({ kind: 'project', id: p.id, label: p.name || '(unnamed project)', deleted });
}

function versionRef(v, cache, deleted = false) {
  if (!v) return null;
  const projectName = get(cache, 'projects', v.projectId)?.name || '';
  return compact({
    kind: 'version', id: v.id,
    label: projectName ? `${projectName} › ${v.name || '?'}` : (v.name || '?'),
    name: v.name || '', status: v.status || '', projectId: v.projectId, deleted,
  });
}

function testRef(t, deleted = false) {
  if (!t) return null;
  const title = t.title || '(untitled)';
  return compact({
    kind: 'test', id: t.id,
    label: t.testId ? `${t.testId} · ${title}` : title,
    testId: t.testId || '', deleted,
  });
}

function userRef(u, deleted = false) {
  if (!u) return null;
  const name = u.name || u.username || u.id;
  return compact({
    kind: 'user', id: u.id,
    label: u.name && u.username ? `${u.name} (${u.username})` : name,
    name, role: u.role || '', deleted,
  });
}

function executionRef(ex, cache, deleted = false) {
  if (!ex) return null;
  const parts = [prettyEnum(ex.result) || 'Run'];
  if (ex.setupId) parts.push(ex.setupId);
  if (ex.isAutomated) parts.push('CI');
  return compact({
    kind: 'execution', id: ex.id, label: parts.join(' · '),
    result: ex.result || '', executedAt: ex.executedAt || ex.createdAt || '', deleted,
  });
}

/** An archived PDF report, named by its filename (which carries project+version). */
function pdfArchiveRef(a, deleted = false) {
  if (!a) return null;
  return compact({
    kind: 'pdfArchive', id: a.id, label: a.filename || 'Archived report',
    projectId: a.projectId || '', versionId: a.versionId || '', deleted,
  });
}

/** NOT_STARTED → "Not started"; anything that isn't an enum is left alone. */
function prettyEnum(v) {
  if (!v || typeof v !== 'string' || !/^[A-Z][A-Z0-9_]+$/.test(v)) return v || '';
  return v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');
}

function versionTestRef(vt, cache, deleted = false) {
  if (!vt) return null;
  const test = get(cache, 'tests', vt.testDefId);
  const version = get(cache, 'versions', vt.versionId);
  const t = testRef(test), v = versionRef(version, cache);
  return compact({
    kind: 'versionTest', id: vt.id,
    label: [t?.label, v?.label].filter(Boolean).join(' in ') || vt.id,
    projectId: v?.projectId || '', versionId: vt.versionId, deleted,
  });
}

/**
 * The versions a verification is linked to right now: grouped by project name,
 * newest version first - the same order the verification tables use.
 */
function versionLinksFor(testDefId, cache) {
  const seen = new Set();
  const links = [];
  for (const vt of db.versionTests.findAll({ testDefId })) {
    if (seen.has(vt.versionId)) continue;
    const version = get(cache, 'versions', vt.versionId);
    if (!version) continue;
    seen.add(vt.versionId);
    links.push({
      projectId:   version.projectId,
      projectName: get(cache, 'projects', version.projectId)?.name || 'Unknown project',
      versionId:   version.id,
      versionName: version.name,
      _createdAt:  version.createdAt,
    });
  }
  links.sort((a, b) =>
    a.projectName.localeCompare(b.projectName) || String(b._createdAt).localeCompare(String(a._createdAt)));
  links.forEach(l => delete l._createdAt);
  return links;
}

// ── Main describer ───────────────────────────────────────────────────────────

/**
 * Resolve one audit entry into names and links.
 * @returns {{actor, subject, project, version, test, setup, execution, account,
 *            versionLinks, idLabels}} - nullable except actor and the last two.
 */
function describeAuditLog(log, cache = newAuditCache()) {
  const before = safeParse(log.before);
  const after  = safeParse(log.after);
  // Union of both snapshots: an UPDATE that re-pointed a link mentions two
  // testDefIds, and both deserve a name.
  const snap = { ...(before || {}), ...(after || {}) };

  let project = null, version = null, test = null, versionTest = null,
      execution = null, account = null, subject = null;

  // 1. The record the entry is *about*. Deleted records are rebuilt from the
  //    snapshot the entry itself carries, so a DELETE still reads by name.
  const entityId = log.entityId;
  switch (log.entity) {
    case 'projects': {
      const row = get(cache, 'projects', entityId);
      project = projectRef(row) || projectRef({ id: entityId, name: snap.name }, true);
      subject = project;
      break;
    }
    case 'versions': {
      const row = get(cache, 'versions', entityId);
      version = versionRef(row, cache) ||
                versionRef({ id: entityId, name: snap.name, projectId: snap.projectId, status: snap.status }, cache, true);
      subject = version;
      break;
    }
    case 'tests': {
      const row = get(cache, 'tests', entityId);
      test = testRef(row) ||
             testRef({ id: entityId, testId: snap.testId, title: snap.title, type: snap.type }, true);
      subject = test;
      break;
    }
    case 'versionTests': {
      const row = get(cache, 'versionTests', entityId);
      versionTest = versionTestRef(row, cache) ||
                    versionTestRef({ id: entityId, versionId: snap.versionId, testDefId: snap.testDefId }, cache, true);
      subject = versionTest;
      break;
    }
    case 'executions': {
      const row = get(cache, 'executions', entityId);
      execution = executionRef(row, cache) || executionRef({ ...snap, id: entityId }, cache, true);
      subject = execution;
      break;
    }
    case 'users': {
      const row = get(cache, 'users', entityId);
      account = userRef(row) ||
                userRef({ id: entityId, name: snap.name, username: snap.username, role: snap.role }, true);
      subject = account;
      break;
    }
    case 'settings':
      subject = { kind: 'settings', id: entityId, label: entityId === 'google-drive' ? 'Google Drive' : entityId };
      break;
    case 'approvals':
      subject = { kind: 'approval', id: entityId, label: `${snap.scope === 'VERSION' ? 'Version' : 'Verification'} sign-off`, status: snap.status || '' };
      break;
    case 'signatures':
      subject = { kind: 'signature', id: entityId, label: prettyEnum(snap.meaning) || 'Signature' };
      break;
    case 'evidence':
      subject = { kind: 'evidence', id: entityId, label: snap.filename || 'Evidence file' };
      break;
    case 'pdfArchives': {
      const row = get(cache, 'pdfArchives', entityId);
      const src = row ||
        { id: entityId, filename: snap.filename, projectId: snap.projectId, versionId: snap.versionId };
      subject = pdfArchiveRef(src, !row);
      // An archived report is placeable only through the version it reports on:
      // the live row while it exists, the entry's own snapshot (which also
      // carries the names) once it has been deleted.
      if (src.versionId) {
        version = versionRef(get(cache, 'versions', src.versionId), cache) ||
                  versionRef({ id: src.versionId, name: snap.versionName, projectId: src.projectId }, cache, true);
      }
      break;
    }
    default:
      subject = { kind: log.entity, id: entityId, label: entityId || '' };
  }

  // 2. Walk up whatever chain the payload points along: evidence → execution →
  //    version link → verification + version → project.
  if (!execution && snap.executionId) execution = executionRef(get(cache, 'executions', snap.executionId), cache);
  const executionRow = execution ? get(cache, 'executions', execution.id) : null;
  const vtId = (executionRow?.versionTestId) || snap.versionTestId;
  if (!versionTest && vtId) versionTest = versionTestRef(get(cache, 'versionTests', vtId), cache);

  const vtRow = versionTest ? get(cache, 'versionTests', versionTest.id) : null;
  if (!test && vtRow) test = testRef(get(cache, 'tests', vtRow.testDefId));
  if (!test && snap.testDefId) test = testRef(get(cache, 'tests', snap.testDefId));
  if (!version && vtRow) version = versionRef(get(cache, 'versions', vtRow.versionId), cache);
  if (!version && snap.versionId) version = versionRef(get(cache, 'versions', snap.versionId), cache);
  if (!version && snap.importedIntoVersionId) version = versionRef(get(cache, 'versions', snap.importedIntoVersionId), cache);
  if (!version && log.entity === 'signatures' && snap.entityType === 'VERSION') {
    version = versionRef(get(cache, 'versions', snap.entityId), cache);
  }
  if (!project && version?.projectId) project = projectRef(get(cache, 'projects', version.projectId));
  if (!project && snap.projectId) project = projectRef(get(cache, 'projects', snap.projectId));
  if (!account && log.entity !== 'users' && snap.executorId) account = userRef(get(cache, 'users', snap.executorId));

  // 3. Which setup (condition) of a setup-tracked verification this concerns -
  //    `setupId` is human but scoped to its verification, so pair it with the
  //    setup's label.
  let setup = null;
  const setupId = snap.setupId || executionRow?.setupId;
  if (setupId) {
    const row = test ? db.setups.findOne({ testId: test.id, setupId }) : null;
    setup = { kind: 'setup', setupId, label: row?.label || setupId, status: row?.status || '' };
  }

  // 4. A run, a signature, a sign-off request or an evidence file means nothing
  //    on its own - name it after the verification (or version) it belongs to.
  if (subject && ['execution', 'signature', 'evidence', 'approval'].includes(subject.kind)) {
    const anchor = test?.label || version?.label || '';
    if (anchor) {
      subject = { ...subject, label: subject.kind === 'execution'
        ? [anchor, prettyEnum(subject.result), setup?.setupId].filter(Boolean).join(' · ')
        : `${subject.label} · ${anchor}` };
    }
  }

  // 5. A name for every UUID the payload mentions - a flat id → label map, so
  //    the field table can print the name beside each raw ID.
  const idLabels = {};
  const addLabel = (ref) => { if (ref?.id && ref.label && !idLabels[ref.id]) idLabels[ref.id] = ref.label; };
  // Both snapshots, not the merged one: an edit that re-pointed a link mentions
  // two different IDs in the same field and both sides need a name.
  for (const [key, value] of [...Object.entries(before || {}), ...Object.entries(after || {})]) {
    const collection = ID_FIELDS[key];
    if (!collection || typeof value !== 'string' || !UUID_RE.test(value) || idLabels[value]) continue;
    const row = get(cache, collection, value);
    if (!row) continue;
    addLabel(
      collection === 'projects'     ? projectRef(row) :
      collection === 'versions'     ? versionRef(row, cache) :
      collection === 'tests'        ? testRef(row) :
      collection === 'users'        ? userRef(row) :
      collection === 'executions'   ? executionRef(row, cache) :
      collection === 'versionTests' ? versionTestRef(row, cache) :
      collection === 'signatures'   ? { id: row.id,
                                        label: [prettyEnum(row.meaning), userRef(get(cache, 'users', row.userId))?.name]
                                          .filter(Boolean).join(' by ') || 'Signature' } :
      { id: row.id, label: row.id });
  }
  // The entry's own subject and chain, so `entityId` reads by name too.
  [subject, project, version, test, versionTest, execution, account].forEach(addLabel);

  // 6. Who did it. Actions taken by the CI webhook (no session) are 'system'.
  const actor = (!log.userId || log.userId === 'system')
    ? { kind: 'user', id: 'system', label: 'system', name: 'system' }
    : userRef(get(cache, 'users', log.userId)) ||
      { kind: 'user', id: log.userId, label: log.userId, name: log.userId, deleted: true };

  return {
    actor, subject,
    project, version, test, setup, execution, account,
    // A verification's current version links - the answer to "where did this
    // new verification land?" for CREATE/IMPORT, and still useful later.
    versionLinks: log.entity === 'tests' && !subject?.deleted ? versionLinksFor(entityId, cache) : [],
    idLabels,
  };
}

/** One entry as the API serves it: the stored row + `userName` + `context`. */
function enrichAuditLog(log, cache = newAuditCache()) {
  const context = describeAuditLog(log, cache);
  return { ...log, userName: context.actor.name, context };
}

/** Same, for a page of entries - one shared lookup cache for the whole page. */
function enrichAuditLogs(logs) {
  const cache = newAuditCache();
  return logs.map(l => enrichAuditLog(l, cache));
}

module.exports = { describeAuditLog, enrichAuditLog, enrichAuditLogs, newAuditCache };

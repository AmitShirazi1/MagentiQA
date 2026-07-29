const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const { audit } = require('../lib/audit');
const { requireAuth, requireRole } = require('../lib/auth');
const { saveSetups } = require('../lib/setups');
const { setupRollup, effectiveStatus, versionTestUnits } = require('../lib/rollup');
const { deleteVersionTestCascade, resetVersionTestExecutions, resetSetupUnitExecutions, removeFiles } = require('../lib/cascade');
const { autoRequestIfComplete } = require('../lib/approvals');
const { FROZEN_VERSION_STATES, isFrozenVersion, frozenVersionError } = require('../lib/versions');
const { v4: uuidv4 } = require('uuid');

// ── Setup-tracking helpers ─────────────────────────────────────────────────────
// A "setup-tracked" verification (type SETUP_TRACKED) owns a dynamic setups
// table: ordered `setupColumns` (header labels) + `setups` rows. Each setup is
// one condition the test must be performed under, with an editable baseline
// Status/Tester mirrored from the source xlsx tracker. `saveSetups` lives in
// lib/setups.js so the importer writes setups the same way.

/** Setup rows for a test, ordered, with `data` parsed back to an object. */
function loadSetups(testId) {
  return db.setups.query({ filter: { testId }, sortBy: 'order', sortDir: 'asc' })
    .map(s => ({ ...s, data: safeParse(s.data, {}) }));
}

/** Baseline coverage from the setups' editable status. */
function coverageOf(setups) {
  const total  = setups.length;
  const passed = setups.filter(s => s.status === 'PASSED').length;
  const failed = setups.filter(s => s.status === 'FAILED').length;
  const pending = total - passed - failed;
  return { total, passed, failed, pending };
}

function safeParse(json, fallback) {
  try { return JSON.parse(json); } catch { return fallback; }
}

/** Decorate a raw test record with parsed tags/columns + setups + coverage. */
function decorateTest(t, { withSetups = true } = {}) {
  const type = t.type || 'STANDARD';
  const out = {
    ...t,
    type,
    tags: safeParse(t.tags, []),
    setupColumns: safeParse(t.setupColumns, []),
    setupMeta:    safeParse(t.setupMeta, {}),
  };
  if (type === 'SETUP_TRACKED' && withSetups) {
    out.setups = loadSetups(t.id);
    out.setupCoverage = coverageOf(out.setups);
  }
  return out;
}

/**
 * Where every verification definition is used: a Map of
 * testDefId → [{ projectId, projectName, versionId, versionName, versionStatus }].
 *
 * Built from three full reads rather than a query per test - the library lists
 * the whole catalogue at once, so an N+1 walk of versionTests → versions →
 * projects would dominate the endpoint. Links whose version no longer resolves
 * are dropped, and a test linked twice to the same version counts once (there's
 * no unique index on (versionId, testDefId)).
 */
function versionLinkIndex() {
  const projects = new Map(db.projects.findAll().map(p => [p.id, p]));
  const versions = new Map(db.versions.findAll().map(v => [v.id, v]));
  const index = new Map();

  for (const vt of db.versionTests.findAll()) {
    const version = versions.get(vt.versionId);
    if (!version) continue;
    const list = index.get(vt.testDefId) || [];
    if (list.some(l => l.versionId === version.id)) continue;
    list.push({
      projectId: version.projectId,
      projectName: projects.get(version.projectId)?.name || 'Unknown project',
      versionId: version.id,
      versionName: version.name,
      versionStatus: version.status,
      _createdAt: version.createdAt,
    });
    index.set(vt.testDefId, list);
  }

  // Group by project, newest version first - the same order the versions list uses.
  for (const list of index.values()) {
    list.sort((a, b) =>
      a.projectName.localeCompare(b.projectName) || String(b._createdAt).localeCompare(String(a._createdAt)));
    list.forEach(l => delete l._createdAt);
  }
  return index;
}

// ── Test Definitions ──────────────────────────────────────────────────────────

// GET /api/tests - list all test definitions
router.get('/', requireAuth, (req, res) => {
  const { search, path: pathFilter, tag, type, projectId, versionId } = req.query;
  const links = versionLinkIndex();
  let tests = db.tests.query({ sortBy: 'testId', sortDir: 'asc' });

  if (search) {
    const q = search.toLowerCase();
    tests = tests.filter(t =>
      t.title?.toLowerCase().includes(q) ||
      t.testId?.toLowerCase().includes(q) ||
      t.description?.toLowerCase().includes(q)
    );
  }
  if (pathFilter) tests = tests.filter(t => t.path?.startsWith(pathFilter));
  if (type) tests = tests.filter(t => (t.type || 'STANDARD') === type);
  if (tag) tests = tests.filter(t => safeParse(t.tags, []).includes(tag));
  // Narrow to what is linked to one version, or anywhere in one project.
  if (versionId)      tests = tests.filter(t => (links.get(t.id) || []).some(l => l.versionId === versionId));
  else if (projectId) tests = tests.filter(t => (links.get(t.id) || []).some(l => l.projectId === projectId));

  const result = tests.map(t => ({
    ...decorateTest(t),
    steps: db.steps.query({ filter: { testId: t.id }, sortBy: 'order', sortDir: 'asc' }),
    links: links.get(t.id) || [],
  }));
  res.json(result);
});

// GET /api/tests/:id
router.get('/:id', requireAuth, (req, res) => {
  const test = db.tests.findById(req.params.id);
  if (!test) return res.status(404).json({ error: 'Not found' });
  const steps = db.steps.query({ filter: { testId: test.id }, sortBy: 'order', sortDir: 'asc' });
  res.json({ ...decorateTest(test), steps, links: versionLinkIndex().get(test.id) || [] });
});

// POST /api/tests
router.post('/', requireAuth, (req, res) => {
  const { title, tags, description, objective, preconditions, setup, configurations, configuration, files, notes, steps,
          type, setupColumns, setupMeta, setups } = req.body;
  const testPath = req.body.path;
  if (!title) return res.status(400).json({ error: 'title required' });

  const isTracked = type === 'SETUP_TRACKED';
  const test = db.tests.create({
    testId: db.nextTestId(),
    title,
    path: testPath || '',
    tags: JSON.stringify(Array.isArray(tags) ? tags : []),
    description: description || '',
    objective: objective || '',
    preconditions: preconditions || '',
    setup: setup || '',
    configuration: configuration || configurations || '',
    files: files || '',
    notes: notes || '',
    type: isTracked ? 'SETUP_TRACKED' : 'STANDARD',
    setupColumns: JSON.stringify(isTracked && Array.isArray(setupColumns) ? setupColumns : []),
    setupMeta: JSON.stringify(isTracked ? (setupMeta || {}) : {}),
  });

  // Create steps
  if (Array.isArray(steps)) {
    for (const s of steps) {
      db.steps.create({ testId: test.id, order: s.order, action: s.action, expectedResult: s.expectedResult || '' });
    }
  }
  if (isTracked) saveSetups(test.id, setups);

  audit(req.user.id, 'CREATE', 'tests', test.id, null, test, req);
  const savedSteps = db.steps.query({ filter: { testId: test.id }, sortBy: 'order', sortDir: 'asc' });
  res.status(201).json({ ...decorateTest(test), steps: savedSteps });
});

// Fields a client may write on a test definition. Everything else (testId,
// type, execTimeSamples, avgExecutionMs, createdAt, …) is server-managed.
const TEST_WRITABLE = ['title', 'path', 'description', 'objective', 'preconditions',
                       'setup', 'configuration', 'files', 'notes', 'sourceFile'];

// Versions in the frozen workflow states (lib/versions.js) are closed records: a
// definition edit never disturbs their recorded (signed) executions. Everything
// else (Draft / In Verification) is still open and gets auto-reset when the edit
// invalidates prior runs.

// Canonical, key-order-independent serialisation of a setup's descriptive data,
// for detecting whether a specific setup's details actually changed.
function canonData(obj) {
  const o = obj || {};
  return JSON.stringify(Object.keys(o).sort().reduce((a, k) => { a[k] = o[k]; return a; }, {}));
}

// Ordered action+expectedResult sequence differs → the steps meaningfully changed.
function stepsDiffer(a, b) {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    if ((a[i].action || '').trim() !== (b[i].action || '').trim()) return true;
    if ((a[i].expectedResult || '').trim() !== (b[i].expectedResult || '').trim()) return true;
  }
  return false;
}

// PUT /api/tests/:id
router.put('/:id', requireAuth, (req, res) => {
  const id = req.params.id;
  const before = db.tests.findById(id);
  if (!before) return res.status(404).json({ error: 'Not found' });

  // Snapshot steps + setup details BEFORE the update replaces them, so we can tell
  // what actually changed and auto-reset the affected executions afterwards.
  const oldSteps = db.steps.query({ filter: { testId: id }, sortBy: 'order', sortDir: 'asc' });
  const oldSetupData = new Map();
  if ((before.type || 'STANDARD') === 'SETUP_TRACKED') {
    for (const s of db.setups.findAll({ testId: id })) oldSetupData.set(s.setupId, canonData(safeParse(s.data, {})));
  }

  const { steps, tags, configurations, setupColumns, setupMeta, setups, type } = req.body;
  const fields = {};
  for (const key of TEST_WRITABLE) {
    if (req.body[key] !== undefined) fields[key] = req.body[key];
  }
  if (configurations && !fields.configuration) fields.configuration = configurations;

  // Keep the type unless explicitly changed (conversion goes through /convert).
  if (type) fields.type = type === 'SETUP_TRACKED' ? 'SETUP_TRACKED' : 'STANDARD';
  if (setupColumns !== undefined) fields.setupColumns = JSON.stringify(Array.isArray(setupColumns) ? setupColumns : []);
  if (setupMeta !== undefined) fields.setupMeta = JSON.stringify(setupMeta || {});

  const updated = db.tests.update(id, {
    ...fields,
    tags: tags ? JSON.stringify(Array.isArray(tags) ? tags : []) : before.tags,
  });

  // Replace steps if provided
  if (Array.isArray(steps)) {
    for (const s of db.steps.findAll({ testId: id })) db.steps.delete(s.id);
    for (const s of steps) {
      db.steps.create({ testId: id, order: s.order, action: s.action, expectedResult: s.expectedResult || '' });
    }
  }
  // Replace setups if provided (only meaningful for setup-tracked tests)
  const isTracked = (updated.type || 'STANDARD') === 'SETUP_TRACKED';
  if (Array.isArray(setups) && isTracked) {
    saveSetups(id, setups);
  }

  audit(req.user.id, 'UPDATE', 'tests', id, before, updated, req);
  const savedSteps = db.steps.query({ filter: { testId: id }, sortBy: 'order', sortDir: 'asc' });

  // ── Auto-reset invalidated executions ──────────────────────────────────────
  // Editing the steps / expected results invalidates every recorded run of this
  // verification, so it resets to Not Started in each still-open version. Editing
  // one setup's details invalidates only that setup, so only that setup's runs are
  // reset. Frozen (Verified/Released/Obsolete) versions are never touched.
  const stepsChanged = Array.isArray(steps) && stepsDiffer(oldSteps, savedSteps);
  let changedSetupIds = [];
  if (isTracked && Array.isArray(setups)) {
    for (const s of db.setups.findAll({ testId: id })) {
      const old = oldSetupData.get(s.setupId);
      if (old !== undefined && old !== canonData(safeParse(s.data, {}))) changedSetupIds.push(s.setupId);
    }
  }

  const autoReset = { versions: 0, verifications: 0 };
  if (stepsChanged || changedSetupIds.length) {
    const files = [];
    const affectedVersions = new Set();
    const resets = [];
    db.transaction(() => {
      for (const vt of db.versionTests.findAll({ testDefId: id })) {
        const version = db.versions.findById(vt.versionId);
        if (!version || FROZEN_VERSION_STATES.has(version.status)) continue;
        const snapshot = { ...vt };

        if (stepsChanged) {
          const hasWork = vt.status !== 'NOT_STARTED'
            || db.executions.findAll({ versionTestId: vt.id }).length > 0
            || db.executionDrafts.findAll({ versionTestId: vt.id }).length > 0;
          if (!hasWork) continue;
          const counts = resetVersionTestExecutions(vt.id, files, { clearSetups: false });
          db.versionTests.update(vt.id, { status: 'NOT_STARTED', workflowState: 'DRAFT' });
          resets.push({ vtId: vt.id, before: snapshot, after: { status: 'NOT_STARTED', reason: 'steps-edited', deleted: counts } });
          affectedVersions.add(vt.versionId);
        } else {
          let deleted = 0;
          for (const sid of changedSetupIds) deleted += resetSetupUnitExecutions(vt.id, sid, files).executions;
          if (!deleted) continue;
          const status = setupRollup(db.setups.findAll({ testId: id }), db.executions.findAll({ versionTestId: vt.id })).status;
          db.versionTests.update(vt.id, { status });
          resets.push({ vtId: vt.id, before: snapshot, after: { status, reason: 'setup-edited', setups: changedSetupIds } });
          affectedVersions.add(vt.versionId);
        }
      }
    });
    removeFiles(files);
    for (const vId of affectedVersions) autoRequestIfComplete(vId, req.user.id, req);
    for (const r of resets) audit(req.user.id, 'RESET', 'versionTests', r.vtId, r.before, r.after, req);
    autoReset.versions = affectedVersions.size;
    autoReset.verifications = resets.length;
  }

  res.json({ ...decorateTest(updated), steps: savedSteps, autoReset });
});

// Destroys signed execution history everywhere the definition is linked - same
// authority as unlinking: ADMIN, APPROVER or QA_ENGINEER.
router.delete('/:id', requireAuth, requireRole('ADMIN', 'APPROVER', 'QA_ENGINEER'), (req, res) => {
  const before = db.tests.findById(req.params.id);
  if (!before) return res.status(404).json({ error: 'Not found' });
  const files = [];
  const affectedVersions = [...new Set(db.versionTests.findAll({ testDefId: req.params.id }).map(vt => vt.versionId))];
  db.transaction(() => {
    // Unlink from every version (and drop those runs) so no ghost version-test
    // rows are left pointing at a now-deleted definition.
    db.versionTests.findAll({ testDefId: req.params.id }).forEach(vt => deleteVersionTestCascade(vt.id, files));
    db.steps.findAll({ testId: req.params.id }).forEach(s => db.steps.delete(s.id));
    db.setups.findAll({ testId: req.params.id }).forEach(s => db.setups.delete(s.id));
    db.tests.delete(req.params.id);
  });
  removeFiles(files);   // only after the transaction committed
  audit(req.user.id, 'DELETE', 'tests', req.params.id, before, null, req);
  // Every version it was linked to just lost a unit - re-evaluate their sign-offs.
  for (const vId of affectedVersions) autoRequestIfComplete(vId, req.user.id, req);
  res.json({ ok: true });
});

// POST /api/tests/:id/convert - switch a verification between STANDARD and
// SETUP_TRACKED. Standard→tracked seeds a setups table; tracked→standard strips
// all setups but keeps the verification (fields + steps).
router.post('/:id/convert', requireAuth, (req, res) => {
  const before = db.tests.findById(req.params.id);
  if (!before) return res.status(404).json({ error: 'Not found' });
  const to = req.body.to === 'SETUP_TRACKED' ? 'SETUP_TRACKED' : 'STANDARD';

  let patch;
  if (to === 'SETUP_TRACKED') {
    const columns = Array.isArray(req.body.setupColumns) && req.body.setupColumns.length
      ? req.body.setupColumns
      : ['Test ID', 'Setup Details', 'Status', 'Tester Name'];
    const meta = req.body.setupMeta || {
      idColumn:     columns.find(c => /^test\s*id$/i.test(c)) || columns[0],
      statusColumn: columns.find(c => /status/i.test(c)) || null,
      testerColumn: columns.find(c => /tester/i.test(c)) || null,
    };
    patch = { type: 'SETUP_TRACKED', setupColumns: JSON.stringify(columns), setupMeta: JSON.stringify(meta) };
    const updated = db.tests.update(req.params.id, patch);
    if (Array.isArray(req.body.setups)) saveSetups(req.params.id, req.body.setups);
    audit(req.user.id, 'UPDATE', 'tests', req.params.id, before, updated, req);
    const steps = db.steps.query({ filter: { testId: req.params.id }, sortBy: 'order', sortDir: 'asc' });
    return res.json({ ...decorateTest(updated), steps });
  }

  // → STANDARD: strip the setups table.
  db.setups.findAll({ testId: req.params.id }).forEach(s => db.setups.delete(s.id));
  const updated = db.tests.update(req.params.id, {
    type: 'STANDARD', setupColumns: JSON.stringify([]), setupMeta: JSON.stringify({}),
  });
  audit(req.user.id, 'UPDATE', 'tests', req.params.id, before, updated, req);
  const steps = db.steps.query({ filter: { testId: req.params.id }, sortBy: 'order', sortDir: 'asc' });
  res.json({ ...decorateTest(updated), steps });
});

// ── Version Tests (tests linked to a specific version) ────────────────────────

// GET /api/tests/version/:versionId
router.get('/version/:versionId', requireAuth, (req, res) => {
  const vTests = db.versionTests.query({
    filter: { versionId: req.params.versionId },
    sortBy: 'createdAt',
    sortDir: 'asc',
  }).filter(vt => db.tests.findById(vt.testDefId));   // skip links to deleted definitions

  const result = vTests.map(vt => {
    const test = db.tests.findById(vt.testDefId);
    const steps = db.steps.query({ filter: { testId: vt.testDefId }, sortBy: 'order', sortDir: 'asc' });
    const executions = db.executions.findAll({ versionTestId: vt.id });
    const lastExec = executions.sort((a, b) => b.executedAt > a.executedAt ? 1 : -1)[0];

    let decorated = test ? { ...decorateTest(test), steps } : null;

    // Every verification's overall status is draft-aware (effectiveStatus), so an
    // unsigned shared draft (a blocked or in-progress step mark) is reflected here
    // and stays consistent with the dashboard KPIs and the version view. For a
    // setup-tracked verification effectiveStatus summarises all its setups: BLOCKED
    // if any setup has a blocked mark, else IN_PROGRESS if any setup is being worked
    // or only some are executed, else the signed rollup (PASSED when every setup
    // passed, PARTIAL when all ran with mixed results, NOT_STARTED when none has
    // been touched). A standard verification keeps its draft override or stored
    // status. `versionCoverage` exposes the signed passed/executed/total counts the
    // badge shows.
    let status = effectiveStatus(vt);
    let versionCoverage = null;
    if (decorated && decorated.type === 'SETUP_TRACKED') {
      const roll = setupRollup(decorated.setups, executions);
      versionCoverage = { covered: roll.passed, executed: roll.executed, total: roll.total };
    }

    // Countable units for the hierarchical version view: standard tests yield one
    // unit; setup-tracked tests yield one per setup (draft-aware status + who ran
    // it). The unit statuses are what the version-view stats/KPIs count.
    const setupById = new Map((decorated?.setups || []).map(s => [s.setupId, s]));
    // In-progress (unsigned) drafts for this version-test, indexed by setup, used
    // for the debug "Execution time" column below.
    const draftBySetup = new Map();
    for (const d of db.executionDrafts.findAll({ versionTestId: vt.id })) {
      draftBySetup.set(d.setupId || null, d);
    }
    const units = versionTestUnits(vt).map(u => {
      // Debug column: the ACTUAL on-screen time for this unit in THIS version.
      // While a run is in progress (screen opened, not yet signed) show the draft's
      // banked time; once signed show the run's duration; otherwise none. Standard
      // tests carry their signed run in `lastExec` (their unit has no execution);
      // each setup unit uses its own latest signed run.
      const draft = draftBySetup.get(u.setupId || null);
      const signed = u.setupId ? u.execution : lastExec;
      let execMs = null;
      // A draft's banked time only shows once the run has actual step marks -
      // otherwise merely opening a setup would display an "Execution time" on a
      // unit that still reads Not Started.
      const draftHasMarks = (draft?.stepResults || []).some(r => r.result);
      if (draft && draftHasMarks && (draft.accumulatedMs || 0) > 0) execMs = draft.accumulatedMs;
      else if (signed && signed.durationMs != null) execMs = signed.durationMs;
      return {
        setupId: u.setupId,
        status: u.status,
        testerName: u.execution ? (db.users.findById(u.execution.executorId)?.name || null) : null,
        lastExecutedAt: u.execution?.executedAt || null,
        setupData: u.setupId ? (setupById.get(u.setupId)?.data || null) : null,
        execMs,
      };
    });

    return {
      ...vt,
      status,
      test: decorated,
      executionCount: executions.length,
      lastExecutedAt: lastExec?.executedAt || null,
      lastResult: lastExec?.result || null,
      versionCoverage,
      units,
    };
  });
  res.json(result);
});

// POST /api/tests/version/:versionId - add a test to a version
router.post('/version/:versionId', requireAuth, (req, res) => {
  const { testDefId, configurations, assignedTo } = req.body;
  if (!testDefId) return res.status(400).json({ error: 'testDefId required' });
  const version = db.versions.findById(req.params.versionId);
  if (!version) return res.status(404).json({ error: 'Version not found' });
  if (!db.tests.findById(testDefId)) return res.status(404).json({ error: 'Test not found' });

  // A Verified / Released / Obsolete version is a closed record - its scope must
  // not grow after sign-off, or the version no longer matches its approved report.
  if (isFrozenVersion(version)) return res.status(409).json({ error: frozenVersionError(version) });

  // A verification belongs to exactly one project - it may span several of that
  // project's versions, but never two projects. Refuse the second project rather
  // than let the library grow links nobody can interpret.
  const foreign = db.versionTests.findAll({ testDefId })
    .map(vt => db.versions.findById(vt.versionId))
    .find(v => v && v.projectId !== version.projectId);
  if (foreign) {
    const owner = db.projects.findById(foreign.projectId);
    return res.status(409).json({
      error: `This verification already belongs to "${owner?.name || 'another project'}". ` +
        'A verification can only be linked to versions of one project - unlink it from that project first.',
    });
  }

  const vt = db.versionTests.create({
    versionId: req.params.versionId,
    testDefId,
    status: 'NOT_STARTED',
    workflowState: 'DRAFT',
    configurations: configurations || '',
    assignedTo: assignedTo || null,
  });
  audit(req.user.id, 'CREATE', 'versionTests', vt.id, null, vt, req);
  // The version just gained an uncovered unit, so it is no longer at 100% - an
  // auto-requested sign-off must be withdrawn rather than left pending against a
  // scope that has grown since it was raised.
  autoRequestIfComplete(req.params.versionId, req.user.id, req);
  res.status(201).json(vt);
});

// PUT /api/tests/version/:versionId/:vtId - only link metadata is writable.
// `status` in particular is derived from signed executions and must never be
// set directly (it would fabricate a verdict with no run behind it).
router.put('/version/:versionId/:vtId', requireAuth, (req, res) => {
  const before = db.versionTests.findById(req.params.vtId);
  if (!before) return res.status(404).json({ error: 'Not found' });
  const patch = {};
  for (const key of ['configurations', 'assignedTo']) {
    if (req.body[key] !== undefined) patch[key] = req.body[key];
  }
  const updated = db.versionTests.update(req.params.vtId, patch);
  audit(req.user.id, 'UPDATE', 'versionTests', req.params.vtId, before, updated, req);
  res.json(updated);
});

// POST /api/tests/version/:versionId/:vtId/reset - wipe this verification's
// execution history in the version and return it to NOT_STARTED. Deletes signed
// records, so it carries the same guard as delete/unlink: ADMIN, APPROVER or
// QA_ENGINEER.
router.post('/version/:versionId/:vtId/reset', requireAuth, requireRole('ADMIN', 'APPROVER', 'QA_ENGINEER'), (req, res) => {
  const before = db.versionTests.findById(req.params.vtId);
  if (!before) return res.status(404).json({ error: 'Not found' });

  let counts;
  const files = [];
  db.transaction(() => {
    counts = resetVersionTestExecutions(req.params.vtId, files);
    db.versionTests.update(req.params.vtId, { status: 'NOT_STARTED', workflowState: 'DRAFT' });
  });
  removeFiles(files);   // only after the transaction committed
  // Coverage just dropped - withdraw any auto-requested version sign-off that no
  // longer reflects 100% completion.
  autoRequestIfComplete(before.versionId, req.user.id, req);
  audit(req.user.id, 'RESET', 'versionTests', req.params.vtId, before,
    { status: 'NOT_STARTED', deleted: counts }, req);
  res.json({ ok: true, ...counts });
});

// DELETE /api/tests/version/:versionId/:vtId - unlinking destroys this link's
// signed history, so it carries the same role guard as deleting the definition.
router.delete('/version/:versionId/:vtId', requireAuth, requireRole('ADMIN', 'APPROVER', 'QA_ENGINEER'), (req, res) => {
  const before = db.versionTests.findById(req.params.vtId);
  if (!before) return res.status(404).json({ error: 'Not found' });
  // Unlinking also drops this link's executions, signatures, evidence, drafts
  // and approvals - otherwise they'd be orphaned.
  const files = [];
  db.transaction(() => deleteVersionTestCascade(req.params.vtId, files));
  removeFiles(files);   // only after the transaction committed
  audit(req.user.id, 'DELETE', 'versionTests', req.params.vtId, before, null, req);
  // Coverage just changed in the other direction: dropping the last uncovered
  // verification completes the version, so re-evaluate its auto sign-off.
  autoRequestIfComplete(before.versionId, req.user.id, req);
  res.json({ ok: true });
});

module.exports = router;

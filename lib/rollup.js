/**
 * lib/rollup.js - overall status for a setup-tracked verification.
 *
 * A setup-tracked verification owns several setups (conditions), each executed
 * independently. The version-test's single `status` field must summarise all of
 * them rather than just mirroring the most recent execution. Rules:
 *
 *   - no setup executed yet            → NOT_STARTED
 *   - ≥1 setup blocked                 → BLOCKED      (count = passed/total)
 *   - at least one setup not executed  → IN_PROGRESS  (count = executed/total)
 *   - all executed, all passed         → PASSED       (count = passed/total)
 *   - all executed, none passed        → FAILED       (count = passed/total)
 *   - all executed, mixed              → PARTIAL      (count = passed/total)
 *
 * A blocked setup needs attention regardless of the other setups' progress, so
 * BLOCKED wins over IN_PROGRESS/PARTIAL - the same precedence the draft override
 * uses, so signing a blocked result never silently downgrades the status. A
 * verification is never reported as fully FAILED while ≥1 setup has passed -
 * PARTIAL carries that nuance instead.
 */

const db = require('./db');

/** Latest (by executedAt) execution per setupId, ignoring setup-less runs. */
function latestBySetup(executions) {
  const byId = new Map();
  for (const e of executions) {
    if (!e.setupId) continue;
    const cur = byId.get(e.setupId);
    if (!cur || (e.executedAt || '') > (cur.executedAt || '')) byId.set(e.setupId, e);
  }
  return byId;
}

/**
 * Roll up a setup-tracked verification's overall status.
 * @param {Array<{setupId:string}>} setups  the verification's setup rows
 * @param {Array} executions                all executions for the version-test
 * @returns {{status:string,total:number,executed:number,passed:number}}
 */
function setupRollup(setups, executions) {
  const latest = latestBySetup(executions);
  const total = setups.length;
  let executed = 0, passed = 0, blocked = 0, na = 0;
  for (const s of setups) {
    const ex = latest.get(s.setupId);
    if (!ex) continue;
    executed++;
    if (ex.result === 'PASSED') passed++;
    else if (ex.result === 'BLOCKED') blocked++;
    else if (ex.result === 'NOT_APPLICABLE') na++;
  }

  // N/A is terminal but neutral: it neither passes nor fails a setup. A
  // verification whose setups all resolved PASSED-or-N/A is PASSED (all-N/A is
  // NOT_APPLICABLE outright); with nothing passing at all the verification failed
  // outright, and PARTIAL is reserved for the genuinely mixed outcome.
  let status;
  if (total === 0 || executed === 0) status = 'NOT_STARTED';
  else if (blocked > 0)              status = 'BLOCKED';
  else if (executed < total)         status = 'IN_PROGRESS';
  else if (na === total)             status = 'NOT_APPLICABLE';
  else if (passed + na === total)    status = 'PASSED';
  else if (passed === 0)             status = 'FAILED';
  else                               status = 'PARTIAL';

  return { status, total, executed, passed };
}

/**
 * In-progress override from a shared (unsigned) draft. Drafts live in their own
 * collection and never touch signed executions or the PDF report - but the live
 * version view reflects them: a draft whose step marks include a BLOCKED step
 * reads BLOCKED; any other recorded step mark reads IN_PROGRESS. A draft with no
 * step marks (only notes) is ignored. Returns 'BLOCKED' | 'IN_PROGRESS' | null.
 */
function draftMarkStatus(draft) {
  const marks = (draft?.stepResults || []).map(r => r.result).filter(Boolean);
  if (marks.includes('BLOCKED')) return 'BLOCKED';
  if (marks.length) return 'IN_PROGRESS';
  return null;
}

/**
 * The draft keys that belong to a verification's executable units: one per setup
 * of a setup-tracked verification, or the single null key of a standard one.
 * Anything else a draft may be filed under is stale - a setup renamed or removed
 * since (an edit, a tracker re-import), or a null-setup run left on a
 * setup-tracked verification - and must be ignored everywhere: such a draft can
 * never be signed, so counting its step marks as live work would pin a fully
 * signed verification at "In progress" for good. lib/cleanup.js sweeps the rows
 * themselves away; this keeps the reader honest in the meantime.
 */
function draftKeysFor(vt) {
  const test = db.tests.findById(vt.testDefId);
  if (!test || (test.type || 'STANDARD') !== 'SETUP_TRACKED') return new Set([null]);
  return new Set(db.setups.findAll({ testId: vt.testDefId }).map(s => s.setupId));
}

/**
 * Draft override for a whole verification, across all its setups. BLOCKED (a
 * blocked step on any setup) wins over IN_PROGRESS; null means no active draft.
 * `keys` limits which drafts count (see draftKeysFor).
 */
function versionTestDraftStatus(versionTestId, keys) {
  let status = null;
  for (const d of db.executionDrafts.findAll({ versionTestId })) {
    if (!keys.has(d.setupId || null)) continue;   // stale draft - no unit owns it
    const m = draftMarkStatus(d);
    if (m === 'BLOCKED') return 'BLOCKED';
    if (m === 'IN_PROGRESS') status = 'IN_PROGRESS';
  }
  return status;
}

/**
 * Effective status of a version-test for aggregate counts. An active shared
 * draft (in-progress or blocked step marks) on one of the verification's own
 * units overrides the last signed result so the version view shows live work;
 * otherwise setup-tracked tests are rolled up across their setups and everything
 * else keeps its stored status (the most recent execution result).
 */
function effectiveStatus(vt) {
  const draft = versionTestDraftStatus(vt.id, draftKeysFor(vt));
  if (draft) return draft;
  const test = db.tests.findById(vt.testDefId);
  if (!test || (test.type || 'STANDARD') !== 'SETUP_TRACKED') return vt.status;
  const setups = db.setups.findAll({ testId: vt.testDefId });
  const executions = db.executions.findAll({ versionTestId: vt.id });
  return setupRollup(setups, executions).status;
}

/** Draft override per setup from draft rows (null key = standard/no setup). */
function draftStatusFromRows(draftRows) {
  const m = new Map();
  for (const d of draftRows) m.set(d.setupId || null, draftMarkStatus(d));
  return m;
}

/** Map any status onto one of the six unit buckets. */
function unitBucket(status) {
  if (status === 'PASSED')         return 'passed';
  if (status === 'FAILED')         return 'failed';
  if (status === 'BLOCKED')        return 'blocked';
  if (status === 'IN_PROGRESS')    return 'inProgress';
  if (status === 'NOT_APPLICABLE') return 'na';
  return 'notStarted';
}

/**
 * The countable **units** of a version-test - the single source of truth for the
 * version view. Each unit carries its own status (draft-aware: an in-progress or
 * blocked shared draft overrides the last signed result):
 *   - a standard verification            → one unit (its stored/draft status)
 *   - each setup of a setup-tracked test  → one unit ("setup-verification couple"),
 *     from that setup's latest execution in this version (or draft override)
 * Setup verdicts split directly into passed/failed/blocked/in-progress/not-started,
 * so there is no PARTIAL at the unit level. Returns an array of
 * { setupId, status, execution } (execution = the latest signed run, or null).
 */
function versionTestUnits(vt, ctx = null) {
  const test = ctx ? ctx.testById.get(vt.testDefId) : db.tests.findById(vt.testDefId);
  const draftRows = ctx ? (ctx.draftsByVt.get(vt.id) || []) : db.executionDrafts.findAll({ versionTestId: vt.id });
  const drafts = draftStatusFromRows(draftRows);
  if (!test || (test.type || 'STANDARD') !== 'SETUP_TRACKED') {
    return [{ setupId: null, status: drafts.get(null) || vt.status || 'NOT_STARTED', execution: null }];
  }
  const setups = ctx ? (ctx.setupsByTest.get(vt.testDefId) || []) : db.setups.findAll({ testId: vt.testDefId });
  const latest = latestBySetup(ctx ? (ctx.execsByVt.get(vt.id) || []) : db.executions.findAll({ versionTestId: vt.id }));
  return setups.map(s => {
    const ex = latest.get(s.setupId) || null;
    return { setupId: s.setupId, status: drafts.get(s.setupId) || ex?.result || 'NOT_STARTED', execution: ex };
  });
}

// Group an array of rows by a key, into a Map of arrays.
function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
}

/**
 * Unit-based status breakdown for a version (the version-view headline). Every
 * setup of a setup-tracked verification is counted on its own, standard
 * verifications count as one unit. Returns
 * { total, notStarted, inProgress, blocked, failed, passed, na }.
 */
function versionUnitStats(versionId) {
  const u = { total: 0, notStarted: 0, inProgress: 0, blocked: 0, failed: 0, passed: 0, na: 0 };
  const allVts = db.versionTests.findAll({ versionId });
  // Batch everything the per-vt unit computation needs into four IN-queries -
  // this runs per version card on the project page, so per-vt queries (the old
  // N+1) added up fast.
  const testIds = [...new Set(allVts.map(vt => vt.testDefId))];
  const vtIds   = allVts.map(vt => vt.id);
  const ctx = {
    testById:    new Map(testIds.map(id => [id, db.tests.findById(id)]).filter(([, t]) => t)),
    draftsByVt:  groupBy(vtIds.length ? db.executionDrafts.findAll({ versionTestId: vtIds }) : [], 'versionTestId'),
    setupsByTest: groupBy(testIds.length ? db.setups.findAll({ testId: testIds }) : [], 'testId'),
    execsByVt:   groupBy(vtIds.length ? db.executions.findAll({ versionTestId: vtIds }) : [], 'versionTestId'),
  };
  const vTests = allVts.filter(vt => ctx.testById.get(vt.testDefId));   // ignore links to deleted definitions
  for (const vt of vTests) {
    for (const unit of versionTestUnits(vt, ctx)) { u[unitBucket(unit.status)]++; u.total++; }
  }
  return u;
}

/**
 * Coverage for a version, counted in **units**. A unit is "covered" once it has a
 * terminal verdict - PASSED, FAILED or N/A; NOT_STARTED, IN_PROGRESS and BLOCKED
 * are "remaining". A version is complete when every unit is covered (so every
 * setup of every setup-tracked verification must have a verdict). Empty versions
 * are never complete. Drives the auto-approval trigger.
 */
function versionCoverage(versionId) {
  const u = versionUnitStats(versionId);
  const covered = u.passed + u.failed + u.na;
  return { total: u.total, covered, isComplete: u.total > 0 && covered === u.total };
}

module.exports = { setupRollup, effectiveStatus, versionCoverage, versionUnitStats, versionTestUnits, unitBucket };

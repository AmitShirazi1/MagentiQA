/**
 * lib/cascade.js - cascade deletes for the version-test join and everything that
 * hangs off it (executions → step results / signatures / evidence files, plus
 * in-progress drafts and approval requests).
 *
 * Used when deleting a version, and when deleting a verification definition that
 * is still linked to versions (so no "ghost" version-test rows are left behind).
 *
 * Evidence files are NOT unlinked here: callers run these functions inside a
 * db.transaction, and deleting files mid-transaction can't be rolled back if a
 * later statement throws. Instead every function collects the files to remove
 * into the `files` array it is given (and returns), and the caller runs
 * removeFiles(files) AFTER the transaction commits.
 */

const fs = require('fs');
const db = require('./db');
const { resolveStoredPath } = require('./storage');

function deleteVersionTestCascade(vtId, files = []) {
  for (const ex of db.executions.findAll({ versionTestId: vtId })) {
    db.stepResults.findAll({ executionId: ex.id }).forEach(r => db.stepResults.delete(r.id));
    db.signatures.findAll({ executionId: ex.id }).forEach(s => db.signatures.delete(s.id));
    for (const ev of db.evidence.findAll({ executionId: ex.id })) {
      files.push(resolveStoredPath(ev.path));
      db.evidence.delete(ev.id);
    }
    db.executions.delete(ex.id);
  }
  db.executionDrafts.findAll({ versionTestId: vtId }).forEach(d => db.executionDrafts.delete(d.id));
  db.approvals.findAll({ versionTestId: vtId }).forEach(a => db.approvals.delete(a.id));
  db.versionTests.delete(vtId);
  return files;
}

/**
 * Wipe a version-test's execution history while keeping the link itself, so the
 * verification returns to a clean NOT_STARTED state. Removes its executions
 * (with step results / signatures / evidence files), in-progress drafts, and any
 * legacy per-verification approval requests; for setup-tracked verifications it
 * also clears each setup's recorded outcome (Status / Tester). The caller is
 * responsible for resetting the version-test's `status`, re-checking the
 * version's auto sign-off, and removing the collected `files` after commit.
 * Returns counts of what was deleted (for the audit log).
 */
function resetVersionTestExecutions(vtId, files = [], opts = {}) {
  const { clearSetups = true } = opts;
  const counts = { executions: 0, signatures: 0, evidence: 0 };
  for (const ex of db.executions.findAll({ versionTestId: vtId })) {
    db.stepResults.findAll({ executionId: ex.id }).forEach(r => db.stepResults.delete(r.id));
    db.signatures.findAll({ executionId: ex.id }).forEach(s => { db.signatures.delete(s.id); counts.signatures++; });
    for (const ev of db.evidence.findAll({ executionId: ex.id })) {
      files.push(resolveStoredPath(ev.path));
      db.evidence.delete(ev.id);
      counts.evidence++;
    }
    db.executions.delete(ex.id);
    counts.executions++;
  }
  db.executionDrafts.findAll({ versionTestId: vtId }).forEach(d => db.executionDrafts.delete(d.id));
  db.approvals.findAll({ versionTestId: vtId }).forEach(a => db.approvals.delete(a.id));

  // Setup-tracked: clear the recorded outcome on each setup so its baseline
  // Status / Tester columns return to blank. Skipped (clearSetups:false) by the
  // auto-reset on definition edits, because setups are shared across versions and
  // a frozen (released) version's report may still reference that baseline.
  if (clearSetups) {
    const vt = db.versionTests.findById(vtId);
    const test = vt && db.tests.findById(vt.testDefId);
    if (test && (test.type || 'STANDARD') === 'SETUP_TRACKED') {
      db.setups.findAll({ testId: vt.testDefId }).forEach(s => db.setups.update(s.id, { status: null, testerName: null }));
    }
  }
  return counts;
}

/**
 * Reset a SINGLE setup unit of a version-test: delete only the executions (with
 * their step results / signatures / evidence) recorded against this `setupId`,
 * plus that setup's in-progress draft. Used by the granular auto-reset when only
 * one setup's details were edited - the verification's other setups are left
 * intact. Does not touch the shared setup baseline or the version-test status
 * (the caller recomputes the rollup). Returns counts of what was deleted.
 */
function resetSetupUnitExecutions(vtId, setupId, files = []) {
  const counts = { executions: 0, signatures: 0, evidence: 0 };
  for (const ex of db.executions.findAll({ versionTestId: vtId })) {
    if ((ex.setupId || null) !== setupId) continue;
    db.stepResults.findAll({ executionId: ex.id }).forEach(r => db.stepResults.delete(r.id));
    db.signatures.findAll({ executionId: ex.id }).forEach(s => { db.signatures.delete(s.id); counts.signatures++; });
    for (const ev of db.evidence.findAll({ executionId: ex.id })) {
      files.push(resolveStoredPath(ev.path));
      db.evidence.delete(ev.id);
      counts.evidence++;
    }
    db.executions.delete(ex.id);
    counts.executions++;
  }
  db.executionDrafts.findAll({ versionTestId: vtId, setupId }).forEach(d => db.executionDrafts.delete(d.id));
  return counts;
}

/**
 * Delete a version and everything under it: its version-tests (deep), its
 * version-level approval requests, and its version-level sign-off signatures.
 */
function deleteVersionCascade(versionId, files = []) {
  for (const vt of db.versionTests.findAll({ versionId })) deleteVersionTestCascade(vt.id, files);
  db.approvals.findAll({ versionId, scope: 'VERSION' }).forEach(a => db.approvals.delete(a.id));
  db.signatures.findAll({ versionId }).forEach(s => db.signatures.delete(s.id));
  db.versions.delete(versionId);
  return files;
}

/** Unlink collected evidence files - call only after the transaction commits. */
function removeFiles(files) {
  for (const p of files) {
    try { fs.unlinkSync(p); } catch { /* already gone */ }
  }
}

module.exports = { deleteVersionTestCascade, resetVersionTestExecutions, resetSetupUnitExecutions, deleteVersionCascade, removeFiles };

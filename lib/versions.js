/**
 * lib/versions.js - version workflow-state helpers.
 *
 * A version in one of the FROZEN states carries a closed, signed record: it has
 * been verified, released or retired, so its **scope** (which verifications it
 * covers) must not change any more - a version whose verification list grows
 * after sign-off no longer matches the report that was approved, and an archived
 * PDF stops matching a freshly generated one.
 *
 * Two rules follow, and both live here so they can't drift apart:
 *   - Adding a verification to a frozen version is refused (routes/tests.js link,
 *     routes/misc.js import). Removing one is NOT refused - that is the operator's
 *     only way to undo a link that landed in the wrong version.
 *   - Editing a definition never resets a frozen version's recorded executions
 *     (routes/tests.js), so its signed results stay exactly as approved.
 */

const FROZEN_VERSION_STATES = new Set(['VERIFIED', 'RELEASED', 'OBSOLETE']);

const VERSION_STATE_LABELS = {
  DRAFT: 'Draft', IN_VERIFICATION: 'In Verification',
  VERIFIED: 'Verified', RELEASED: 'Released', OBSOLETE: 'Obsolete',
};

/** True when this version's scope is closed (see above). */
function isFrozenVersion(version) {
  return !!version && FROZEN_VERSION_STATES.has(version.status);
}

/** The 409 message for an attempt to add a verification to a frozen version. */
function frozenVersionError(version) {
  const state = VERSION_STATE_LABELS[version.status] || version.status;
  return `Version "${version.name}" is ${state} - its verification scope is closed and adding to it ` +
    'would no longer match the approved report. Add the verification to a Draft or In Verification ' +
    'version instead (create a new version if this one is done).';
}

module.exports = { FROZEN_VERSION_STATES, VERSION_STATE_LABELS, isFrozenVersion, frozenVersionError };

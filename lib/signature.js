/**
 * lib/signature.js - FDA 21 CFR Part 11 style electronic signatures
 *
 * Scheme v2 (current): HMAC-SHA256 over userId + entityId + timestamp + meaning
 * + a SHA-256 digest of the signed content, so altering the signed record after
 * the fact is detectable. EXECUTION signatures bind the execution's core fields
 * and step results (executions are immutable by design, so any digest drift is
 * tampering). VERSION signatures carry no content digest - version state
 * legitimately evolves after sign-off, so binding it would flag normal workflow
 * as tampering.
 *
 * Scheme v1 (legacy rows, no `contentDigest`): HMAC over the first four fields
 * only. verify() handles both.
 */

const crypto = require('crypto');
const db = require('./db');
const { audit } = require('./audit');

const DEFAULT_SECRET = 'magentiqa-sig-secret-change-in-production';
const SECRET = process.env.SIGNATURE_SECRET || DEFAULT_SECRET;
const usingDefaultSecret = !process.env.SIGNATURE_SECRET;

function computeHash(userId, entityId, timestamp, meaning, contentDigest) {
  const payload = contentDigest
    ? `${userId}:${entityId}:${timestamp}:${meaning}:${contentDigest}`
    : `${userId}:${entityId}:${timestamp}:${meaning}`;
  return crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
}

/**
 * Canonical digest of an execution's signed content: core result fields plus
 * every step result, in a stable order. Returns null if the execution is gone.
 */
function executionContentDigest(executionId) {
  const ex = db.executions.findById(executionId);
  if (!ex) return null;
  const steps = db.stepResults.findAll({ executionId })
    .map(s => ({ stepId: s.stepId, result: s.result, actual: s.actual || '', comment: s.comment || '' }))
    .sort((a, b) => String(a.stepId).localeCompare(String(b.stepId)));
  const core = {
    versionTestId: ex.versionTestId,
    executorId: ex.executorId,
    result: ex.result,
    summary: ex.summary || '',
    deviations: ex.deviations || '',
    setupId: ex.setupId || null,
    executedAt: ex.executedAt,
    durationMs: ex.durationMs || 0,
    swVersion: ex.swVersion || '',
    buildNumber: ex.buildNumber || '',
    steps,
  };
  return crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex');
}

/**
 * Create a signature record for an entity.
 *   meaning:    'EXECUTED' | 'REVIEWED' | 'APPROVED'
 *   entityType: 'EXECUTION' (per-verification run, the PDF "Verified By") |
 *               'VERSION'   (version-level sign-off, the PDF "Approved By")
 * `entityId` is the execution id or the version id accordingly. The execution-
 * scoped `executionId` column is still populated for EXECUTION signatures so the
 * many existing `findAll({ executionId })` lookups keep working unchanged.
 */
function sign(userId, entityId, meaning, req, entityType = 'EXECUTION') {
  const timestamp = new Date().toISOString();
  const contentDigest = entityType === 'EXECUTION' ? executionContentDigest(entityId) : null;
  const hash = computeHash(userId, entityId, timestamp, meaning, contentDigest);

  const sig = db.signatures.create({
    userId,
    entityType,
    entityId,
    executionId: entityType === 'EXECUTION' ? entityId : null,
    versionId:   entityType === 'VERSION'   ? entityId : null,
    meaning,
    timestamp,
    hash,
    scheme: contentDigest ? 2 : 1,
    contentDigest,
    ipAddress: req ? req.ip || req.socket?.remoteAddress : null,
  });

  audit(userId, 'SIGN', 'signatures', sig.id, null, sig, req);
  return sig;
}

/**
 * Verify a signature record hasn't been tampered with. For v2 EXECUTION
 * signatures this also recomputes the digest of the execution's *current*
 * content, so edits to the signed record itself are detected - not just edits
 * to the signature row. Falls back to the legacy `executionId` for rows written
 * before signatures carried `entityId`.
 */
function verify(sigId) {
  const sig = db.signatures.findById(sigId);
  if (!sig) return { valid: false, reason: 'Signature not found' };
  const entityId = sig.entityId || sig.executionId;

  const expected = computeHash(sig.userId, entityId, sig.timestamp, sig.meaning, sig.contentDigest || null);
  if (sig.hash !== expected) return { valid: false, reason: 'Hash mismatch - signature tampered' };

  if (sig.contentDigest) {
    const current = executionContentDigest(entityId);
    if (!current) return { valid: false, reason: 'Signed execution no longer exists' };
    if (current !== sig.contentDigest) {
      return { valid: false, reason: 'Content mismatch - record modified after signing' };
    }
  }
  return { valid: true };
}

module.exports = { sign, verify, usingDefaultSecret };

/**
 * lib/storage.js — storage-root path handling
 *
 * Evidence (and other stored-file) paths are persisted RELATIVE to storage/
 * (e.g. "evidence/<executionId>/<file>"), so the database stays valid when the
 * installation moves — restoring a backup elsewhere, or switching between a
 * native checkout and the Docker image (/app). Legacy rows hold absolute paths;
 * resolveStoredPath() still honours them and migrateEvidencePaths() rewrites
 * them once at boot.
 */

const fs = require('fs');
const path = require('path');

const STORAGE_DIR = path.join(__dirname, '..', 'storage');
const EVIDENCE_DIR = path.join(STORAGE_DIR, 'evidence');

// Absolute path under storage/ → portable stored form ("evidence/…", posix separators)
function toStoredPath(absPath) {
  return path.relative(STORAGE_DIR, absPath).split(path.sep).join('/');
}

// Stored form (relative, or a legacy absolute path) → absolute path on this machine
function resolveStoredPath(stored) {
  if (!stored) return null;
  if (path.isAbsolute(stored)) {
    if (fs.existsSync(stored)) return stored;          // legacy path, still valid here
    const tail = stored.split(/[\\/]storage[\\/]/)[1]; // remap onto the current root
    return tail ? path.join(STORAGE_DIR, ...tail.split(/[\\/]/)) : stored;
  }
  return path.join(STORAGE_DIR, ...stored.split('/'));
}

// One-time, idempotent: rewrite legacy absolute evidence paths to relative form.
function migrateEvidencePaths(db) {
  let migrated = 0;
  for (const ev of db.evidence.findAll()) {
    if (!ev.path || !path.isAbsolute(ev.path)) continue;
    const tail = ev.path.split(/[\\/]storage[\\/]/)[1];
    const rel = tail
      ? tail.split(/[\\/]/).join('/')
      : ['evidence', ev.executionId || 'misc', path.basename(ev.path)].join('/');
    db.evidence.update(ev.id, { path: rel });
    migrated++;
  }
  return migrated;
}

module.exports = { STORAGE_DIR, EVIDENCE_DIR, toStoredPath, resolveStoredPath, migrateEvidencePaths };

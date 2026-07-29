/**
 * lib/pdfArchive.js - Verifications Archive: a permanent, browsable history of every
 * generated/exported PDF verification report.
 *
 * storage/pdfs/ (see lib/pdf.js) holds exactly one file per version, overwritten
 * on every regeneration - it has no memory of past exports. archivePdf() copies
 * a freshly generated report into a uniquely-named home under storage/pdf-archive/
 * and records it as a `pdfArchives` row, so nothing generated or exported is ever
 * lost, and the set can be browsed/filtered by project, version and date.
 */

const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const db = require('./db');
const { STORAGE_DIR, toStoredPath } = require('./storage');

const ARCHIVE_DIR = path.join(STORAGE_DIR, 'pdf-archive');

function slug(s) {
  return String(s || '').trim().replace(/[\\/:*?"<>|\s-]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Copy `sourcePath` (a report already on disk, e.g. from generateVersionReport)
 * into the permanent archive and create its DB row. Returns the new row.
 *
 *   opts.versionId        required - which version this report is for
 *   opts.filename         required - display filename (e.g. from generateVersionReport)
 *   opts.source           'export' (auto-archived on a Drive export) | 'manual'
 *                          (created locally via the Verifications Archive page, no Drive call)
 *   opts.createdBy        user id of whoever triggered the generation
 *   opts.createdAt        override the archive date (ISO string) - only used for
 *                          backfilling pre-existing reports; normally omitted so the
 *                          row is stamped with the current time
 *   opts.driveFileId / opts.driveLink / opts.driveExportedAt
 *                          set when this same generation was also uploaded to Drive
 */
function archivePdf(sourcePath, opts) {
  const version = db.versions.findById(opts.versionId);
  if (!version) throw new Error('Version not found');
  const project = db.projects.findById(version.projectId);
  if (!project) throw new Error('Project not found');

  const dir = path.join(ARCHIVE_DIR, project.id, version.id);
  fs.mkdirSync(dir, { recursive: true });
  const destName = `${uuidv4()}-${slug(opts.filename) || 'report.pdf'}`;
  const destPath = path.join(dir, destName);
  fs.copyFileSync(sourcePath, destPath);
  const size = fs.statSync(destPath).size;

  return db.pdfArchives.create({
    projectId: project.id,
    projectName: project.name,
    versionId: version.id,
    versionName: version.name,
    filename: opts.filename,
    storedPath: toStoredPath(destPath),
    fileSize: size,
    source: opts.source,
    createdBy: opts.createdBy || null,
    driveFileId: opts.driveFileId || null,
    driveLink: opts.driveLink || null,
    driveExportedAt: opts.driveExportedAt || null,
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
}

module.exports = { archivePdf, ARCHIVE_DIR };

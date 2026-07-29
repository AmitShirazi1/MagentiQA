/**
 * routes/pdfArchive.js - Verifications Archive
 *
 * A permanent, browsable history of every PDF verification report ever
 * generated or exported to Google Drive - distinct from storage/pdfs/, which
 * only ever holds the single latest report per version.
 *
 * GET    /api/pdf-archive                     - list archived reports (project/version/date)
 * POST   /api/pdf-archive/generate            - generate a version's report and archive it
 *                                                locally, without exporting to Drive
 * POST   /api/pdf-archive/:id/export-to-drive - upload an archived report to Drive - any
 *                                                entry, at any time, not just brand-new ones.
 *                                                Reuses the same clear-then-upload semantics
 *                                                as routes/google.js's upload-report: the
 *                                                destination folder is emptied first.
 * GET    /api/pdf-archive/:id/download        - download the archived file
 * DELETE /api/pdf-archive/:id                 - remove an archived entry (ADMIN/APPROVER only -
 *                                                this is a compliance record, unlike a Drive
 *                                                export which anyone can trigger)
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');

const db = require('../lib/db');
const google = require('../lib/google');
const { generateVersionReport } = require('../lib/pdf');
const { archivePdf } = require('../lib/pdfArchive');
const { resolveStoredPath } = require('../lib/storage');
const { requireAuth, requireRole } = require('../lib/auth');
const { audit } = require('../lib/audit');

/** Name of the trashcan subfolder a clear moves the old content into (mirrors routes/google.js). */
function clearStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/** Empty an export destination before writing to it (see lib/google.clearFolder). */
async function clearDestination(folderId) {
  const info = await google.getFolderInfo(folderId).catch(() => null);
  return google.clearFolder(folderId, info?.name, clearStamp());
}

function withUploader(row) {
  const user = row.createdBy ? db.users.findById(row.createdBy) : null;
  return { ...row, createdByName: user?.name || user?.username || null };
}

// ── List ──────────────────────────────────────────────────────────────────

router.get('/', requireAuth, (req, res) => {
  const filter = {};
  if (req.query.projectId) filter.projectId = req.query.projectId;
  if (req.query.versionId) filter.versionId = req.query.versionId;

  const rows = db.pdfArchives.findAll(filter).sort((a, b) =>
    a.projectName.localeCompare(b.projectName) ||
    a.versionName.localeCompare(b.versionName, undefined, { numeric: true }) ||
    (b.createdAt || '').localeCompare(a.createdAt || ''));

  res.json(rows.map(withUploader));
});

// ── Create locally, without exporting to Drive ──────────────────────────────

router.post('/generate', requireAuth, async (req, res) => {
  try {
    const { versionId } = req.body;
    if (!versionId) return res.status(400).json({ error: 'versionId required' });
    if (!db.versions.findById(versionId)) return res.status(404).json({ error: 'Version not found' });

    const report = await generateVersionReport(versionId);
    if (report.type !== 'pdf') {
      return res.status(500).json({ error: `Could not generate the PDF - ${report.fallbackReason || 'unknown render error'}` });
    }

    const row = archivePdf(report.path, { versionId, filename: report.filename, source: 'manual', createdBy: req.user.id });
    audit(req.user.id, 'CREATE', 'pdfArchives', row.id, null,
      { source: 'manual', filename: row.filename, projectId: row.projectId, versionId: row.versionId }, req);
    res.status(201).json(withUploader(row));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Export an archived report to Drive (any entry, any time) ───────────────

router.post('/:id/export-to-drive', requireAuth, async (req, res) => {
  try {
    const row = db.pdfArchives.findById(req.params.id);
    if (!row) return res.status(404).json({ error: 'Archived report not found' });
    const absPath = resolveStoredPath(row.storedPath);
    if (!absPath || !fs.existsSync(absPath)) return res.status(404).json({ error: 'Archived file is missing from disk' });

    const store = google.loadStore();
    let folderId = google.extractFolderId(req.body.folder)
      || google.extractFolderId(process.env.GOOGLE_EXPORT_FOLDER) || store.folderId;
    if (!folderId) return res.status(400).json({ error: 'No Drive folder set - run a sync first or provide a folder' });
    folderId = await google.resolveFolderId(folderId);

    const cleared = await clearDestination(folderId);
    const uploaded = await google.uploadPdf(folderId, absPath, row.filename);

    const updated = db.pdfArchives.update(row.id, {
      driveFileId: uploaded.id, driveLink: uploaded.webViewLink, driveExportedAt: new Date().toISOString(),
    });
    audit(req.user.id, 'EXPORT', 'pdfArchives', row.id, null,
      { filename: row.filename, projectId: row.projectId, versionId: row.versionId,
        driveFileId: uploaded.id, driveLink: uploaded.webViewLink,
        cleared: cleared.moved, trashcanPath: cleared.trashcanPath }, req);

    res.json({ ok: true, archive: withUploader(updated), cleared: cleared.moved, trashcanPath: cleared.trashcanPath });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Download ─────────────────────────────────────────────────────────────

router.get('/:id/download', requireAuth, (req, res) => {
  const row = db.pdfArchives.findById(req.params.id);
  if (!row) return res.status(404).json({ error: 'Archived report not found' });
  const absPath = resolveStoredPath(row.storedPath);
  if (!absPath || !fs.existsSync(absPath)) return res.status(404).json({ error: 'Archived file is missing from disk' });
  res.download(absPath, row.filename);
});

// ── Delete ───────────────────────────────────────────────────────────────
// Destructive to what's meant to be a compliance record, so it's restricted
// beyond the (unrestricted) ability to create or export a report.

router.delete('/:id', requireAuth, requireRole('ADMIN', 'APPROVER'), (req, res) => {
  const row = db.pdfArchives.findById(req.params.id);
  if (!row) return res.status(404).json({ error: 'Archived report not found' });

  const absPath = resolveStoredPath(row.storedPath);
  if (absPath) { try { fs.unlinkSync(absPath); } catch { /* already gone */ } }
  db.pdfArchives.delete(row.id);

  // Both the ids and the names: the ids place the entry in the tree, the names
  // still read once the project or version itself is gone.
  audit(req.user.id, 'DELETE', 'pdfArchives', row.id,
    { filename: row.filename, projectId: row.projectId, projectName: row.projectName,
      versionId: row.versionId, versionName: row.versionName }, null, req);
  res.json({ ok: true });
});

module.exports = router;

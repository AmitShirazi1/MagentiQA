const express  = require('express');
const router   = express.Router();
const multer   = require('multer');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');
const db       = require('../lib/db');
const { audit }           = require('../lib/audit');
const { enrichAuditLog, enrichAuditLogs } = require('../lib/auditContext');
const { requireAuth, requireRole, setUserPassword, ROLES } = require('../lib/auth');
const { parseDocxTest }   = require('../lib/parsers/docx');
const { parseMarkdownTest } = require('../lib/parsers/markdown');
const { parseXlsxTracker } = require('../lib/parsers/xlsx');
const { isXlsxFile, trackerBaseName, docBaseName, dirOf } = require('../lib/parsers/tracker-link');
const { effectiveStatus, versionUnitStats } = require('../lib/rollup');
const { autoRequestIfComplete } = require('../lib/approvals');
const { isFrozenVersion, frozenVersionError } = require('../lib/versions');
const { sign } = require('../lib/signature');
const { saveSetups } = require('../lib/setups');
const { generateVersionReport } = require('../lib/pdf');
const { createBackup, listBackups, sanitizeLabel, BACKUP_DIR, BACKUP_NAME_RE } = require('../lib/backup');

const IMPORT_DIR = path.join(__dirname, '..', 'storage', 'imports');
if (!fs.existsSync(IMPORT_DIR)) fs.mkdirSync(IMPORT_DIR, { recursive: true });

// Accept both single files and folder uploads (webkitRelativePath uses field "files")
const upload = multer({
  dest: IMPORT_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
});

// ── Import ────────────────────────────────────────────────────────────────────

// Multer wrote an uploaded file into storage/imports/ - remove it once parsed
// (the parsed content is what we keep; the raw upload would otherwise pile up).
function discardUpload(file) {
  if (!file) return;
  try { fs.unlinkSync(file.path); } catch { /* already gone */ }
}

// POST /api/import/preview - parse one file and return structured preview (no save)
router.post('/import/preview', requireAuth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  const filePath = req.file.path;
  const ext      = path.extname(req.file.originalname).toLowerCase();

  try {
    if (ext === '.xlsx') {
      // A setup tracker on its own. Build a setup-tracked verification preview;
      // on save it attaches to the same-named verification in the target version
      // (see findImportTarget), or becomes a verification of its own.
      const tracker = await parseXlsxTracker(filePath);
      const title = trackerBaseName(req.file.originalname) || tracker.name || 'Setup Tracker';
      const parsed = trackerToParsed(title, tracker);
      parsed.sourceFile = req.file.originalname;
      return res.json({ ok: true, parsed, kind: 'tracker', filename: req.file.originalname });
    }

    let parsed;
    if (ext === '.docx') {
      parsed = await parseDocxTest(filePath);
    } else if (ext === '.md') {
      const content = fs.readFileSync(filePath, 'utf-8');
      parsed = parseMarkdownTest(content, req.file.originalname);
    } else {
      return res.status(400).json({ error: 'Unsupported format. Use .docx, .md or .xlsx' });
    }
    parsed.sourceFile = req.file.originalname;
    res.json({ ok: true, parsed, filename: req.file.originalname });
  } catch (err) {
    res.status(500).json({ error: err.message });
  } finally {
    discardUpload(req.file);
  }
});

// Turn a parsed xlsx tracker into a setup-tracked "parsed test" shape (title is
// derived from the tracker's base name so it can find the matching docx-derived
// verification in the target version).
function trackerToParsed(title, tracker) {
  return {
    title: titleCase(title),
    path: '',
    tags: [],
    description: '',
    preconditions: '',
    configuration: '',
    files: '',
    notes: '',
    steps: [],
    type: 'SETUP_TRACKED',
    tracker,
  };
}

function titleCase(s) {
  return (s || '').replace(/\b\w/g, c => c.toUpperCase());
}

// POST /api/import/folder - parse multiple files (folder upload), return array of results
// Client sends each file with its webkitRelativePath as the field name (or as multipart array).
router.post('/import/folder', requireAuth, upload.array('files', 500), async (req, res) => {
  if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No files uploaded' });

  // relativePaths sent as JSON array in body field "relativePaths"
  let relativePaths = [];
  try { relativePaths = JSON.parse(req.body.relativePaths || '[]'); } catch {}

  const results = [];
  const trackers = []; // parsed .xlsx trackers, paired with verifications afterward

  for (let i = 0; i < req.files.length; i++) {
    const file = req.files[i];
    const relativePath = relativePaths[i] || file.originalname;
    const ext = path.extname(file.originalname).toLowerCase();

    // Tags from folder path segments (skip root folder + filename)
    const segments = relativePath.replace(/\\/g, '/').split('/');
    const tagSegments = segments.slice(1, -1).map(s => s.trim()).filter(Boolean);

    if (isXlsxFile(file.originalname)) {
      try {
        const tracker = await parseXlsxTracker(file.path);
        trackers.push({
          tracker, filename: file.originalname, relativePath, tagSegments,
          dir: dirOf(relativePath), base: trackerBaseName(file.originalname),
        });
      } catch (err) {
        results.push({ filename: file.originalname, relativePath, error: err.message });
      }
      continue;
    }

    if (ext !== '.docx' && ext !== '.md') {
      results.push({ filename: file.originalname, skipped: true, reason: 'not .docx, .md or .xlsx' });
      continue;
    }

    try {
      let parsed;
      if (ext === '.docx') {
        parsed = await parseDocxTest(file.path);
      } else {
        const content = fs.readFileSync(file.path, 'utf-8');
        parsed = parseMarkdownTest(content, file.originalname);
      }
      parsed.tags = [...new Set([...(parsed.tags || []), ...tagSegments])];
      parsed.sourceFile = file.originalname;

      results.push({
        filename: file.originalname, relativePath, parsed, ok: true,
        dir: dirOf(relativePath), base: docBaseName(file.originalname),
      });
    } catch (err) {
      results.push({ filename: file.originalname, relativePath, error: err.message });
    }
  }

  // ── Pair each tracker with its verification (same folder + same base name) ──
  for (const tr of trackers) {
    const partner = results.find(r => r.ok && r.parsed && r.dir === tr.dir && r.base === tr.base
      && r.parsed.type !== 'SETUP_TRACKED');
    if (partner) {
      partner.parsed.type = 'SETUP_TRACKED';
      partner.parsed.tracker = tr.tracker;
      partner.trackerFile = tr.filename;
    } else {
      // No matching docx/md - import the tracker as its own setup-tracked test
      const parsed = trackerToParsed(trackerBaseName(tr.filename) || tr.tracker.name, tr.tracker);
      parsed.tags = [...new Set(tr.tagSegments)];
      parsed.sourceFile = tr.filename;
      results.push({ filename: tr.filename, relativePath: tr.relativePath, parsed, ok: true, kind: 'tracker' });
    }
  }

  for (const file of req.files) discardUpload(file);
  res.json({ ok: true, results });
});

/** Order- and case-insensitive key for a tag set, so ["A","b"] == ["b "," a"]. */
function tagKey(tags) {
  return JSON.stringify([...new Set((tags || []).map(t => String(t).trim().toLowerCase()).filter(Boolean))].sort());
}

/**
 * The verification an import should write onto, or null to create a new one.
 *
 * A verification belongs to one project and is identified by its Test ID, so an
 * import may only ever land on a verification **already linked to the version
 * being imported into** - matched by title, and by tag set when the incoming item
 * carries tags. That scoping is what keeps the one-project rule intact: importing
 * "All Resolutions" into EU/1.20.0 can no longer latch onto the US verification of
 * the same name, it gets its own definition with a fresh Test ID.
 *
 * Consequences worth knowing:
 *   - Re-importing a file into the same version still updates in place (steps and
 *     text refresh, Test ID and history preserved).
 *   - With no target version there is nothing to match against, so every import
 *     creates a new verification - including a standalone .xlsx tracker, which
 *     needs a target version to find the verification it belongs to.
 *   - Two same-titled candidates that tags can't separate are left alone: the
 *     import creates a new verification rather than guess which to overwrite.
 */
function findImportTarget(parsed, versionId) {
  if (!versionId) return null;
  const wanted = (parsed.title || '').trim().toLowerCase();
  if (!wanted) return null;

  const candidates = db.versionTests.findAll({ versionId })
    .map(vt => db.tests.findById(vt.testDefId))
    .filter(t => t && (t.title || '').trim().toLowerCase() === wanted);
  if (candidates.length <= 1) return candidates[0] || null;

  const key = (parsed.tags || []).length ? tagKey(parsed.tags) : null;
  if (key === null) return null;                       // ambiguous, and no tags to decide
  const matches = candidates.filter(t => tagKey(safeParseJson(t.tags)) === key);
  return matches.length === 1 ? matches[0] : null;
}

function safeParseJson(json) {
  try { return JSON.parse(json || '[]'); } catch { return []; }
}

/**
 * Persist one parsed item (docx/md verification, optionally carrying a `tracker`,
 * or an xlsx-only setup tracker) to the DB. Writes onto the verification returned
 * by findImportTarget (preserving its testId) or creates a new one; a
 * paired/standalone tracker promotes the test to SETUP_TRACKED and writes its
 * setups (replace-on-save). Returns { test, wasUpdated }.
 */
function persistParsedTest(parsed, versionId, req) {
  const tracker = parsed.tracker || null;       // { columns, idColumn, statusColumn, testerColumn, setups }
  const isTracked = !!tracker || parsed.type === 'SETUP_TRACKED';
  const existing = findImportTarget(parsed, versionId);

  // Never let a tracker that parsed to nothing (unrecognised header row, wrong
  // sheet) silently destroy a verification's existing setups on re-import.
  if (tracker && existing && !(tracker.setups || []).length) {
    const existingSetups = db.setups.count({ testId: existing.id });
    if (existingSetups > 0) {
      throw new Error(`Tracker for "${parsed.title}" parsed to 0 setups - refusing to replace the ` +
        `${existingSetups} existing setup(s). Check the tracker's header row (a "Test ID" column is expected).`);
    }
  }

  // Tracker schema fields are written only when a tracker is present, so
  // re-importing a docx without its xlsx never downgrades a tracked test.
  const trackerFields = tracker ? {
    type: 'SETUP_TRACKED',
    setupColumns: JSON.stringify(tracker.columns || []),
    setupMeta: JSON.stringify({
      idColumn: tracker.idColumn, statusColumn: tracker.statusColumn, testerColumn: tracker.testerColumn,
    }),
    setupSource: parsed.trackerSource || '',
  } : (isTracked ? { type: 'SETUP_TRACKED' } : {});

  let test;
  if (existing) {
    test = db.tests.update(existing.id, {
      path:           parsed.path          || existing.path,
      // Like every other field: only replace tags when the import actually
      // carries some - a docx re-import (docx has no tags) must not erase them.
      tags:           (parsed.tags || []).length ? JSON.stringify(parsed.tags) : (existing.tags || '[]'),
      description:    parsed.description   || existing.description,
      preconditions:  parsed.preconditions || existing.preconditions,
      configuration:  parsed.configuration || existing.configuration,
      files:          parsed.files         || existing.files,
      notes:          parsed.notes         || existing.notes || '',
      sourceFile:     parsed.sourceFile    || existing.sourceFile || '',
      ...trackerFields,
    });
  } else {
    test = db.tests.create({
      testId:        db.nextTestId(),
      title:          parsed.title,
      path:           parsed.path          || '',
      tags:           JSON.stringify(parsed.tags || []),
      description:    parsed.description   || '',
      preconditions:  parsed.preconditions || '',
      configuration:  parsed.configuration || '',
      files:          parsed.files         || '',
      notes:          parsed.notes         || '',
      sourceFile:     parsed.sourceFile    || '',
      type:           isTracked ? 'SETUP_TRACKED' : 'STANDARD',
      setupColumns:   JSON.stringify(tracker ? (tracker.columns || []) : []),
      setupMeta:      JSON.stringify(tracker ? {
        idColumn: tracker.idColumn, statusColumn: tracker.statusColumn, testerColumn: tracker.testerColumn,
      } : {}),
    });
  }

  // Replace steps only when the parsed item actually has steps - a tracker-only
  // re-import (no steps) must not wipe the verification's existing steps.
  if (Array.isArray(parsed.steps) && parsed.steps.length > 0) {
    for (const s of db.steps.findAll({ testId: test.id })) db.steps.delete(s.id);
    parsed.steps.forEach((s, i) => {
      db.steps.create({ testId: test.id, order: s.order || i + 1, action: s.action, expectedResult: s.expectedResult || '' });
    });
  }

  // Write setups when a tracker is attached (replace-on-save).
  if (tracker) saveSetups(test.id, tracker.setups || []);

  if (versionId) {
    const alreadyLinked = db.versionTests.findOne({ versionId, testDefId: test.id });
    if (!alreadyLinked) {
      db.versionTests.create({ versionId, testDefId: test.id, status: 'NOT_STARTED', workflowState: 'DRAFT' });
    }
  }

  // Record the version the import targeted (so the entry names where the
  // verification landed - it is event metadata, not a field of the definition,
  // hence the distinct key) and, when the import wrote onto an existing
  // definition, the record it replaced: an import is a create *or* an edit, and
  // the trail has to say which.
  audit(req.user.id, 'IMPORT', 'tests', test.id, existing || null,
    versionId ? { ...test, importedIntoVersionId: versionId } : test, req);
  return { test, wasUpdated: !!existing };
}

// The version an import may target: it must exist, and it must still be open -
// importing into a Verified / Released / Obsolete version would grow the scope of
// an already-signed record. Returns null when the target is fine, or the response
// the caller must return instead.
function importTargetProblem(versionId, res) {
  if (!versionId) return null;
  const version = db.versions.findById(versionId);
  if (!version) return res.status(400).json({ error: 'Target version not found' });
  if (isFrozenVersion(version)) return res.status(409).json({ error: frozenVersionError(version) });
  return null;
}

// POST /api/import/save - save one parsed test to DB
router.post('/import/save', requireAuth, async (req, res) => {
  const { parsed, versionId } = req.body;
  if (!parsed) return res.status(400).json({ error: 'parsed data required' });
  if (importTargetProblem(versionId, res)) return;

  try {
    const { test, wasUpdated } = persistParsedTest(parsed, versionId, req);
    const steps = db.steps.query({ filter: { testId: test.id }, sortBy: 'order', sortDir: 'asc' });
    // An import that added a verification to the version changed its coverage.
    if (versionId) autoRequestIfComplete(versionId, req.user.id, req);
    res.status(201).json({ test: { ...test, steps }, wasUpdated });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/import/save-batch - save multiple parsed tests
router.post('/import/save-batch', requireAuth, async (req, res) => {
  const { items, versionId } = req.body; // items = array of parsed objects
  if (!Array.isArray(items)) return res.status(400).json({ error: 'items array required' });
  if (importTargetProblem(versionId, res)) return;

  const saved = [];
  for (const parsed of items) {
    try {
      const { test, wasUpdated } = persistParsedTest(parsed, versionId, req);
      saved.push({ title: parsed.title, id: test.id, wasUpdated, type: test.type });
    } catch (err) {
      saved.push({ title: parsed?.title, error: err.message });
    }
  }
  // Re-evaluate once for the whole batch, not per item.
  if (versionId) autoRequestIfComplete(versionId, req.user.id, req);

  res.json({ ok: true, saved });
});

// ── Export ────────────────────────────────────────────────────────────────────
// Version export (A): download the PDF report - every verification with its
// pass/fail results plus the version approval. The two Drive exports live in
// routes/google.js: (B) the same PDF report → Drive (POST /google/upload-report)
// and (C) blank verification templates → Drive (POST /google/export-version).

router.get('/export/report/:versionId', requireAuth, async (req, res) => {
  try {
    const result = await generateVersionReport(req.params.versionId);
    // Audited only after generation succeeded - the trail must not claim
    // exports that returned a 500.
    audit(req.user.id, 'EXPORT', 'versions', req.params.versionId, null, { versionId: req.params.versionId }, req);
    if (result.type === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.sendFile(result.path);
    } else {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.sendFile(result.path);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/export/tests', requireAuth, (req, res) => {
  const tests = db.tests.findAll().map(t => ({
    ...t,
    tags: JSON.parse(t.tags || '[]'),
    steps: db.steps.query({ filter: { testId: t.id }, sortBy: 'order', sortDir: 'asc' }),
  }));
  res.setHeader('Content-Disposition', 'attachment; filename="magentiqa-tests-export.json"');
  res.json(tests);
});

// ── Backup ──────────────────────────────────────────────────────────────────
// Full application "image": consistent DB snapshot + storage + all code, zipped
// into backups/magentiqa-backup_<timestamp>.zip. Admin-only.

// POST /api/backup - create a new backup archive. Optional body { label }
// appends a validated string to the filename (magentiqa-backup-<label>_<ts>.zip).
router.post('/backup', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const label = req.body?.label;
  // Validate the label up front so bad input is a clean 400, not a 500.
  try {
    sanitizeLabel(label);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
  try {
    const result = await createBackup(req.user?.username || req.user?.id, label);
    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    console.error('[backup] failed:', err);
    res.status(500).json({ error: `Backup failed: ${err.message}` });
  }
});

// GET /api/backups - list existing backup archives (newest first)
router.get('/backups', requireAuth, requireRole('ADMIN'), (req, res) => {
  res.json(listBackups());
});

// GET /api/backups/:name/download - download one archive
router.get('/backups/:name/download', requireAuth, requireRole('ADMIN'), (req, res) => {
  const name = path.basename(req.params.name); // strip any path traversal
  if (!BACKUP_NAME_RE.test(name)) {
    return res.status(400).json({ error: 'Invalid backup name' });
  }
  const file = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: 'Backup not found' });
  }
  res.download(file, name);
});

// ── Audit Trail ───────────────────────────────────────────────────────────────

router.get('/audit', requireAuth, (req, res) => {
  const { entity, entityId, userId, action, limit = 200, offset = 0 } = req.query;
  const filter = {};
  if (entity)   filter.entity   = entity;
  if (entityId) filter.entityId = entityId;
  if (userId)   filter.userId   = userId;
  if (action)   filter.action   = action;

  const logs = db.auditLogs.query({
    filter,
    sortBy: 'createdAt',
    sortDir: 'desc',
    limit: parseInt(limit),
    offset: parseInt(offset),
  });

  // Each entry carries `context`: the actor, the record it is about and the
  // project / version / verification around it, resolved to names (lib/auditContext).
  res.json(enrichAuditLogs(logs));
});

// GET /api/audit/:id - full detail for one audit entry
router.get('/audit/:id', requireAuth, (req, res) => {
  const log = db.auditLogs.findById(req.params.id);
  if (!log) return res.status(404).json({ error: 'Not found' });
  res.json(enrichAuditLog(log));
});

// ── Users ─────────────────────────────────────────────────────────────────────

// A user is treated as active unless explicitly deactivated (legacy rows have no flag).
const isActive = (u) => u.active !== false;

// True if `userId` is the only active ADMIN - used to guard against locking everyone out.
function isLastActiveAdmin(userId) {
  const admins = db.users.findAll({ role: 'ADMIN' }).filter(isActive);
  return admins.length === 1 && admins[0].id === userId;
}

router.get('/users', requireAuth, (req, res) => {
  const users = db.users.findAll().map(u => {
    const { passwordHash, ...s } = u;
    return { ...s, active: isActive(u) };
  });
  res.json(users);
});

// Build the invite link for a token. When PUBLIC_URL is set (e.g. the host's LAN
// address, so invitees on other machines can reach this server) the link is
// absolute; otherwise it's a site-relative path the browser resolves against its
// own origin - which is only correct when the admin browses the same address the
// invitee will use.
function inviteUrl(token) {
  const base = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return `${base}/?invite=${token}`;
}

// Create an invite link for a new account. The invitee sets their own password.
router.post('/users/invite', requireAuth, requireRole('ADMIN'), (req, res) => {
  const name = (req.body.name || '').trim();
  const username = (req.body.username || '').trim();
  const { role } = req.body;
  if (!username) return res.status(400).json({ error: 'Username is required' });
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (db.users.findOne({ username })) return res.status(409).json({ error: 'A user with that username already exists' });
  // Only a *live* invite blocks a re-invite. Used ones are history, and expired
  // ones are already filtered out of the Pending invites list - treating either
  // as pending would deadlock the username with nothing in the UI to revoke.
  const now = new Date().toISOString();
  const pending = db.invites.findAll({ username })
    .find(i => !i.usedAt && (!i.expiresAt || i.expiresAt >= now));
  if (pending) return res.status(409).json({ error: 'An invite for that username is already pending' });

  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const invite = db.invites.create({ name, username, role, token, expiresAt, usedAt: null });
  audit(req.user.id, 'CREATE', 'users', invite.id, null,
    { event: 'invite', username, role }, req);
  res.status(201).json({ invite, url: inviteUrl(token) });
});

// List still-pending invites (unused + not expired).
router.get('/users/invites', requireAuth, requireRole('ADMIN'), (req, res) => {
  const now = new Date().toISOString();
  const invites = db.invites.findAll()
    .filter(i => !i.usedAt && (!i.expiresAt || i.expiresAt >= now))
    .map(i => ({ id: i.id, name: i.name, username: i.username, role: i.role,
                 expiresAt: i.expiresAt, createdAt: i.createdAt,
                 url: inviteUrl(i.token) }));
  res.json(invites);
});

// Revoke a pending invite.
router.delete('/users/invites/:id', requireAuth, requireRole('ADMIN'), (req, res) => {
  const invite = db.invites.findById(req.params.id);
  if (!invite) return res.status(404).json({ error: 'Not found' });
  db.invites.delete(req.params.id);
  audit(req.user.id, 'DELETE', 'users', invite.id, { event: 'invite', username: invite.username }, null, req);
  res.json({ ok: true });
});

router.put('/users/:id', requireAuth, requireRole('ADMIN'), (req, res) => {
  const { name, role } = req.body;
  const user = db.users.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  if (role !== undefined && !ROLES.includes(role)) return res.status(400).json({ error: 'Invalid role' });
  if (role && role !== 'ADMIN' && user.role === 'ADMIN' && isLastActiveAdmin(user.id)) {
    return res.status(409).json({ error: 'Cannot change the role of the only active administrator' });
  }
  const before = { name: user.name, role: user.role };
  const updated = db.users.update(req.params.id, { name, role });
  audit(req.user.id, 'UPDATE', 'users', updated.id, before, { name: updated.name, role: updated.role }, req);
  const { passwordHash, ...safe } = updated;
  res.json({ ...safe, active: isActive(updated) });
});

// Deactivate an account (soft - blocks login but preserves signatures & audit history).
router.post('/users/:id/deactivate', requireAuth, requireRole('ADMIN'), (req, res) => {
  const user = db.users.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  if (isLastActiveAdmin(user.id)) return res.status(409).json({ error: 'Cannot deactivate the only active administrator' });
  const updated = db.users.update(req.params.id, { active: false });
  audit(req.user.id, 'UPDATE', 'users', updated.id, { active: true }, { active: false }, req);
  const { passwordHash, ...safe } = updated;
  res.json({ ...safe, active: false });
});

router.post('/users/:id/reactivate', requireAuth, requireRole('ADMIN'), (req, res) => {
  const user = db.users.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  const updated = db.users.update(req.params.id, { active: true });
  audit(req.user.id, 'UPDATE', 'users', updated.id, { active: false }, { active: true }, req);
  const { passwordHash, ...safe } = updated;
  res.json({ ...safe, active: true });
});

// Admin-forced password reset.
router.post('/users/:id/reset-password', requireAuth, requireRole('ADMIN'), async (req, res) => {
  const user = db.users.findById(req.params.id);
  if (!user) return res.status(404).json({ error: 'Not found' });
  const { newPassword } = req.body;
  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  await setUserPassword(user.id, newPassword);
  audit(req.user.id, 'UPDATE', 'users', user.id, null, { event: 'password-reset', username: user.username }, req);
  res.json({ ok: true });
});

// ── Approvals ─────────────────────────────────────────────────────────────────

router.get('/approvals', requireAuth, (req, res) => {
  const { versionTestId, versionId, scope, status } = req.query;
  const filter = {};
  if (versionTestId) filter.versionTestId = versionTestId;
  if (versionId)     filter.versionId     = versionId;
  if (scope)         filter.scope         = scope;
  if (status)        filter.status        = status;

  const approvals = db.approvals.query({ filter, sortBy: 'createdAt', sortDir: 'desc' });
  const result = approvals.map(a => {
    const requester = db.users.findById(a.requestedBy || a.approverId);
    const resolver  = a.resolvedBy ? db.users.findById(a.resolvedBy) : null;
    if (a.scope === 'VERSION') {
      const version = db.versions.findById(a.versionId);
      const project = version ? db.projects.findById(version.projectId) : null;
      const label   = version ? `${project?.name ? project.name + ' - ' : ''}${version.name}` : 'Version';
      return {
        ...a, label, versionName: version?.name, projectName: project?.name,
        requesterName: requester?.name, resolverName: resolver?.name,
        // Only a real resolver counts as the approver - a pending request has
        // none (the requester must never be displayed as the approver).
        approverName: resolver?.name || null,
      };
    }
    const approver = db.users.findById(a.approverId);
    const vt       = db.versionTests.findById(a.versionTestId);
    const test     = vt ? db.tests.findById(vt.testDefId) : null;
    return { ...a, approverName: approver?.name, testTitle: test?.title };
  });
  res.json(result);
});

router.post('/approvals', requireAuth, (req, res) => {
  const { scope, versionId, versionTestId, comment } = req.body;

  // Version-level sign-off request (the report approval).
  if (scope === 'VERSION') {
    if (!versionId) return res.status(400).json({ error: 'versionId required' });
    if (!db.versions.findById(versionId)) return res.status(404).json({ error: 'Version not found' });
    if (db.versionTests.findAll({ versionId }).length === 0) {
      return res.status(400).json({ error: 'This version has no verifications to approve' });
    }
    if (db.approvals.findOne({ versionId, scope: 'VERSION', status: 'PENDING' })) {
      return res.status(409).json({ error: 'An approval is already pending for this version' });
    }
    const ap = db.approvals.create({
      scope: 'VERSION', versionId, versionTestId: null,
      requestedBy: req.user.id, status: 'PENDING', comment: comment || '',
    });
    audit(req.user.id, 'CREATE', 'approvals', ap.id, null, ap, req);
    return res.status(201).json(ap);
  }

  // Legacy per-verification approval request.
  if (!versionTestId) return res.status(400).json({ error: 'versionTestId required' });
  if (!db.versionTests.findById(versionTestId)) return res.status(404).json({ error: 'VersionTest not found' });
  const ap = db.approvals.create({ scope: 'TEST', versionTestId, approverId: req.user.id, status: 'PENDING', comment: comment || '' });
  audit(req.user.id, 'CREATE', 'approvals', ap.id, null, ap, req);
  res.status(201).json(ap);
});

router.put('/approvals/:id', requireAuth, requireRole('ADMIN', 'APPROVER'), (req, res) => {
  const { status, comment } = req.body;
  const before = db.approvals.findById(req.params.id);
  if (!before) return res.status(404).json({ error: 'Not found' });
  if (!['APPROVED', 'REJECTED'].includes(status)) return res.status(400).json({ error: 'status must be APPROVED or REJECTED' });
  if (before.status !== 'PENDING') return res.status(409).json({ error: 'Approval already resolved' });

  const now = new Date().toISOString();

  // Version-level sign-off: approving creates the APPROVED signature that the
  // exported PDF renders in its "Approved By" box.
  if (before.scope === 'VERSION') {
    let signatureId = before.signatureId || null;
    if (status === 'APPROVED') {
      const sig = sign(req.user.id, before.versionId, 'APPROVED', req, 'VERSION');
      signatureId = sig.id;
    }
    const updated = db.approvals.update(req.params.id, {
      status, comment: comment || before.comment,
      resolvedAt: now, resolvedBy: req.user.id, approverId: req.user.id, signatureId,
    });
    audit(req.user.id, 'APPROVE', 'approvals', req.params.id, before, updated, req);
    return res.json(updated);
  }

  // Legacy per-verification approval.
  const updated = db.approvals.update(req.params.id, {
    status, comment: comment || before.comment, resolvedAt: now,
  });
  if (status === 'APPROVED') db.versionTests.update(before.versionTestId, { workflowState: 'APPROVED' });
  else if (status === 'REJECTED') db.versionTests.update(before.versionTestId, { workflowState: 'IN_REVIEW' });
  audit(req.user.id, 'APPROVE', 'approvals', req.params.id, before, updated, req);
  res.json(updated);
});

// ── Dashboard stats ───────────────────────────────────────────────────────────

router.get('/dashboard/:versionId', requireAuth, (req, res) => {
  const version = db.versions.findById(req.params.versionId);
  if (!version) return res.status(404).json({ error: 'Not found' });

  const vTests = db.versionTests.findAll({ versionId: version.id })
    .filter(vt => db.tests.findById(vt.testDefId));   // ignore links to deleted definitions
  // Approval is version-level: a version has at most one pending sign-off.
  const pendingApprovals = db.approvals.findAll({ versionId: version.id, scope: 'VERSION', status: 'PENDING' });

  // Effective status rolls up setup-tracked verifications across their setups.
  const statuses = new Map(vTests.map(t => [t.id, effectiveStatus(t)]));
  const count = s => vTests.filter(t => statuses.get(t.id) === s).length;
  const stats = {
    total:            vTests.length,
    passed:           count('PASSED'),
    partial:          count('PARTIAL'),
    failed:           count('FAILED'),
    inProgress:       count('IN_PROGRESS'),
    notStarted:       count('NOT_STARTED'),
    blocked:          count('BLOCKED'),
    na:               count('NOT_APPLICABLE'),
    pendingApprovals: pendingApprovals.length,
  };

  const failedTests = vTests
    .filter(t => statuses.get(t.id) === 'FAILED')
    .map(t => ({ ...t, test: db.tests.findById(t.testDefId) }));

  res.json({ version, stats, unitStats: versionUnitStats(version.id), failedTests });
});

module.exports = router;

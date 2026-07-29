/**
 * routes/google.js - Google Drive / Docs integration
 *
 * GET  /api/google/status         - { configured, connected, email, folderId }
 * GET  /api/google/connect        - start OAuth (browser navigation)
 * GET  /api/google/callback       - OAuth redirect target
 * POST /api/google/disconnect     - forget stored tokens
 * GET  /api/google/folders        - list subfolders of a folder ('root' = My Drive)
 * POST /api/google/folders        - create a subfolder → { id, name }
 * GET  /api/google/folder-info    - resolve folder URL/ID → { id, name }
 * POST /api/google/sync           - list Docs in a folder, parse each via Docs API
 * POST /api/google/upload-report  - generate version PDF and upload it to Drive
 * POST /api/google/export-version - write the version's blank templates to Drive
 *
 * The two exports REPLACE their destination folder: whatever is in it is moved to
 * "MagentiQA trashcan" in the Drive root before the new content is written.
 */

const express = require('express');
const router  = express.Router();
const crypto  = require('crypto');
const path    = require('path');
const fs      = require('fs');

const google = require('../lib/google');
const db = require('../lib/db');
const { parseGoogleDoc } = require('../lib/parsers/gdoc');
const { parseDocxTest }  = require('../lib/parsers/docx');
const { parseMarkdownTest } = require('../lib/parsers/markdown');
const { parseXlsxTracker } = require('../lib/parsers/xlsx');
const { trackerBaseName, docBaseName } = require('../lib/parsers/tracker-link');
const { buildVerificationDocx } = require('../lib/verification-doc');
const { buildTrackerXlsx } = require('../lib/verification-tracker-xlsx');

function safeParse(json, fallback) { try { return JSON.parse(json); } catch { return fallback; } }
function loadSetupsLite(testId) {
  return db.setups.query({ filter: { testId }, sortBy: 'order', sortDir: 'asc' })
    .map(s => ({ ...s, data: safeParse(s.data, {}) }));
}
/** Drive filenames can't contain slashes; collapse them so titles stay intact. */
function safeFileName(name) { return String(name || 'verification').replace(/[\\/]+/g, '-').trim(); }

/**
 * Does this verification have anything the .docx template would actually render?
 * Exactly the fields buildVerificationDocx() writes (steps + the four text
 * fields) - if all are empty the document would carry nothing but the title, so a
 * setup-tracked verification in that state exports as its tracker alone.
 */
function hasDocContent(t, steps) {
  return steps.length > 0 ||
    [t.configuration, t.files, t.description, t.preconditions].some(v => String(v || '').trim());
}

/** Name of the trashcan subfolder a clear moves the old content into. */
function clearStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * Empty an export destination before writing to it (see lib/google.clearFolder).
 * Both Drive exports REPLACE their destination: whatever is in the folder is
 * moved to "MagentiQA trashcan" in the Drive root first.
 */
async function clearDestination(folderId) {
  const info = await google.getFolderInfo(folderId).catch(() => null);
  return google.clearFolder(folderId, info?.name, clearStamp());
}

const IMPORT_DIR = path.join(__dirname, '..', 'storage', 'imports');
const { generateVersionReport } = require('../lib/pdf');
const { archivePdf } = require('../lib/pdfArchive');
const { audit } = require('../lib/audit');
const { requireAuth } = require('../lib/auth');

function redirectUri(req) {
  return `${req.protocol}://${req.get('host')}/api/google/callback`;
}

// ── Status ──────────────────────────────────────────────────────────────────

router.get('/status', requireAuth, (req, res) => {
  const store = google.loadStore();
  res.json({
    configured:   google.isConfigured(),
    connected:    google.isConnected(),
    email:        store.email || null,
    folderId:     store.folderId || null,
    // Default folders (URL or ID) for the picker, from .env
    importFolder: process.env.GOOGLE_IMPORT_FOLDER || null,
    exportFolder: process.env.GOOGLE_EXPORT_FOLDER || null,
  });
});

// ── OAuth flow ──────────────────────────────────────────────────────────────

router.get('/connect', requireAuth, (req, res) => {
  if (!google.isConfigured()) {
    return res.status(400).json({ error: 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first' });
  }
  const state = crypto.randomBytes(16).toString('hex');
  req.session.googleOAuthState = state;
  res.redirect(google.getAuthUrl(redirectUri(req), state));
});

router.get('/callback', requireAuth, async (req, res) => {
  const { code, state, error } = req.query;
  try {
    if (error) throw new Error(`Google returned: ${error}`);
    if (!state || state !== req.session.googleOAuthState) throw new Error('OAuth state mismatch');
    delete req.session.googleOAuthState;

    await google.exchangeCode(code, redirectUri(req));
    audit(req.user.id, 'UPDATE', 'settings', 'google-drive', null, { connected: true }, req);
    res.redirect('/#/import?google=connected');
  } catch (err) {
    res.redirect('/#/import?google=' + encodeURIComponent('error:' + err.message));
  }
});

router.post('/disconnect', requireAuth, (req, res) => {
  google.disconnect();
  audit(req.user.id, 'UPDATE', 'settings', 'google-drive', { connected: true }, { connected: false }, req);
  res.json({ ok: true });
});

// ── Folder browser: list subfolders of a folder ('root' = My Drive) ─────────

router.get('/folders', requireAuth, async (req, res) => {
  try {
    // 'sharedWithMe' is a virtual parent - folders shared with the user
    if (req.query.parent === 'sharedWithMe') {
      return res.json({ ok: true, parent: 'sharedWithMe', folders: await google.listSharedFolders() });
    }
    const parent = google.extractFolderId(req.query.parent) || 'root';
    const folders = await google.listSubfolders(parent);
    res.json({ ok: true, parent, folders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Create a subfolder in the picker ('root' = My Drive) ────────────────────

router.post('/folders', requireAuth, async (req, res) => {
  try {
    const name = String(req.body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Folder name required' });
    const rawParent = req.body.parent;
    if (rawParent === 'sharedWithMe') {
      return res.status(400).json({ error: "Can't create a folder in “Shared with me” - open a folder first" });
    }
    const parent = google.extractFolderId(rawParent) || 'root';
    const id = await google.findOrCreateFolder(parent, name);
    res.json({ ok: true, id, name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Folder info: resolve a folder URL/ID to { id, name } for the picker ─────

router.get('/folder-info', requireAuth, async (req, res) => {
  try {
    const id = google.extractFolderId(req.query.id);
    if (!id) return res.status(400).json({ error: 'Provide a Drive folder URL or ID' });
    res.json({ ok: true, ...await google.getFolderInfo(id) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Sync: folder of Google Docs → parsed verifications ─────────────────────

router.post('/sync', requireAuth, async (req, res) => {
  try {
    const store  = google.loadStore();
    let folderId = google.extractFolderId(req.body.folder) || store.folderId
      || google.extractFolderId(process.env.GOOGLE_IMPORT_FOLDER);
    if (!folderId) return res.status(400).json({ error: 'Provide a Drive folder URL or ID' });
    folderId = await google.resolveFolderId(folderId); // pasted shortcut URL → target folder

    const docs = await google.listDocsInFolder(folderId);

    const results = [];
    const trackers = []; // .xlsx trackers, paired with verifications afterward
    for (const f of docs) {
      const relativePath = [...f.pathSegments, f.name].join('/');
      const dir = f.pathSegments.join('/');
      try {
        if (f.mimeType === google.XLSX_MIME) {
          // .xlsx setup tracker - download and parse, pair with its doc below
          const tmpPath = path.join(IMPORT_DIR, `gdrive-${f.id}.xlsx`);
          await google.downloadFile(f.id, tmpPath);
          let tracker;
          try { tracker = await parseXlsxTracker(tmpPath); }
          finally { try { fs.unlinkSync(tmpPath); } catch { /* best effort */ } }
          trackers.push({
            tracker, filename: f.name, relativePath, docId: f.id,
            dir, base: trackerBaseName(f.name),
            tagSegments: f.pathSegments.map(s => s.trim()).filter(Boolean),
          });
          continue;
        }

        let parsed;
        if (f.mimeType === google.DOCX_MIME) {
          // .docx stored in Drive - download and reuse the existing mammoth parser
          const tmpPath = path.join(IMPORT_DIR, `gdrive-${f.id}.docx`);
          await google.downloadFile(f.id, tmpPath);
          try { parsed = await parseDocxTest(tmpPath); }
          finally { try { fs.unlinkSync(tmpPath); } catch { /* best effort */ } }
          // Parser falls back to the temp filename for the title - use the real one
          if (parsed.title === `gdrive-${f.id}`) parsed.title = f.name.replace(/\.docx$/i, '');
        } else if (google.MD_MIMES.includes(f.mimeType)) {
          // .md stored in Drive - same parser as the folder import
          const tmpPath = path.join(IMPORT_DIR, `gdrive-${f.id}.md`);
          await google.downloadFile(f.id, tmpPath);
          try { parsed = parseMarkdownTest(fs.readFileSync(tmpPath, 'utf-8'), f.name); }
          finally { try { fs.unlinkSync(tmpPath); } catch { /* best effort */ } }
        } else {
          // Native Google Doc - read structured JSON via the Docs API
          parsed = parseGoogleDoc(await google.getDoc(f.id));
        }

        // Remember the source filename so an export can reproduce it exactly
        parsed.sourceFile = f.name;

        // Subfolder names along the path become tags (same rule as folder import)
        const tagSegments = f.pathSegments.map(s => s.trim()).filter(Boolean);
        parsed.tags = [...new Set([...(parsed.tags || []), ...tagSegments])];

        results.push({
          filename: f.name, relativePath, docId: f.id, modifiedTime: f.modifiedTime, ok: true, parsed,
          dir, base: docBaseName(f.name),
        });
      } catch (err) {
        results.push({ filename: f.name, relativePath, docId: f.id, ok: false, error: err.message });
      }
    }

    // ── Pair each tracker with its verification (same folder + base name) ──
    for (const tr of trackers) {
      const partner = results.find(r => r.ok && r.parsed && r.dir === tr.dir && r.base === tr.base
        && r.parsed.type !== 'SETUP_TRACKED');
      if (partner) {
        partner.parsed.type = 'SETUP_TRACKED';
        partner.parsed.tracker = tr.tracker;
      } else {
        const base = tr.base || tr.tracker.name || 'Setup Tracker';
        const parsed = {
          title: base.replace(/\b\w/g, c => c.toUpperCase()),
          path: '', tags: [...new Set(tr.tagSegments)], description: '', preconditions: '',
          configuration: '', files: '', notes: '', steps: [], type: 'SETUP_TRACKED', tracker: tr.tracker,
          sourceFile: tr.filename,
        };
        results.push({ filename: tr.filename, relativePath: tr.relativePath, docId: tr.docId, ok: true, parsed, kind: 'tracker' });
      }
    }

    // Remember the folder for next sync / report upload. Re-load the store
    // first: getAccessToken() may have refreshed tokens while we worked, and
    // saving the stale snapshot would clobber the fresh access token.
    const freshStore = google.loadStore();
    freshStore.folderId = folderId;
    google.saveStore(freshStore);

    res.json({ ok: true, folderId, total: docs.length, results });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Version export (B): the PDF report → Drive ─────────────────────────────
// Generates the same executed PDF report as the (A) download and uploads it to
// the chosen Drive folder (default GOOGLE_EXPORT_FOLDER). This is the report,
// WITH results - distinct from (C) export-version below, which writes blank
// templates. The destination is emptied first (its contents are moved to
// "MagentiQA trashcan" in the Drive root), so the folder ends up holding this
// report and nothing else.

router.post('/upload-report', requireAuth, async (req, res) => {
  try {
    const { versionId } = req.body;
    if (!versionId) return res.status(400).json({ error: 'versionId required' });

    const store  = google.loadStore();
    let folderId = google.extractFolderId(req.body.folder)
      || google.extractFolderId(process.env.GOOGLE_EXPORT_FOLDER) || store.folderId;
    if (!folderId) return res.status(400).json({ error: 'No Drive folder set - run a sync first or provide a folder' });
    folderId = await google.resolveFolderId(folderId);

    const report = await generateVersionReport(versionId);
    if (report.type !== 'pdf') {
      return res.status(500).json({ error: `Could not generate the PDF - ${report.fallbackReason || 'unknown render error'}` });
    }

    const cleared = await clearDestination(folderId);

    const uploaded = await google.uploadPdf(folderId, report.path, report.filename);
    audit(req.user.id, 'EXPORT', 'versions', versionId, null,
      { driveFileId: uploaded.id, driveLink: uploaded.webViewLink,
        cleared: cleared.moved, trashcanPath: cleared.trashcanPath }, req);

    // Keep a permanent copy in the Verifications Archive - storage/pdfs/ overwrites this
    // same file on the next export, so without this the history is lost the
    // moment someone re-exports. Best-effort: the Drive export already
    // succeeded, so a local archiving failure must not fail the request.
    try {
      const archived = archivePdf(report.path, {
        versionId, filename: report.filename, source: 'export', createdBy: req.user.id,
        driveFileId: uploaded.id, driveLink: uploaded.webViewLink, driveExportedAt: new Date().toISOString(),
      });
      audit(req.user.id, 'CREATE', 'pdfArchives', archived.id, null,
        { source: 'export', filename: archived.filename, projectId: archived.projectId,
          versionId: archived.versionId, driveFileId: uploaded.id }, req);
    } catch (err) {
      console.error('[pdfArchive] failed to archive exported report:', err.message);
    }

    res.json({ ok: true, file: uploaded, cleared: cleared.moved, trashcanPath: cleared.trashcanPath });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Version export (C): verification templates + trackers → Drive ────────────
// The inverse of a folder import, and distinct from the (B) PDF report upload:
// this writes each verification as a clean .docx TEMPLATE (no pass/fail results),
// its `tags` becoming the nested subfolders (the exact inverse of import's
// folder→tags rule). Setup-tracked verifications also get their paired "<base>
// test tracker.xlsx", whose Status/Tester columns carry THIS version's outcomes
// (latest execution per setup, falling back to the imported baseline). Both the
// content and the filenames come from the verification's CURRENT state - the name
// it was imported under (`sourceFile`) is kept as provenance but never exported
// under, so renaming a verification renames its exported files too. The
// destination is REPLACED, not merged into: everything already in it is moved to
// "MagentiQA trashcan" in the Drive root first, so the folder ends up mirroring
// this version exactly - stale templates from removed verifications don't linger.
router.post('/export-version', requireAuth, async (req, res) => {
  try {
    const { versionId, folder } = req.body;
    if (!versionId) return res.status(400).json({ error: 'versionId required' });
    const version = db.versions.findById(versionId);
    if (!version) return res.status(404).json({ error: 'Version not found' });

    const store = google.loadStore();
    let folderId = google.extractFolderId(folder)
      || google.extractFolderId(process.env.GOOGLE_IMPORT_FOLDER)
      || store.folderId;
    if (!folderId) return res.status(400).json({ error: 'No Drive folder set - choose a folder or set GOOGLE_IMPORT_FOLDER' });
    folderId = await google.resolveFolderId(folderId);

    const vTests = db.versionTests.findAll({ versionId });
    const cleared = await clearDestination(folderId);
    const summary = {
      created: 0, folders: 0, items: [], errors: [],
      cleared: cleared.moved, trashcanPath: cleared.trashcanPath,
    };

    // Guarantee unique filenames within a folder. Every name comes from the
    // verification's title, and Drive matches names case-insensitively, so two
    // same-titled verifications sharing a tag path (or titles differing only by
    // case - "all resolutions" vs "All Resolutions") would otherwise clobber each
    // other. The second one onwards is disambiguated with the stable testId.
    const usedByFolder = new Map(); // parentId -> Set(lowercased names)
    function uniqueName(parentId, name, testId) {
      let set = usedByFolder.get(parentId);
      if (!set) { set = new Set(); usedByFolder.set(parentId, set); }
      let candidate = name;
      if (set.has(candidate.toLowerCase())) {
        const dot = name.lastIndexOf('.');
        const stem = dot >= 0 ? name.slice(0, dot) : name;
        const ext  = dot >= 0 ? name.slice(dot) : '';
        candidate = `${stem} (${testId})${ext}`;
      }
      set.add(candidate.toLowerCase());
      return candidate;
    }

    // Resolve (and cache) a tag path into a Drive folder id, creating as needed.
    const folderCache = new Map();
    async function resolveTagPath(segments) {
      let id = folderId;
      const acc = [];
      for (const seg of segments) {
        acc.push(seg);
        const key = acc.join('/');
        if (folderCache.has(key)) { id = folderCache.get(key); continue; }
        id = await google.findOrCreateFolder(id, seg);
        folderCache.set(key, id);
        summary.folders++;
      }
      return id;
    }

    // The destination was emptied above, so every file is a fresh create; name
    // collisions can only come from this run and uniqueName() already handles them.
    async function write(parentId, buffer, name, mime) {
      await google.uploadFile(parentId, buffer, name, mime);
      summary.created++;
    }

    for (const vt of vTests) {
      const t = db.tests.findById(vt.testDefId);
      if (!t) continue;
      // Exported folder + file names are always lowercase.
      const tags    = safeParse(t.tags, []).map(String).map(s => s.trim().toLowerCase()).filter(Boolean);
      const steps   = db.steps.query({ filter: { testId: t.id }, sortBy: 'order', sortDir: 'asc' });
      const tracked = (t.type || 'STANDARD') === 'SETUP_TRACKED';
      const testId  = (t.testId || '').toLowerCase();
      // Names are derived from the CURRENT title, never from the filename the
      // verification was imported under - rename it here and its exported files
      // are renamed with it.
      const docNameRaw = `${safeFileName(t.title)}.docx`.toLowerCase();
      // Nothing for a document to carry → export the tracker on its own (the
      // shape a tracker-only import has, until steps or text are added).
      const xlsxOnly = tracked && !hasDocContent(t, steps);

      try {
        const parentId = tags.length ? await resolveTagPath(tags) : folderId;
        const pathLabel = tags.join('/');
        let docBase = docBaseName(docNameRaw);   // tracker pairs by this base name

        if (!xlsxOnly) {
          const docName = uniqueName(parentId, docNameRaw, testId);
          docBase = docBaseName(docName);        // keep the tracker paired if disambiguated
          const docBuf = await buildVerificationDocx(
            { title: t.title, configuration: t.configuration, files: t.files, description: t.description, preconditions: t.preconditions },
            steps
          );
          await write(parentId, docBuf, docName, google.DOCX_MIME);
          summary.items.push({ name: docName, path: pathLabel, action: 'created' });
        }

        if (tracked) {
          const meta    = safeParse(t.setupMeta, {});
          const columns = safeParse(t.setupColumns, []);
          // Status/Tester come from THIS version's latest execution per setup
          // (same rule as the PDF report), falling back to the stored baseline -
          // so exporting version A never shows verdicts recorded in version B.
          const latest = new Map();
          for (const ex of db.executions.findAll({ versionTestId: vt.id })) {
            if (!ex.setupId) continue;
            const cur = latest.get(ex.setupId);
            if (!cur || (ex.executedAt || '') > (cur.executedAt || '')) latest.set(ex.setupId, ex);
          }
          const setups = loadSetupsLite(t.id).map(s => {
            const ex = latest.get(s.setupId);
            return ex
              ? { ...s, status: ex.result, testerName: db.users.findById(ex.executorId)?.name || '' }
              : s;
          });
          // Always "<docx base> test tracker.xlsx" - the naming convention the
          // importer pairs by (for a tracker-only export, that base is the title).
          const trackerRaw = `${docBase} test tracker.xlsx`.toLowerCase();
          const trackerName = uniqueName(parentId, trackerRaw, testId);
          const xbuf = await buildTrackerXlsx({
            name: 'Verification Tracker', columns, setups,
            statusColumn: meta.statusColumn, testerColumn: meta.testerColumn,
          });
          await write(parentId, xbuf, trackerName, google.XLSX_MIME);
          summary.items.push({ name: trackerName, path: pathLabel, action: 'created' });
        }
      } catch (err) {
        summary.errors.push({ test: t.title, error: err.message });
      }
    }

    // Re-load before saving - getAccessToken() may have refreshed tokens mid-export.
    const freshStore = google.loadStore();
    freshStore.folderId = folderId;
    google.saveStore(freshStore);
    audit(req.user.id, 'EXPORT', 'versions', versionId, null,
      { folderId, created: summary.created, folders: summary.folders,
        cleared: summary.cleared, trashcanPath: summary.trashcanPath }, req);

    res.json({ ok: true, folderId, ...summary });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;

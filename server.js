'use strict';

require('./lib/env'); // load .env before anything reads process.env

const express = require('express');
const session  = require('express-session');
const path     = require('path');
const fs       = require('fs');
const crypto   = require('crypto');

// ── Ensure storage dirs exist ──────────────────────────────────────────────
const dirs = [
  'data',
  'storage/evidence',
  'storage/pdfs',
  'storage/pdf-archive',
  'storage/imports',
];
for (const d of dirs) {
  fs.mkdirSync(path.join(__dirname, d), { recursive: true });
}

const db = require('./lib/db');
const { SQLiteSessionStore } = require('./lib/session-store');
const { scheduleSweeps } = require('./lib/cleanup');
const { migrateRoles } = require('./lib/auth');
const { usingDefaultSecret } = require('./lib/signature');

// One-time, idempotent: rewrite any retired/legacy role (e.g. REVIEWER, DEVELOPER)
// to QA_ENGINEER so stored data always matches the current ROLES set.
const migratedRoles = migrateRoles();
if (migratedRoles) console.log(`[migrate] reassigned ${migratedRoles} user(s) to QA_ENGINEER`);

// One-time, idempotent: legacy absolute evidence paths → storage-relative, so the
// install can move (backup restore, native↔Docker) without orphaning evidence.
const { migrateEvidencePaths } = require('./lib/storage');
const migratedPaths = migrateEvidencePaths(db);
if (migratedPaths) console.log(`[migrate] rewrote ${migratedPaths} evidence path(s) to storage-relative form`);

// ── Configuration sanity warnings ──────────────────────────────────────────
// These fail *loudly* rather than hard: a lab install must still boot without a
// finished .env, but silent insecure defaults have bitten before.
if (usingDefaultSecret || (process.env.SIGNATURE_SECRET || '').startsWith('change_me')) {
  console.warn('⚠️  SIGNATURE_SECRET is unset or still the placeholder - electronic');
  console.warn('    signatures are using a publicly-known secret and are FORGEABLE.');
  console.warn('    Set a long random value in .env (and never change it afterwards).');
}
if (!process.env.SESSION_SECRET) {
  console.warn('⚠️  SESSION_SECRET is not set - a random secret is generated per boot,');
  console.warn('    so every restart logs all users out. Set it in .env.');
}
if (!process.env.MAGENTIQA_CI_API_KEY && !process.env.VMS_CI_API_KEY) {
  console.warn('ℹ️  MAGENTIQA_CI_API_KEY is not set - the CI webhook (/api/executions/ci)');
  console.warn('    is disabled until a key is configured.');
}

// ── App ───────────────────────────────────────────────────────────────────
const app = express();

// Only honour x-forwarded-* headers when explicitly deployed behind a proxy -
// otherwise clients could forge the IPs recorded in the audit trail.
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);
}

// Static files are mounted before the session middleware so asset requests
// don't cost a session-store read/touch in SQLite on every hit.
app.use(express.static(path.join(__dirname, 'public')));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// ── Session ───────────────────────────────────────────────────────────────
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

app.use(session({
  secret: SESSION_SECRET,
  store: new SQLiteSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.COOKIE_SECURE === 'true',  // enable when serving over HTTPS
    maxAge: 7 * 24 * 60 * 60 * 1000,  // 1 week
  },
}));

// ── API routes ────────────────────────────────────────────────────────────
app.use('/api/auth',        require('./routes/auth'));
app.use('/api/projects',    require('./routes/projects'));
app.use('/api/tests',       require('./routes/tests'));
app.use('/api/executions',  require('./routes/executions'));
app.use('/api/google',      require('./routes/google'));
app.use('/api/pdf-archive', require('./routes/pdfArchive'));
app.use('/api',             require('./routes/misc'));

// ── SPA fallback - serve index.html for any non-API route ─────────────────
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ── Global error handler ──────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[error]', err.message || err);
  if (err.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: err.message });
  }
  res.status(err.status || 500).json({ error: err.message || 'Internal server error' });
});

// ── Housekeeping ──────────────────────────────────────────────────────────
scheduleSweeps(); // remove orphaned evidence files + dangling version-test links (startup + daily)

// ── Start ─────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
const server = app.listen(PORT, () => {
  console.log(`\n✅  MagentiQA running → http://localhost:${PORT}`);
  if (process.env.PUBLIC_URL) console.log(`   On the network : ${process.env.PUBLIC_URL}`);
  console.log(`   Default login : sysadmin / admin123`);
  console.log(`   Data stored in: ${path.join(__dirname, 'data', 'magentiqa.db')}\n`);
});

// ── Graceful shutdown ─────────────────────────────────────────────────────
// Matters especially under Docker, where the process is PID 1: close the HTTP
// server, fold the WAL back into the main DB file, and exit cleanly instead of
// being SIGKILLed mid-write after the compose stop timeout.
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n${signal} received - shutting down…`);
  server.close(() => {
    try {
      db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
      db.sqlite.close();
    } catch {}
    process.exit(0);
  });
  // Failsafe if a connection refuses to drain
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

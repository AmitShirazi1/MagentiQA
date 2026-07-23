/**
 * lib/pdf.js - Generate PDF verification reports
 *
 * Page 1:  Cover + summary stats + test results overview table + signature slots
 * Page 2+: One full-detail page per test, ordered by tags then title. Each detail
 *          page carries the execution's notes (summary + deviations/comments), its
 *          step notes and evidence - per setup for setup-tracked verifications.
 */

const path = require('path');
const fs   = require('fs');
const db   = require('./db');
const { setupRollup } = require('./rollup');
const { SETUP_PREAMBLE, DEFAULT_SETUP_TEXT } = require('./setups');
const { resolveStoredPath } = require('./storage');

const PDF_DIR = path.join(__dirname, '..', 'storage', 'pdfs');
if (!fs.existsSync(PDF_DIR)) fs.mkdirSync(PDF_DIR, { recursive: true });

// Magentiq Eye brand. The cover logo is embedded as a base64 data URI so the
// report is fully self-contained (works in both the Puppeteer render and the
// HTML fallback, with no external request). Read once at load; if the asset is
// missing the cover falls back to a styled "Magentiq Eye" wordmark.
const BRAND_MAGENTA = '#C026D3';
const LOGO_PATH = path.join(__dirname, '..', 'public', 'img', 'magentiq-eye-logo.png');
let LOGO_DATA_URI = '';
try { LOGO_DATA_URI = 'data:image/png;base64,' + fs.readFileSync(LOGO_PATH).toString('base64'); } catch { /* wordmark fallback */ }

// ─────────────────────────────────────────────────────────────────────────────

async function generateVersionReport(versionId) {
  const html      = buildReportHtml(versionId);

  // Name the file after the project + version it reports on, with spaces (and any
  // filename-unsafe characters) collapsed to single hyphens - e.g.
  // "Magentiq-Eye-Verification-Report-Main-Product-v1.0.0.pdf".
  const version   = db.versions.findById(versionId);
  const project   = version ? db.projects.findById(version.projectId) : null;
  const slug = s => String(s || '').trim().replace(/[\\/:*?"<>|\s-]+/g, '-').replace(/^-+|-+$/g, '');
  const namePart  = [slug(project?.name), slug(version?.name)].filter(Boolean).join('-');
  const filename  = `Magentiq-Eye-Verification-Report${namePart ? '-' + namePart : ''}.pdf`;
  const outPath   = path.join(PDF_DIR, filename);

  // Try puppeteer-core with any installed Chromium / Chrome
  const chromePaths = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];

  let executablePath = chromePaths.find(p => { try { return fs.existsSync(p); } catch { return false; } });

  let fallbackReason = 'No Chrome/Chromium executable found';
  if (executablePath) {
    let browser = null;
    try {
      const puppeteer = require('puppeteer-core');
      browser = await puppeteer.launch({
        executablePath,
        args: ['--no-sandbox', '--disable-setuid-sandbox'],
      });
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'networkidle0' });
      await page.pdf({
        path: outPath,
        format: 'A4',
        printBackground: true,
        margin: { top: '15mm', right: '15mm', bottom: '15mm', left: '15mm' },
      });
      return { path: outPath, type: 'pdf', filename };
    } catch (err) {
      // fall through to HTML fallback - but never silently
      fallbackReason = `PDF render failed: ${err.message}`;
      console.error('[pdf]', fallbackReason);
    } finally {
      // The browser must die on every path - a leaked headless Chrome holds
      // ~100MB+ and accumulates across retries.
      if (browser) { try { await browser.close(); } catch { /* already dead */ } }
    }
  }

  // HTML fallback (fully self-contained, looks identical when printed)
  const htmlPath = outPath.replace('.pdf', '.html');
  fs.writeFileSync(htmlPath, html);
  return { path: htmlPath, type: 'html', filename: filename.replace('.pdf', '.html'), fallbackReason };
}

// ─────────────────────────────────────────────────────────────────────────────

function buildReportHtml(versionId) {
  const version = db.versions.findById(versionId);
  if (!version) throw new Error('Version not found');

  const project = db.projects.findById(version.projectId);
  const vTests  = db.versionTests.findAll({ versionId })
    .filter(vt => db.tests.findById(vt.testDefId));   // skip links to deleted definitions

  // ── Enrich each versionTest with test, executions, signatures ─────────────
  const enriched = vTests.map(vt => {
    const test       = db.tests.findById(vt.testDefId);
    const tags       = safeParse(test?.tags || '[]', []);
    const steps      = db.steps.query({ filter: { testId: vt.testDefId }, sortBy: 'order', sortDir: 'asc' });
    const executions = db.executions.findAll({ versionTestId: vt.id });
    // Setup-tracked verifications report a status rolled up across their setups,
    // and carry their setups table (each setup's verdict/tester comes from its
    // own execution in this version) so it can be rendered on the detail page.
    let setups = [];
    if (test && (test.type || 'STANDARD') === 'SETUP_TRACKED') {
      setups = db.setups.query({ filter: { testId: vt.testDefId }, sortBy: 'order', sortDir: 'asc' })
        .map(s => ({ ...s, data: safeParse(s.data, {}) }));
      vt = { ...vt, status: setupRollup(setups, executions).status };
    }
    const lastExec   = executions.sort((a, b) => (b.executedAt > a.executedAt ? 1 : -1))[0] || null;
    const sigs       = lastExec ? db.signatures.findAll({ executionId: lastExec.id }) : [];
    const stepResults = lastExec ? db.stepResults.findAll({ executionId: lastExec.id }) : [];
    const executor   = lastExec ? db.users.findById(lastExec.executorId) : null;
    return { vt, test, tags, steps, executions, setups, lastExec, stepResults, sigs, executor };
  });

  // ── Sort by full tag path, then title ────────────────────────────────────
  // Tags are an ordered hierarchy (first tag = outermost), exactly like the Drive
  // folder tree. Sorting by the whole path groups verifications that share a tag
  // prefix together, so the detail section can render them under shared headlines.
  // Tagless verifications carry no heading at all ("General" is a UI-only bucket
  // and must never appear in the report); they sort last, after every category.
  const tagPathOf = e => (e.tags && e.tags.length ? e.tags.map(String) : []);
  enriched.sort((a, b) => {
    const pa = tagPathOf(a), pb = tagPathOf(b);
    if (!pa.length !== !pb.length) return pa.length ? -1 : 1;   // untagged last
    const n = Math.max(pa.length, pb.length);
    for (let i = 0; i < n; i++) {
      const x = (pa[i] || '').toLowerCase(), y = (pb[i] || '').toLowerCase();
      if (x !== y) return x.localeCompare(y);
    }
    return (a.test?.title || '').localeCompare(b.test?.title || '');
  });

  // ── Stats ─────────────────────────────────────────────────────────────────
  // Use the rolled-up statuses computed during enrichment, not the raw records.
  const rolled = enriched.map(e => e.vt);
  const stats = {
    total:      rolled.length,
    passed:     rolled.filter(t => t.status === 'PASSED').length,
    partial:    rolled.filter(t => t.status === 'PARTIAL').length,
    failed:     rolled.filter(t => t.status === 'FAILED').length,
    blocked:    rolled.filter(t => t.status === 'BLOCKED').length,
    inProgress: rolled.filter(t => t.status === 'IN_PROGRESS').length,
    notStarted: rolled.filter(t => t.status === 'NOT_STARTED').length,
  };
  const passRate = stats.total ? Math.round((stats.passed / stats.total) * 100) : 0;

  // Ordered Total → Not Started → In Progress → Blocked → Failed → Partially
  // Passed → Passed. Not Started, In Progress and Blocked are shown only when
  // non-zero (a clean report hides empty buckets); the rest always show.
  const statCards = [{ num: stats.total, label: 'Total', cls: '' }];
  if (stats.notStarted > 0) statCards.push({ num: stats.notStarted, label: 'Not Started', cls: 'not_started' });
  if (stats.inProgress > 0) statCards.push({ num: stats.inProgress, label: 'In Progress', cls: 'in_progress' });
  if (stats.blocked > 0)    statCards.push({ num: stats.blocked, label: 'Blocked', cls: 'blocked' });
  statCards.push(
    { num: stats.failed,  label: 'Failed',           cls: 'fail' },
    { num: stats.partial, label: 'Partially Passed', cls: 'partial' },
    { num: stats.passed,  label: 'Passed',           cls: 'pass' },
  );
  const statsHtml = statCards.map(s =>
    `<div class="stat ${s.cls}"><div class="num">${s.num}</div><div class="lbl">${s.label}</div></div>`).join('');

  // ── Overview table rows ───────────────────────────────────────────────────
  const overviewRows = enriched.map(({ vt, test, executor, lastExec }) => `
    <tr class="test-row ${vt.status.toLowerCase()}">
      <td>${esc(test?.testId || '-')}</td>
      <td>${esc(test?.title  || '-')}</td>
      <td class="tags-cell">${renderTagsText(safeParse(test?.tags || '[]', []))}</td>
      <td>${statusPill(vt.status)}</td>
      <td>${lastExec ? fmtDate(lastExec.executedAt) : '-'}</td>
      <td>${esc(executor?.name || '-')}</td>
    </tr>`).join('');

  // ── Document approval signature (version-level "Approved By") ─────────────
  // Filled when an approver signs the version off; the per-verification
  // "Verified By" signatures live in each test's detail page below.
  const approvedSig = db.signatures.findAll({ versionId, meaning: 'APPROVED' })
    .sort((a, b) => (b.timestamp > a.timestamp ? 1 : -1))[0] || null;
  const approvedUser = approvedSig ? db.users.findById(approvedSig.userId) : null;

  // ── Per-test detail pages, grouped under hierarchical tag headlines ───────
  // Verifications are already sorted by tag path. Walking them in order, we emit
  // only the heading levels that changed since the previous verification - so a
  // shared tag prefix produces one shared headline and its verifications follow
  // one after another beneath it (a level-1 change starts a new page). Untagged
  // verifications carry no heading (no "General" label in the report); the first
  // one starts a fresh page so it isn't mistaken for part of the last category.
  let prevPath = [];
  const detailPages = enriched.map(({ vt, test, tags, steps, executions, setups, lastExec, stepResults, sigs, executor }) => {
    const isTracked = (test?.type || 'STANDARD') === 'SETUP_TRACKED';
    const path = (tags && tags.length ? tags.map(String) : []);
    const untaggedBreak = path.length === 0 && prevPath.length > 0;   // first untagged after a category
    let diff = 0;
    while (diff < path.length && diff < prevPath.length &&
           path[diff].toLowerCase() === prevPath[diff].toLowerCase()) diff++;
    let headings = '';
    for (let lvl = diff; lvl < path.length; lvl++) {
      const cls = `tag-heading tag-h${Math.min(lvl + 1, 6)}${lvl === 0 ? ' tag-section' : ''}`;
      headings += `<div class="${cls}">${esc(path[lvl])}</div>`;
    }
    prevPath = path;
    const srMap = {};
    for (const sr of stepResults) srMap[sr.stepId] = sr;

    // For setup-tracked verifications a step's Pass/Fail is rolled up across every
    // setup's latest execution (so it reflects all setups, not just the most recent
    // run); standard verifications use the single latest execution's step results.
    let aggByStep = null;
    if (isTracked) {
      const perStep = {};
      for (const ex of latestExecBySetup(executions).values()) {
        for (const sr of db.stepResults.findAll({ executionId: ex.id })) {
          (perStep[sr.stepId] = perStep[sr.stepId] || []).push(sr.result);
        }
      }
      aggByStep = {};
      for (const s of steps) aggByStep[s.id] = aggregateStepStatus(perStep[s.id]);
    }

    const stepsHtml = steps.map((s, i) => {
      const sr     = srMap[s.id] || {};
      const status = isTracked ? aggByStep[s.id] : (sr.result || null);
      return `
        <tr>
          <td class="step-num">${s.order || i + 1}</td>
          <td>${esc(s.action)}</td>
          <td class="text-secondary">${esc(s.expectedResult || '-')}</td>
          <td>${statusPill(status)}</td>
          ${isTracked
            ? '<td class="text-secondary">-</td>'
            : `<td class="step-note">${esc(sr.actual || '-')}</td>`}
        </tr>`;
    }).join('');

    const meta = [
      ['Configuration', test?.configuration || '-'],
      ['Files',         test?.files          || '-'],
      ['Pre conditions',test?.preconditions  || '-'],
      ...(test?.notes ? [['Notes', test.notes]] : []),
    ];

    // Setup-tracked verifications: render their setups table. Each setup's Status
    // and Tester are its outcome in THIS version - the verdict and signer of its
    // latest execution (falling back to the stored baseline when not yet run) -
    // so the Status/Tester columns are re-created rather than read from the data.
    const setupsHtml = renderSetupsSection(test, setups || [], executions || []);

    return headings + `
      <div class="detail-page${untaggedBreak ? ' page-break' : ''}">
        <div class="detail-header">
          <div>
            <span class="mono small">${esc(test?.testId || '')}</span>
            <h3><span class="leaf-mark">▪</span>${esc(test?.title || '-')}</h3>
            ${test?.description ? `<p class="detail-desc">${esc(test.description)}</p>` : ''}
          </div>
          <div class="result-badge">${statusPill(vt.status)}</div>
        </div>

        <div class="meta-grid">
          ${meta.map(([k, v]) => `
            <div class="meta-item">
              <div class="meta-label">${k}</div>
              <div class="meta-value">${esc(v)}</div>
            </div>`).join('')}
        </div>

        <h4 class="section-title">Steps</h4>
        <table class="steps-table">
          <thead>
            <tr>
              <th style="width:40px">#</th>
              <th>Action</th>
              <th>Expected Result</th>
              <th style="width:80px">Pass/Fail</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>${stepsHtml || '<tr><td colspan="5" class="no-steps">No steps defined</td></tr>'}</tbody>
        </table>

        ${setupsHtml}

        ${isTracked
          ? renderSetupBreakdown(steps, setups, executions)
          : renderExecNotes(lastExec) + renderEvidence(lastExec ? lastExec.id : null)}

        ${lastExec ? `
          <div class="exec-footer">
            <span>Executed: ${fmtDate(lastExec.executedAt)}</span>
            ${lastExec.swVersion ? `<span>SW: ${esc(lastExec.swVersion)}</span>` : ''}
            ${lastExec.environment ? `<span>Env: ${esc(lastExec.environment)}</span>` : ''}
          </div>` : ''}

        ${(() => {
          const vsig = (sigs || []).find(s => s.meaning === 'EXECUTED');
          return `
          <div class="sig-row" style="margin-top:14px">
            <div class="sig-box">
              <div class="role">Verified By</div>
              ${vsig
                ? `<div class="name">${esc(executor?.name || '-')}</div>
                   <div class="date">Date: ${fmtDate(vsig.timestamp)}</div>
                   <div class="hash">${vsig.hash || ''}</div>`
                : `<div class="name">___________________________</div>
                   <div class="date">Date: ___________________</div>`}
            </div>
          </div>`;
        })()}
      </div>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Verification Report - ${esc(project?.name || '')} ${esc(version.name)}</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; font-size: 13px; color: #1a1a2e; background: #fff; }

/* ── Cover page ── */
.cover { padding: 56px 50px 28px; text-align: center; border-bottom: 3px solid #1e3a5f; }
.cover-logo-img { display: block; width: 210px; height: auto; margin: 0 auto; }
.cover-logo { font-size: 30px; font-weight: 800; color: #C026D3; letter-spacing: 3px; }   /* fallback wordmark */
.cover-title { font-size: 20px; font-weight: 700; color: #1e3a5f; letter-spacing: 4px;
               text-transform: uppercase; margin-top: 22px; }
.cover-sub { font-size: 12px; color: #64748b; margin-top: 6px; letter-spacing: 0.5px; }
.cover-meta { margin: 24px auto 0; display: flex; justify-content: center; flex-wrap: wrap; gap: 14px 44px; }
.cover-meta > div { text-align: center; }
.cover-meta .label { color: #94a3b8; font-weight: 700; text-transform: uppercase; font-size: 10px; letter-spacing: 1.2px; }
.cover-meta .value { color: #1a1a2e; margin-top: 3px; font-size: 13px; font-weight: 600; }

/* ── Sections ── */
section { padding: 24px 50px; }
h2 { font-size: 15px; font-weight: 700; color: #1e3a5f; border-bottom: 1px solid #e2e8f0;
     padding-bottom: 7px; margin-bottom: 14px; text-transform: uppercase; letter-spacing: 1px; }

/* ── Stats grid ── */
.stats-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 20px; }
.stat { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 5px; padding: 10px; text-align: center; }
.stat .num { font-size: 22px; font-weight: 800; }
.stat .lbl { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #64748b; margin-top: 2px; }
.stat.pass .num { color: #16a34a; }
.stat.partial .num { color: #d97706; }
.stat.fail .num { color: #dc2626; }
.stat.blocked .num { color: #8D1D15; }   /* dark red, matching the app's blocked */
.stat.in_progress .num { color: #1660D6; }   /* blue, matching the app's in-progress */
.stat.not_started .num { color: #475569; }

/* ── Overview table ── */
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th { background: #1e3a5f; color: #fff; font-weight: 600; text-transform: uppercase;
     font-size: 11px; letter-spacing: 0.5px; padding: 7px 9px; text-align: left; }
td { padding: 6px 9px; border-bottom: 1px solid #f1f5f9; vertical-align: top; }
tr:nth-child(even) td { background: #f8fafc; }
.tags-cell { font-size: 11px; color: #64748b; }

/* ── Badges ── */
.badge { display: inline-block; padding: 3px 7px; border-radius: 3px;
         font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
.badge.passed, .badge.pass   { background: #dcfce7; color: #166534; }
.badge.partial               { background: #fef9c3; color: #854d0e; }
.badge.failed, .badge.fail   { background: #fee2e2; color: #991b1b; }
.badge.not_started            { background: #f1f5f9; color: #475569; }
.badge.not_tested             { background: #f1f5f9; color: #475569; }
.badge.in_progress            { background: #dbeafe; color: #1660D6; }
.badge.blocked                { background: #fbe0dd; color: #8D1D15; }   /* dark red, matching the app */

/* ── Signatures ── */
.sig-row { display: grid; grid-template-columns: 1fr 1fr; gap: 36px; margin-top: 16px; }
.sig-box { border: 1px solid #cbd5e1; border-radius: 4px; padding: 14px 18px; }
.sig-box .role { font-size: 11px; text-transform: uppercase; letter-spacing: 1px; color: #64748b; font-weight: 600; }
.sig-box .name { font-size: 14px; font-weight: 700; margin-top: 4px; }
.sig-box .date { font-size: 12px; color: #64748b; margin-top: 2px; }
.sig-box .hash { font-size: 9px; color: #94a3b8; font-family: monospace; margin-top: 5px; word-break: break-all; }

/* ── Footer ── */
.page-footer { border-top: 1px solid #e2e8f0; padding: 12px 50px;
               font-size: 11px; color: #94a3b8; display: flex; justify-content: space-between; }

/* ── Tag hierarchy headlines (first tag = level 1, mirroring the Drive tree) ── */
/* A new level-1 tag starts a fresh page; deeper levels are inline sub-headings.
   page-break-after:avoid keeps a heading with the verification that follows it.
   Every level is UPPERCASE and flush at the margin (no indentation); depth reads
   through a brightness ramp (dark navy → light slate), decreasing size, and a
   decreasing bottom rule - so each category clearly outranks the one below it and
   all of them outrank the verification title (which is normal-case, see below). */
.tag-heading { margin: 0 50px; font-weight: 800; text-transform: uppercase;
               page-break-after: avoid; }
.tag-section { page-break-before: always; }
.tag-h1 { font-size: 20px; color: #0b2545; letter-spacing: 0.6px;
          padding: 30px 0 6px; border-bottom: 2.5px solid #1e3a5f; margin-bottom: 4px; }
.tag-h2 { font-size: 15.5px; color: #1e3a5f; letter-spacing: 0.5px;
          padding: 16px 0 3px; border-bottom: 1.5px solid #cbd5e1; margin-bottom: 3px; }
.tag-h3 { font-size: 13px; color: #3b5b86; letter-spacing: 0.5px;
          padding: 12px 0 3px; border-bottom: 1px solid #e2e8f0; }
.tag-h4 { font-size: 11.5px; color: #64748b; letter-spacing: 0.6px; padding: 9px 0 2px; }
.tag-h5, .tag-h6 { font-size: 11px; color: #94a3b8; letter-spacing: 0.6px; padding: 8px 0 2px; }

/* ── Detail pages ── */
.page-break { page-break-before: always; }
/* Verifications flow one after another under their heading; keep each one whole
   (moved to the next page rather than split) instead of forcing a page per test. */
.detail-page { padding: 20px 50px 26px; page-break-inside: avoid; }
.detail-page + .detail-page { border-top: 1px solid #e2e8f0; }
/* The verification is the leaf, below every category level: a quiet 1px hairline
   (not the old navy slab), normal-case title, and a brand-magenta marker that no
   category uses - so it reads as an item, never as a section divider. */
.detail-header { display: flex; justify-content: space-between; align-items: flex-start;
                 border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; margin-bottom: 16px; }
.detail-header h3 { font-size: 15px; font-weight: 700; color: #1a1a2e; margin-top: 3px; }
.detail-header h3 .leaf-mark { color: #C026D3; font-weight: 900; margin-right: 6px; }
.detail-desc { font-size: 12px; color: #334155; line-height: 1.5; margin-top: 6px; max-width: 70ch; white-space: pre-wrap; }
.mono { font-family: 'Courier New', monospace; }
.small { font-size: 11px; color: #64748b; }

.meta-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 16px; }
.meta-item { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 4px; padding: 8px 12px; }
.meta-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.8px; color: #64748b; font-weight: 600; margin-bottom: 3px; }
.meta-value { font-size: 12px; color: #1a1a2e; white-space: pre-wrap; }

.section-title { font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.8px;
                 color: #1e3a5f; margin-bottom: 8px; margin-top: 4px; }
.setups-note { font-size: 12px; color: #64748b; margin-bottom: 8px; }
.steps-table { font-size: 12px; }
.steps-table th { background: #334155; }
.step-num { width: 36px; text-align: center; font-family: monospace; color: #64748b; }
.text-secondary { color: #64748b; }
.no-steps { text-align: center; color: #94a3b8; padding: 12px; }

.exec-footer { margin-top: 10px; font-size: 11px; color: #64748b; display: flex; gap: 20px; }
.result-badge { flex-shrink: 0; }
.step-note { color: #1a1a2e; white-space: pre-wrap; }

/* ── Execution notes (summary, deviations/comments) - body-weight, emphasized ── */
.exec-notes { margin-top: 12px; padding: 8px 12px; background: #f8fafc;
              border-left: 3px solid #1e3a5f; border-radius: 3px; page-break-inside: avoid; }
.exec-notes-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.8px;
                    color: #64748b; font-weight: 700; margin-bottom: 3px; }
.exec-notes-value { font-size: 13px; color: #1a1a2e; white-space: pre-wrap; line-height: 1.5; }

/* ── Per-setup breakdown blocks (setup-tracked verifications) ── */
.setup-block { margin-top: 12px; border: 1px solid #e2e8f0; border-radius: 5px;
               padding: 10px 14px; page-break-inside: avoid; }
.setup-block-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
                    border-bottom: 1px solid #f1f5f9; padding-bottom: 7px; margin-bottom: 8px; }
.setup-block-title { font-size: 13px; font-weight: 700; color: #1e3a5f; }
.setup-block-meta { font-size: 11px; color: #64748b; margin-left: auto; }
.setup-note { font-size: 12px; color: #1a1a2e; white-space: pre-wrap; margin: 2px 0; }
.setup-note-step { font-weight: 700; color: #334155; margin-right: 5px; }

/* ── Evidence ── */
.evidence-group-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px;
                        color: #334155; font-weight: 700; margin: 8px 0 4px; }
.evidence { display: flex; flex-wrap: wrap; gap: 12px; margin-bottom: 6px; }
.evidence-fig { margin: 0; max-width: 300px; page-break-inside: avoid; }
.evidence-img { max-width: 100%; max-height: 340px; border: 1px solid #cbd5e1; border-radius: 4px; display: block; }
.evidence-fig figcaption { font-size: 10px; color: #64748b; margin-top: 3px; word-break: break-word; }
.evidence-file { font-size: 12px; color: #1a1a2e; flex-basis: 100%; }
.evidence-type { color: #64748b; font-size: 11px; }

@media print {
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page-break { page-break-before: always; }
}
</style>
</head>
<body>

<!-- ═══════════════════════════════ PAGE 1 ══════════════════════════════════ -->

<div class="cover">
  ${LOGO_DATA_URI
    ? `<img class="cover-logo-img" src="${LOGO_DATA_URI}" alt="Magentiq Eye">`
    : `<div class="cover-logo">Magentiq Eye</div>`}
  <div class="cover-title">Verification Report</div>
  <div class="cover-sub">${esc(project?.name || '-')} &middot; ${esc(version.name)}</div>
  <div class="cover-meta">
    <div><div class="label">Project</div><div class="value">${esc(project?.name || '-')}</div></div>
    <div><div class="label">Version</div><div class="value">${esc(version.name)}</div></div>
    <div><div class="label">Status</div><div class="value">${esc(version.status)}</div></div>
    <div><div class="label">Generated</div><div class="value">${fmtDate(new Date().toISOString())}</div></div>
    <div>
      <div class="label">Pass Rate</div>
      <div class="value" style="font-size:16px;font-weight:800;color:${passRate >= 80 ? '#16a34a' : '#dc2626'}">${passRate}%</div>
    </div>
  </div>
</div>

<section>
  <h2>Summary Statistics</h2>
  <div class="stats-grid" style="grid-template-columns:repeat(${statCards.length},1fr)">
    ${statsHtml}
  </div>
</section>

<section>
  <h2>Test Results Overview</h2>
  <table>
    <thead>
      <tr>
        <th>Test ID</th><th>Title</th><th>Tags</th>
        <th>Result</th><th>Executed</th><th>Verified By</th>
      </tr>
    </thead>
    <tbody>${overviewRows}</tbody>
  </table>
</section>

<section>
  <h2>Version Approval</h2>
  <p class="text-secondary" style="margin-bottom:10px">This sign-off certifies that the version was verified by all the verifications in this report. Each verification's own "Verified By" signature appears on its detail page.</p>
  <div class="sig-row">
    <div class="sig-box">
      <div class="role">Approved By</div>
      ${approvedUser
        ? `<div class="name">${esc(approvedUser.name)}</div>
           <div class="date">Date: ${fmtDate(approvedSig.timestamp)}</div>
           <div class="hash">${approvedSig.hash || ''}</div>`
        : `<div class="name">___________________________</div>
           <div class="date">Date: ___________________</div>`}
    </div>
  </div>
</section>

<div class="page-footer">
  <span>Magentiq Eye · CONFIDENTIAL - For Internal Use Only</span>
  <span>Generated: ${new Date().toISOString()}</span>
</div>

<!-- ═══════════════════════════ VERIFICATION SETUP ═════════════════════════ -->

<section class="page-break">
  <h2>Verification Setup</h2>
  <p>${esc(SETUP_PREAMBLE)}</p>
  ${renderSetupText(version.defaultSetup || DEFAULT_SETUP_TEXT)}
</section>

<!-- ═════════════════════════ PAGES 2+ - TEST DETAILS ══════════════════════ -->

${detailPages}

</body>
</html>`;
}

function safeParse(json, fallback) { try { return JSON.parse(json); } catch { return fallback; } }

/** Latest (by executedAt) execution per setupId, ignoring setup-less runs. */
function latestExecBySetup(executions) {
  const byId = new Map();
  for (const e of executions || []) {
    if (!e.setupId) continue;
    const cur = byId.get(e.setupId);
    if (!cur || (e.executedAt || '') > (cur.executedAt || '')) byId.set(e.setupId, e);
  }
  return byId;
}

// One source of truth for status → { label, css class } so every place that
// shows a status pill (overview table, detail header, setups table, step
// results) renders identically. PASS/FAIL are the per-step spellings.
const STATUS_META = {
  PASSED:      { label: 'Passed',           cls: 'passed' },
  PASS:        { label: 'Pass',             cls: 'passed' },
  FAILED:      { label: 'Failed',           cls: 'failed' },
  FAIL:        { label: 'Fail',             cls: 'failed' },
  PARTIAL:     { label: 'Partially Passed', cls: 'partial' },
  BLOCKED:     { label: 'Blocked',          cls: 'blocked' },
  NOT_TESTED:  { label: 'Not Tested',       cls: 'not_tested' },
  IN_PROGRESS: { label: 'In Progress',      cls: 'in_progress' },
  NOT_STARTED: { label: 'Not Started',      cls: 'not_started' },
  PENDING:     { label: 'Pending',          cls: 'partial' },
};

/** A status badge for the given internal status, or an em-dash when empty. */
function statusPill(status) {
  if (!status) return '<span class="text-muted">-</span>';
  const m = STATUS_META[status] || { label: String(status).replace(/_/g, ' '), cls: '' };
  return `<span class="badge ${m.cls}">${esc(m.label)}</span>`;
}

/**
 * Aggregate one step's result across all setups of a setup-tracked verification:
 *   - recorded in no setup            → null (shown as -)
 *   - the same result in every setup  → that result (Pass / Fail / Blocked / Not Tested)
 *   - a mix (e.g. passed in some, failed in others) → PARTIAL ("Partially Passed")
 */
function aggregateStepStatus(results) {
  const set = new Set((results || []).filter(Boolean));
  if (set.size === 0) return null;
  if (set.size === 1) return [...set][0];
  return 'PARTIAL';
}

/**
 * Setups table for a setup-tracked verification's detail page. The Status and
 * Tester columns are re-created from each setup's outcome in this version (its
 * latest execution's verdict + signer), falling back to the stored baseline; the
 * remaining columns are the setup's descriptive data, kept in their stored order.
 * An "Executed" column carries each setup's run date.
 */
function renderSetupsSection(test, setups, executions) {
  if (!test || (test.type || 'STANDARD') !== 'SETUP_TRACKED' || !setups.length) return '';
  const cols = safeParse(test.setupColumns, []);
  const meta = safeParse(test.setupMeta, {});
  const latest = latestExecBySetup(executions);

  const rows = setups.map(s => {
    const ex     = latest.get(s.setupId);
    // The setup's verdict: its latest execution result, the imported baseline, or
    // Not Started when it hasn't been performed. Blocked / Not Tested render too.
    const status = ex ? ex.result : (s.status || 'NOT_STARTED');
    const tester = ex ? (db.users.findById(ex.executorId)?.name || '-') : (s.testerName || '');
    const cells = cols.map(c => {
      if (meta.statusColumn && c === meta.statusColumn) return `<td>${statusPill(status)}</td>`;
      if (meta.testerColumn && c === meta.testerColumn) return `<td>${esc(tester || '-')}</td>`;
      return `<td class="text-secondary">${esc((s.data && s.data[c]) || '-')}</td>`;
    }).join('');
    return `<tr>${cells}<td class="text-secondary">${ex ? fmtDate(ex.executedAt) : '-'}</td></tr>`;
  }).join('');

  return `
    <h4 class="section-title">Setups</h4>
    <p class="setups-note">This verification is performed under all of the setups specified below.</p>
    <table class="steps-table">
      <thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}<th style="width:120px">Executed</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/** True when an evidence row is an image we can embed inline. */
function isImageEvidence(ev) {
  return ev && (ev.type === 'IMAGE' || /^image\//i.test(ev.mimeType || ''));
}

/** An evidence file as a base64 data URI, or '' if it can't be read. */
function evidenceDataUri(ev) {
  try {
    const abs = resolveStoredPath(ev.path);
    if (!abs || !fs.existsSync(abs)) return '';
    return `data:${ev.mimeType || 'application/octet-stream'};base64,` + fs.readFileSync(abs).toString('base64');
  } catch { return ''; }
}

/**
 * Evidence section for one execution. Images embed inline; other files (video,
 * log, pdf, …) are listed by name + type. Evidence is grouped by the step it was
 * captured for (its description begins "Step N - …") with anything else under a
 * "General evidence" heading. Returns '' when the execution has no evidence.
 */
function renderEvidence(executionId) {
  const items = executionId ? db.evidence.findAll({ executionId }) : [];
  if (!items.length) return '';

  const byStep = new Map();   // step number → [evidence]
  const general = [];
  for (const ev of items) {
    const m = String(ev.description || '').match(/^\s*step\s+(\d+)/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (!byStep.has(n)) byStep.set(n, []);
      byStep.get(n).push(ev);
    } else {
      general.push(ev);
    }
  }

  const renderOne = (ev, desc) => {
    if (isImageEvidence(ev)) {
      const uri = evidenceDataUri(ev);
      if (uri) return `<figure class="evidence-fig">
        <img class="evidence-img" src="${uri}" alt="${esc(ev.filename)}">
        <figcaption>${esc(ev.filename)}${desc ? ` — ${esc(desc)}` : ''}</figcaption>
      </figure>`;
      // Unreadable image: fall back to a file line so it isn't silently lost.
    }
    return `<div class="evidence-file">${esc(ev.filename || 'file')} <span class="evidence-type">(${esc((ev.type || 'file').toLowerCase())})</span>${desc ? ` — ${esc(desc)}` : ''}</div>`;
  };
  // Strip the "Step N - " prefix from a step's evidence description (it's already
  // shown by the step heading); drop the boilerplate "General evidence" label.
  const stepDesc = d => String(d || '').replace(/^\s*step\s+\d+\s*[-–:]?\s*/i, '').trim();
  const genDesc  = d => (/^\s*general evidence\s*$/i.test(d || '') ? '' : String(d || '').trim());

  let html = '<h4 class="section-title">Evidence</h4>';
  for (const n of [...byStep.keys()].sort((a, b) => a - b)) {
    html += `<div class="evidence-group-label">Step ${n}</div>
      <div class="evidence">${byStep.get(n).map(ev => renderOne(ev, stepDesc(ev.description))).join('')}</div>`;
  }
  if (general.length) {
    html += `<div class="evidence-group-label">General evidence</div>
      <div class="evidence">${general.map(ev => renderOne(ev, genDesc(ev.description))).join('')}</div>`;
  }
  return html;
}

/**
 * The execution's free-text notes - its summary and its deviations/comments -
 * rendered as prominent body-weight blocks (these record what actually happened,
 * so they read like body text, not fine print). Returns '' when both are empty.
 */
function renderExecNotes(exec) {
  if (!exec) return '';
  const blocks = [];
  if (exec.summary && exec.summary.trim())       blocks.push(['Summary', exec.summary]);
  if (exec.deviations && exec.deviations.trim()) blocks.push(['Deviations / Comments', exec.deviations]);
  return blocks.map(([label, val]) => `
    <div class="exec-notes">
      <div class="exec-notes-label">${label}</div>
      <div class="exec-notes-value">${esc(val)}</div>
    </div>`).join('');
}

/**
 * Per-setup breakdown for a setup-tracked verification. Each setup is its own run,
 * so the aggregated step table can't show its notes; this renders one block per
 * setup (that has been executed and carries content) with the setup's step notes,
 * its execution notes, and its evidence. Returns '' when no setup has any of these.
 */
function renderSetupBreakdown(steps, setups, executions) {
  const latest = latestExecBySetup(executions);
  const stepById = {};
  for (const s of steps || []) stepById[s.id] = s;

  const blocks = (setups || []).map(s => {
    const ex = latest.get(s.setupId);
    if (!ex) return '';
    const notes = db.stepResults.findAll({ executionId: ex.id })
      .filter(sr => sr.actual && sr.actual.trim())
      .map(sr => {
        const st = stepById[sr.stepId];
        return `<div class="setup-note"><span class="setup-note-step">Step ${esc(st ? st.order : '?')}</span> ${esc(sr.actual)}</div>`;
      }).join('');
    const notesHtml = notes ? `<div class="exec-notes-label">Step notes</div>${notes}` : '';
    const inner = notesHtml + renderExecNotes(ex) + renderEvidence(ex.id);
    if (!inner) return '';   // nothing beyond the header the Setups table already shows

    const tester = db.users.findById(ex.executorId)?.name || '-';
    return `
      <div class="setup-block">
        <div class="setup-block-head">
          <span class="setup-block-title">${esc(s.label || s.setupId)}</span>
          ${statusPill(ex.result)}
          <span class="setup-block-meta">${esc(tester)} &middot; ${fmtDate(ex.executedAt)}</span>
        </div>
        ${inner}
      </div>`;
  }).filter(Boolean).join('');

  return blocks ? `<h4 class="section-title">Per-Setup Details</h4>${blocks}` : '';
}

function esc(s) {
  return String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// Render setup text with lightweight Markdown-style headings: a line beginning
// with one to six '#' marks becomes a heading (# = largest), everything else is
// kept verbatim (whitespace preserved) so existing plain-text setups are
// unchanged. Mirrors setupTextHtml() in public/js/ui.js.
function renderSetupText(text) {
  const sizes = { 1: '15px', 2: '13.5px', 3: '12.5px', 4: '12px', 5: '12px', 6: '12px' };
  const out = [];
  let buf = [];
  const flush = () => {
    if (buf.length) out.push(`<div style="white-space:pre-wrap">${buf.map(esc).join('\n')}</div>`);
    buf = [];
  };
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      flush();
      out.push(`<div style="font-weight:700;color:#0f172a;margin:12px 0 3px;font-size:${sizes[m[1].length]}">${esc(m[2])}</div>`);
    } else {
      buf.push(line);
    }
  }
  flush();
  return out.join('');
}

function fmtDate(iso) {
  if (!iso) return '-';
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderTagsText(tags) {
  return (tags || []).join(', ');
}

module.exports = { generateVersionReport, buildReportHtml, aggregateStepStatus, statusPill };

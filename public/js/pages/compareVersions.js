/**
 * pages/compareVersions.js - Compare Versions.
 *
 * The second mode of the Compare tab. Where pages/compare.js lines up two
 * verification DEFINITIONS, this lines up two VERSIONS: their name, workflow
 * state and baseline setup, and the verifications each one contains with their
 * titles, tags and type. Every verification also carries a disclosure that opens
 * a read-only preview of the rest of it - description, setups and steps.
 *
 * It exists because a version's scope is inherited wholesale from its
 * predecessor and then drifts - verifications are added, dropped, retagged,
 * converted - and until now the only way to see that drift was to open both
 * version views and read them side by side.
 *
 * Design notes worth knowing before changing anything here:
 *
 *  - THE MODEL IS TRUTH, not the DOM. Every editor writes straight into `_cv`
 *    (cvSetField / cvSetDef), so a structural re-render can rebuild the whole
 *    section from state without losing a keystroke. This is the opposite of
 *    pages/compare.js, which reads its steps back out of the DOM - that screen
 *    reuses a shared step component it does not own, this one owns every field
 *    it renders.
 *
 *  - A SHARED DEFINITION IS RENDERED ONCE. Two versions of the same project link
 *    the very same rows in `tests`, so a verification present on both sides has
 *    ONE title and ONE tag list. Showing two editors for it would be a lie and
 *    the second save would clobber the first, so such a row renders a single
 *    definition block spanning both panes and writes a single PUT /api/tests/:id.
 *    Only when the two sides hold genuinely different definitions (across
 *    projects, or a title-similarity match) does each side get its own editors.
 *
 *  - MEMBERSHIP IS STAGED, never applied on click. Adding or removing a
 *    verification is marked on the row and only written by Save, so the screen
 *    keeps one contract: nothing reaches the server until you press Save. This
 *    matters most for removal - unlinking cascades away that version's
 *    executions, signatures, evidence and drafts (lib/cascade.js).
 *
 *  - ORDER IS NOT CONTENT. A version's verification list is a set, so both sides
 *    are sorted by Test ID before alignment and moves are switched off. There is
 *    deliberately no "Ignore moves" toggle here.
 *
 * Everything writes through endpoints that already exist - the version PUT, the
 * definition PUT, and the version-test link routes - so a save from here is
 * audited exactly like the same edit made from the Edit Version modal or the
 * version view. Nothing that belongs to the LINK rather than to the version or
 * the definition is shown: `configurations` and `assignedTo` exist on the join
 * row but surface nowhere else in the app, so editing them here would have been
 * an effect with no visible cause.
 */

// The version's own editable fields. `status` is a select, the rest are the
// usual auto-growing textareas so they can carry a highlight underlay.
const CV_FIELDS = [
  { key: 'name',         label: 'Version name', single: true },
  { key: 'status',       label: 'Status',       select: true },
  { key: 'defaultSetup', label: 'Default setup', hint: 'opening page of the report' },
];

// Page state, or null when the screen isn't mounted.
let _cv = null;
let _cvRediffTimer = null;

// Every version in the app, for the picker. Frozen versions are KEPT here (a
// Released version is the most interesting thing to compare against), unlike
// the "link to version" pickers which must offer only versions that can grow.
let _cvPickerAll = null;

/** True while this screen owns #page-compare - app.js routes its shortcuts and
 *  its unsaved-work guard by asking. */
function cvIsMounted() { return !!_cv; }

// ── Entry point ───────────────────────────────────────────────────────────────

async function renderVersionCompare(params = {}) {
  const el = document.getElementById('page-compare');
  el.innerHTML = skeletonPage();
  document.querySelectorAll('.page').forEach(p => { p.classList.remove('active'); p.classList.add('hidden'); });
  el.classList.remove('hidden');
  el.classList.add('active');

  _cv = null;
  const leftId = params.leftVersion || '', rightId = params.rightVersion || '';
  if (!leftId || !rightId) return cmpRenderPicker(el, params);
  if (leftId === rightId) {
    el.innerHTML = cmpShellHtml(emptyState('Pick two different versions',
      'A version is always identical to itself - choose a second one to compare it against.',
      { action: { label: 'Choose versions', onclick: `navigate('compare')` } }),
      { title: 'Compare Versions', subtitle: 'Line two versions up side by side, and edit either one in place.' });
    return;
  }

  try {
    await cvLoad(leftId, rightId, { diffsOnly: params.diffs === '1' });
    setPageDetail(`${_cv.left.version.name} ↔ ${_cv.right.version.name}`);
    el.innerHTML = cvPageHtml();
    cvRender();
    cvRediff({ structural: true });
    cvMount();
  } catch (err) {
    _cv = null;
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

/**
 * Read both versions and everything the screen shows about them.
 *
 * `GET /api/tests/version/:id` already carries each link's decorated definition,
 * derived status and execution count - but NOT the definition's own `links`
 * (only the library endpoints build that index), so the full catalogue is read
 * once alongside and joined by id to feed the "In versions" cell.
 */
async function cvLoad(leftId, rightId, opts = {}) {
  const [projects, catalogue, allVersions] = await Promise.all([
    API.projects.list(),
    API.tests.list(),
    cvLoadAllVersions(),
  ]);
  _cvPickerAll = allVersions;      // the picker's cache, filled by the trip we already made
  const projectById = new Map(projects.map(p => [p.id, p]));
  const testsById = new Map(catalogue.map(t => [t.id, t]));

  const load = async (versionId) => {
    // The version detail route resolves by version id alone, but the path still
    // wants a project - and the project is half of the side's identity anyway.
    const stub = allVersions.find(v => v.versionId === versionId);
    if (!stub) throw new Error('Version not found');
    const [version, vtests] = await Promise.all([
      API.projects.getVersion(stub.projectId, versionId),
      API.tests.forVersion(versionId),
    ]);
    return { version: { ...version, projectId: version.projectId || stub.projectId }, vtests };
  };
  const [L, R] = await Promise.all([load(leftId), load(rightId)]);

  const defs = new Map(), defsOrig = new Map();
  for (const { vtests } of [L, R]) {
    for (const vt of vtests) {
      if (!vt.test || defs.has(vt.testDefId)) continue;
      const d = {
        title: vt.test.title || '',
        tags: (vt.test.tags || []).join(', '),
        type: vt.test.type || 'STANDARD',
      };
      defs.set(vt.testDefId, { ...d });
      defsOrig.set(vt.testDefId, { ...d });
    }
  }

  _cv = {
    left:  cvMakeSide('left', 'L', L, projectById),
    right: cvMakeSide('right', 'R', R, projectById),
    defs, defsOrig, testsById,
    align: [],
    // Which definitions have their preview open; carried across a reload so a
    // save doesn't collapse everything the reader had expanded.
    openPreviews: opts.openPreviews || new Set(),
    diffsOnly: opts.diffsOnly ?? _cv?.diffsOnly ?? false,
    cursor: -1,
    total: 0,
  };
}

function cvMakeSide(key, tag, loaded, projectById) {
  const { version, vtests } = loaded;
  const fields = {
    name: version.name || '',
    status: version.status || 'DRAFT',
    defaultSetup: version.defaultSetup || '',
  };
  return {
    key, tag, version,
    projectId: version.projectId,
    projectName: projectById.get(version.projectId)?.name || 'Unknown project',
    // The frozen gate is measured against the SERVER's status, not the editor's:
    // adds are written before the version PUT, so what the server will enforce is
    // the state the version is in right now.
    frozen: isVersionFrozen({ status: version.status }),
    fields,
    origFields: { ...fields },
    items: cvSortItems(vtests.filter(vt => vt.test).map(cvMakeItem)),
    dirty: false,
  };
}

function cvMakeItem(vt) {
  return {
    uid: vt.id,
    vtId: vt.id,
    testDefId: vt.testDefId,
    testId: vt.test.testId || '',
    vtStatus: vt.status || 'NOT_STARTED',
    executionCount: vt.executionCount || 0,
    pendingAdd: false,
    pendingRemove: false,
  };
}

/** A staged addition: a link that does not exist yet, carrying the source's
 *  identity so it aligns opposite the verification it was copied from. */
function cvStagedItem(src) {
  return {
    uid: `new-${src.testDefId}`,
    vtId: null,
    testDefId: src.testDefId,
    testId: src.testId,
    vtStatus: 'NOT_STARTED',
    executionCount: 0,
    pendingAdd: true,
    pendingRemove: false,
  };
}

function cvSortItems(items) {
  return items.sort((a, b) => String(a.testId).localeCompare(String(b.testId), undefined, { numeric: true }));
}

// ── Picker card (rendered into the Compare landing page by compare.js) ────────

function cvPickerCardHtml() {
  return `
    <div class="cmp-picker-card">
      <h3 class="cmp-section-title">Compare versions</h3>
      <p class="text-muted">Line two versions up side by side - their status, baseline setup and the
        verifications they contain. The two may belong to different projects.</p>
      <div class="cmp-picker-grid">
        ${['left', 'right'].map(s => `
          <div class="field-group">
            <label for="cv-pick-${s}">${s === 'left' ? 'Left' : 'Right'}</label>
            <input type="text" class="cmp-pick-filter" id="cv-pick-${s}-filter" placeholder="Filter by project or version…"
                   oninput="cvFilterPicker('${s}')">
            <select id="cv-pick-${s}" size="10" onchange="cvPickerChanged()"></select>
          </div>`).join('')}
      </div>
      <div class="btn-row">
        <button class="btn-primary is-disabled" id="cv-pick-go" onclick="cvPickerGo()">${ICONS.arrowR} Compare</button>
      </div>
    </div>`;
}

async function cvPickerInit(params = {}) {
  try {
    if (!_cvPickerAll) _cvPickerAll = await cvLoadAllVersions();
    if (!document.getElementById('cv-pick-left')) return;   // navigated away mid-load
    cvFilterPicker('left', params.leftVersion);
    cvFilterPicker('right', params.rightVersion);
    cvPickerChanged();
  } catch (err) { toast(err.message, 'error'); }
}

/** Every version in the app, flattened and tagged with its project. */
async function cvLoadAllVersions() {
  const projects = await API.projects.list();
  const lists = await Promise.all(projects.map(p => API.projects.versions(p.id).catch(() => [])));
  const out = [];
  projects.forEach((p, i) => {
    for (const v of lists[i]) {
      out.push({ projectId: p.id, projectName: p.name, versionId: v.id, versionName: v.name, status: v.status });
    }
  });
  return out;
}

function cvFilterPicker(which, preselect) {
  const sel = document.getElementById(`cv-pick-${which}`);
  if (!sel) return;
  const q = (document.getElementById(`cv-pick-${which}-filter`)?.value || '').toLowerCase().trim();
  const keep = _cvPickerAll.filter(v => !q
    || v.projectName.toLowerCase().includes(q)
    || v.versionName.toLowerCase().includes(q));
  const chosen = preselect || sel.value;

  // Grouped by project, so a long list stays readable and the project a version
  // belongs to is never in doubt.
  const byProject = new Map();
  for (const v of keep) {
    if (!byProject.has(v.projectId)) byProject.set(v.projectId, []);
    byProject.get(v.projectId).push(v);
  }
  sel.innerHTML = [...byProject.values()].map(group => `
    <optgroup label="${esc(group[0].projectName)}">
      ${group.map(v => `<option value="${esc(v.versionId)}" ${v.versionId === chosen ? 'selected' : ''}
        >${esc(v.versionName)} · ${esc(badgeLabel(v.status))}</option>`).join('')}
    </optgroup>`).join('') || '<option disabled>No version matches</option>';
  cvPickerChanged();
}

function cvPickerChanged() {
  const l = document.getElementById('cv-pick-left')?.value || '';
  const r = document.getElementById('cv-pick-right')?.value || '';
  const btn = document.getElementById('cv-pick-go');
  if (!btn) return;
  const blocked = !l || !r || l === r;
  btn.classList.toggle('is-disabled', blocked);
  btn.title = !l || !r ? 'Choose a version on each side'
    : l === r ? 'Choose two different versions'
    : 'Compare these two';
}

function cvPickerGo() {
  const leftVersion = document.getElementById('cv-pick-left')?.value || '';
  const rightVersion = document.getElementById('cv-pick-right')?.value || '';
  if (!leftVersion || !rightVersion || leftVersion === rightVersion) {
    toast('Choose two different versions', 'error');
    return;
  }
  navigate('compare', { leftVersion, rightVersion });
}

// ── Page chrome ───────────────────────────────────────────────────────────────

function cvPageHtml() {
  const { left, right } = _cv;
  return `
    <div class="page-header">
      <a class="back-link" href="#/compare" onclick="navigate('compare');return false">${ICONS.arrowL} Compare</a>
      <h1>Compare Versions</h1>
      <p class="subtitle">
        ${esc(left.projectName)} · <span class="bold">${esc(left.origFields.name)}</span>
        <span class="cmp-vs">↔</span>
        ${esc(right.projectName)} · <span class="bold">${esc(right.origFields.name)}</span>
      </p>
    </div>

    <div class="toolbar cmp-toolbar">
      <label class="cmp-toggle">
        <input type="checkbox" id="cmp-diffs-only" ${_cv.diffsOnly ? 'checked' : ''} onchange="cvToggleDiffsOnly(this)">
        Differences only
      </label>
      <div class="cmp-jump">
        <button class="icon-btn" title="Previous difference (Alt+↑)" onclick="cvJump(-1)">${ICONS.chevR}</button>
        <span id="cmp-diff-count" class="text-sm tabular">—</span>
        <button class="icon-btn" title="Next difference (Alt+↓)" onclick="cvJump(1)">${ICONS.chevR}</button>
      </div>
      <div class="ml-auto btn-row">
        <button class="btn-secondary btn-sm" title="Swap the two sides" onclick="cvSwap()">${ICONS.reset} Swap</button>
        <button class="btn-primary" id="cv-save-both" disabled onclick="cvSaveBoth()">Save both</button>
      </div>
    </div>

    <div class="page-body cmp-root ${_cv.diffsOnly ? 'is-diffs-only' : ''}" id="cmp-root">
      <div class="cmp-panehead">
        ${cvPaneHeadHtml(left)}
        <div class="cmp-panehead-gap"></div>
        ${cvPaneHeadHtml(right)}
      </div>

      <section class="cmp-section">
        <h3 class="cmp-section-title">Version</h3>
        <div class="cmp-rows" id="cv-fields"></div>
      </section>

      <section class="cmp-section">
        <h3 class="cmp-section-title">Verifications</h3>
        ${cvScopeNoticeHtml()}
        <div class="cmp-rows" id="cv-tests"></div>
      </section>
    </div>`;
}

/**
 * Identity of one side: its project and version as links to those pages, its
 * workflow state, how much it contains, and its own Save.
 */
function cvPaneHeadHtml(side) {
  const live = side.items.filter(i => !i.pendingRemove).length;
  const base = side.items.filter(i => !i.pendingAdd).length;
  const count = live === base ? `${base} verification${base === 1 ? '' : 's'}`
    : `${base} → ${live} verifications`;
  return `
    <div class="cmp-pane-head" id="cv-head-${side.tag}">
      <div class="cmp-pane-id">
        <button type="button" class="tag link-chip" title="Open ${esc(side.projectName)}"
                onclick="navigate('project-versions',{projectId:'${escJs(side.projectId)}'})">${esc(side.projectName)}</button>
        <span class="text-muted">›</span>
        <button type="button" class="tag link-chip" title="Open ${esc(side.origFields.name)}"
                onclick="navigate('version-detail',{projectId:'${escJs(side.projectId)}',versionId:'${escJs(side.version.id)}'})"
          >${esc(side.origFields.name)}</button>
        ${badge(side.origFields.status)}
        <span class="cmp-dot" id="cv-dot-${side.tag}" title="Unsaved changes"></span>
      </div>
      <div class="cmp-pane-links text-muted text-sm">${esc(count)}</div>
      <div class="btn-row">
        <button class="btn-ghost btn-sm" title="Compare a different version on this side"
                onclick="cvChangeSide('${side.key}')">Change…</button>
        <button class="btn-secondary btn-sm" id="cv-save-${side.tag}" disabled
                onclick="cvSave('${side.key}')">Save ${esc(side.origFields.name)}</button>
      </div>
    </div>`;
}

/** The one-project rule, stated once, when it is about to bite. */
function cvScopeNoticeHtml() {
  const { left, right } = _cv;
  if (left.projectId === right.projectId) return '';
  return `<div class="cmp-notice">These versions belong to different projects. A verification can only be
    linked to versions of <b>one</b> project, so nothing can be moved across - use
    <b>Duplicate into…</b> to create the equivalent verification in the other project.</div>`;
}

function cvMount() {
  const root = document.getElementById('cmp-root');
  // The highlight underlay can only line up with the text when it isn't
  // competing with a caret, so it is hidden while the field has focus - which is
  // also when it is least useful.
  root.addEventListener('focusin', e => e.target.closest?.('.cmp-field')?.classList.add('is-focused'));
  root.addEventListener('focusout', e => {
    e.target.closest?.('.cmp-field')?.classList.remove('is-focused');
    cvRediff({ structural: false });
  });
}

// ── Editing: every input writes the model, never the other way round ──────────

function cvOnEdit() {
  clearTimeout(_cvRediffTimer);
  _cvRediffTimer = setTimeout(() => cvRediff({ structural: false }), 180);
}

// Values are stored exactly as typed; trimming and tag splitting happen where a
// value is compared or sent (cvSnapshot / cvCanonDef / cvPlan), so the model
// never disagrees with what is on screen mid-word.
function cvSetField(key, field, value) {
  _cv[key].fields[field] = value;
  if (field === 'status') cvRefreshStatusBadge(_cv[key]);
  cvOnEdit();
}

function cvSetDef(testDefId, field, value) {
  const d = _cv.defs.get(testDefId);
  if (!d) return;
  d[field] = value;
  cvOnEdit();
}

/** The badge beside the status select is a preview of the chosen state, so it
 *  has to follow the select rather than wait for the next full render. */
function cvRefreshStatusBadge(side) {
  const host = document.getElementById(`cv-badge-${side.tag}`);
  if (host) host.innerHTML = badge(side.fields.status);
}

function cvFieldKey(e, el) { if (e.key === 'Enter' && el.dataset.single) e.preventDefault(); }

// ── Section 1: the version's own fields ───────────────────────────────────────

function cvFieldId(side, key) { return `cv-${side.tag}-${key}`; }

function cvRenderFields() {
  const { left, right } = _cv;

  // A version cannot change project - shown because it is half of each side's
  // identity, and because two versions of different projects behave differently.
  const projectRow = `
    <div class="cmp-row cmp-row-readonly" data-cv-row="project" data-field="__project">
      <div class="cmp-label">Project</div>
      <div class="cmp-cell">${cvProjectChip(left)}</div>
      <div class="cmp-gutter"><span class="cmp-mark"></span></div>
      <div class="cmp-cell">${cvProjectChip(right)}</div>
    </div>`;

  document.getElementById('cv-fields').innerHTML = projectRow + CV_FIELDS.map(f => `
    <div class="cmp-row" data-cv-row="field" data-field="${f.key}">
      <div class="cmp-label">${esc(f.label)}${f.hint ? `<span class="label-hint">${esc(f.hint)}</span>` : ''}</div>
      ${cvFieldCellHtml(left, f)}
      <div class="cmp-gutter">
        <span class="cmp-mark"></span>
        <button class="cmp-arrow" title="Copy to ${esc(right.origFields.name)}" onclick="cvCopyField('left','${f.key}')">${ICONS.arrowR}</button>
        <button class="cmp-arrow" title="Copy to ${esc(left.origFields.name)}" onclick="cvCopyField('right','${f.key}')">${ICONS.arrowL}</button>
      </div>
      ${cvFieldCellHtml(right, f)}
    </div>`).join('');

  for (const f of CV_FIELDS) {
    if (f.select) continue;
    for (const side of [left, right]) autoGrowStep(document.getElementById(cvFieldId(side, f.key)));
  }
}

function cvProjectChip(side) {
  return `<button type="button" class="tag link-chip"
    onclick="navigate('project-versions',{projectId:'${escJs(side.projectId)}'})">${esc(side.projectName)}</button>`;
}

function cvFieldCellHtml(side, f) {
  if (f.select) {
    return `
      <div class="cmp-cell cv-selectcell">
        <select id="${cvFieldId(side, f.key)}" aria-label="Status of ${esc(side.origFields.name)}"
                onchange="cvSetField('${side.key}','${f.key}',this.value)">
          ${Object.entries(VERSION_STATE_LABELS).map(([s, l]) =>
            `<option value="${s}" ${s === side.fields[f.key] ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <span id="cv-badge-${side.tag}">${badge(side.fields[f.key])}</span>
      </div>`;
  }
  return `
    <div class="cmp-cell">
      <div class="cmp-field">
        <div class="cmp-underlay" aria-hidden="true"></div>
        <textarea id="${cvFieldId(side, f.key)}" rows="1" data-single="${f.single ? '1' : ''}"
          aria-label="${esc(f.label)} of ${esc(side.origFields.name)}"
          onkeydown="cvFieldKey(event, this)"
          oninput="cvSetField('${side.key}','${f.key}',this.value); autoGrowStep(this)"
        >${esc(side.fields[f.key])}</textarea>
      </div>
    </div>`;
}

function cvCopyField(from, key) {
  const src = _cv[from], dst = from === 'left' ? _cv.right : _cv.left;
  dst.fields[key] = src.fields[key];
  const el = document.getElementById(cvFieldId(dst, key));
  if (el) {
    el.value = dst.fields[key];
    if (el.tagName === 'TEXTAREA') autoGrowStep(el);
  }
  if (key === 'status') cvRefreshStatusBadge(dst);
  cvRediff({ structural: false });
}

// ── Section 2: the verifications in each version ──────────────────────────────

/**
 * Pair the two lists - see js/testmatch.js, which owns the judgement.
 *
 * A version's verification list is a SET, so this pairs by content and identity
 * and never by position. That distinction is the whole of it: the screen sorts
 * each side by its own Test IDs, two versions number their verifications
 * independently, and an order-sensitive alignment therefore throws away every
 * match that "crosses" another. On the two versions this was first reported
 * against it dropped seventeen of forty identically-titled pairs, reporting each
 * as an unrelated addition plus removal.
 *
 * Titles, tags and type are read out of `_cv.defs` - the live editors - so
 * retitling a verification re-pairs it on the next re-diff. The corroborating
 * fields come off the read-only catalogue.
 */
function cvAlignItems() {
  return tmAlignVerifications(_cv.left.items, _cv.right.items, {
    identityOf: it => it.testDefId,
    defOf: it => _cv.defs.get(it.testDefId),
    testOf: it => _cv.testsById.get(it.testDefId),
  });
}

function cvRenderTests() {
  const rows = _cv.align;
  const host = document.getElementById('cv-tests');
  if (!rows.length) {
    host.innerHTML = `<div class="cmp-notice">Neither version contains any verifications yet.</div>`;
    return;
  }
  host.innerHTML = rows.map((r, k) => cvRowHtml(r, k)).join('');
  host.querySelectorAll('textarea').forEach(autoGrowStep);
}

function cvItemAt(side, index) { return index === null ? null : side.items[index]; }

function cvRowHtml(r, k) {
  const { left, right } = _cv;
  const li = cvItemAt(left, r.li), ri = cvItemAt(right, r.ri);
  const shared = !!li && !!ri && li.testDefId === ri.testDefId;

  // Two genuinely different records deserve the full field-by-field diff, which
  // is the screen this one sits beside.
  const drill = li && ri && !shared
    ? `<button class="btn-ghost btn-sm cv-drill" title="Open the full verification diff"
         onclick="cvDrill(${k})">${ICONS.compare} Compare in detail</button>`
    : '';
  // A pair the matcher JUDGED rather than knew. Two verifications sitting side by
  // side is a claim about them, and where that claim rests on their titles being
  // similar rather than equal the reader is owed the score behind it - it is the
  // difference between "these are the same verification" and "these look like it".
  const pct = Math.round(r.sim * 100);
  const conf = li && ri && r.sim > 0 && r.sim < 1
    ? `<span class="cv-simchip" title="${esc(`Paired because their content is ${pct}% alike - not because they are `
        + 'the same record or carry the same title. Worth checking before you edit either side.')}">≈${pct}%</span>`
    : '';
  // Each side's cell already names its own verification, so the label column
  // carries the Test ID only where it is genuinely ONE value - and otherwise the
  // affordances that belong to the pair rather than to either side.
  const label = `
    <div class="cv-rowlabel">
      ${shared ? `<span class="mono">${esc(li.testId)}</span>` : ''}
      ${conf}
      ${drill}
    </div>`;

  if (shared) {
    return `
      <div class="cmp-row cv-vrow cv-vrow-shared" data-cv-row="test" data-k="${k}">
        <div class="cmp-label">${label}</div>
        <div class="cv-shared">
          <div class="cv-shared-note">${ICONS.link} Shared definition — one record, in both versions. Edits apply to both.</div>
          ${cvDefBlockHtml(li.testDefId)}
        </div>
        <div class="cmp-cell cv-col-l">${cvSideStripHtml(left, li)}</div>
        <div class="cmp-gutter cv-col-g">${cvGutterHtml(k, li, ri, shared)}</div>
        <div class="cmp-cell cv-col-r">${cvSideStripHtml(right, ri)}</div>
      </div>`;
  }

  return `
    <div class="cmp-row cv-vrow" data-cv-row="test" data-k="${k}">
      <div class="cmp-label">${label}</div>
      <div class="cmp-cell">${cvSideCellHtml(left, li)}</div>
      <div class="cmp-gutter">${cvGutterHtml(k, li, ri, shared)}</div>
      <div class="cmp-cell">${cvSideCellHtml(right, ri)}</div>
    </div>`;
}

function cvSideCellHtml(side, item) {
  if (!item) return '<div class="cv-side cv-side-void"><span class="text-muted text-sm">Not in this version</span></div>';
  return `<div class="cv-side ${cvStateClass(item)}">
    ${cvHeadlineHtml(item, true)}
    ${cvDefBlockHtml(item.testDefId)}
    ${cvVersionsCellHtml(item)}
    ${cvPreviewHtml(item.testDefId)}
  </div>`;
}

/** The per-side strip of a shared-definition row: the definition itself is
 *  rendered once above, so this is only what belongs to THIS version's link. The
 *  Test ID is left to the row label, which is where one shared value belongs. */
function cvSideStripHtml(side, item) {
  return `<div class="cv-side ${cvStateClass(item)}">
    ${cvHeadlineHtml(item, false)}
    ${cvVersionsCellHtml(item)}
  </div>`;
}

function cvStateClass(item) {
  return item.pendingAdd ? 'is-pending-add' : item.pendingRemove ? 'is-pending-remove' : '';
}

function cvHeadlineHtml(item, withId) {
  const pill = item.pendingAdd
    ? `<span class="cv-pill cv-pill-add">will be added</span>`
    : item.pendingRemove
      ? `<span class="cv-pill cv-pill-remove">will be removed</span>`
      : '';
  // The verdict this verification carries IN THIS VERSION. Derived from signed
  // executions, so it is context - never editable, and never counted as a
  // difference (two versions differing in results is the normal case).
  const verdict = item.pendingAdd ? '' : badge(item.vtStatus);
  // The disclosure belongs to the definition, so a shared row opens one preview
  // from either side and the two can never disagree about being open.
  const open = _cv.openPreviews.has(item.testDefId);
  return `
    <div class="cv-meta">
      <button class="vd-disclosure ${open ? 'is-open' : ''}" aria-expanded="${open}"
              title="${open ? 'Hide' : 'Show'} this verification's content"
              onclick="cvTogglePreview('${escJs(item.testDefId)}')">${ICONS.chevR}</button>
      ${withId ? `<span class="mono bold">${esc(item.testId)}</span>` : ''}
      ${verdict}${pill}
    </div>`;
}

/**
 * The definition fields - the same record every version linking it shares. Keyed
 * on the definition id, so a row whose two sides are the same record renders
 * exactly one set of editors and saves exactly one PUT.
 */
function cvDefBlockHtml(testDefId) {
  const d = _cv.defs.get(testDefId) || { title: '', tags: '', type: 'STANDARD' };
  return `
    <div class="cv-fields">
      ${cvDefFieldHtml(testDefId, 'title', 'Title', true)}
      ${cvDefFieldHtml(testDefId, 'tags', 'Tags', true, 'comma-separated')}
      <div class="cv-fieldrow">
        <label>Type</label>
        <div class="cv-typecell">
          <span class="tag">${d.type === 'SETUP_TRACKED' ? 'Setup-tracked' : 'Standard'}</span>
          ${d.type === 'SETUP_TRACKED' ? '' :
            `<button class="btn-ghost btn-sm" onclick="cvConvert('${escJs(testDefId)}')">Convert to setup-tracked</button>`}
        </div>
      </div>
    </div>`;
}

function cvDefId(testDefId, field) { return `cv-def-${testDefId}-${field}`; }

function cvDefFieldHtml(testDefId, field, label, single, hint) {
  const d = _cv.defs.get(testDefId) || {};
  return `
    <div class="cv-fieldrow">
      <label for="${cvDefId(testDefId, field)}">${esc(label)}${hint ? `<span class="label-hint">${esc(hint)}</span>` : ''}</label>
      <div class="cmp-field">
        <div class="cmp-underlay" aria-hidden="true"></div>
        <textarea id="${cvDefId(testDefId, field)}" rows="1" data-single="${single ? '1' : ''}"
          aria-label="${esc(label)} of this verification"
          onkeydown="cvFieldKey(event, this)"
          oninput="cvSetDef('${escJs(testDefId)}','${field}',this.value); autoGrowStep(this)"
        >${esc(d[field] || '')}</textarea>
      </div>
    </div>`;
}

/** Where else this verification is used - the definition's own links. */
function cvVersionsCellHtml(item) {
  const test = _cv.testsById.get(item.testDefId);
  return `
    <div class="cv-fields">
      <div class="cv-fieldrow">
        <label>In versions</label>
        <div class="cv-linkscell">${linkedVersionsCell(test?.links || [])}</div>
      </div>
    </div>`;
}

// ── Preview: the verification's content, read-only ────────────────────────────

/**
 * The rest of the verification, behind the row's disclosure - description, the
 * definition's own meta fields, its setups and its steps.
 *
 * Everything here is already in hand: the catalogue read at load time carries
 * each definition's steps and setups, so opening a preview costs no request.
 * It is deliberately read-only - the diff edits what two versions disagree
 * about, and this is the context for judging that, not another editor.
 */
function cvPreviewHtml(testDefId) {
  const open = _cv.openPreviews.has(testDefId);
  return `<div class="cv-preview ${open ? '' : 'hidden'}" id="cv-prev-${testDefId}">
    ${open ? cvPreviewBodyHtml(testDefId) : ''}
  </div>`;
}

function cvPreviewBodyHtml(testDefId) {
  const test = _cv.testsById.get(testDefId);
  if (!test) return '<p class="text-muted text-sm">This verification is no longer in the library.</p>';

  const meta = [
    ['Configuration', test.configuration],
    ['Files', test.files],
    ['Pre conditions', test.preconditions],
    ['Notes', test.notes],
  ].filter(([, v]) => v).map(([k, v]) => `
    <div class="cv-prev-field"><label>${k}</label><div>${esc(v)}</div></div>`).join('');

  const steps = (test.steps || []).map((s, i) => `
    <tr><td class="mono">${s.order || i + 1}</td><td>${esc(s.action)}</td>
        <td class="text-secondary">${esc(s.expectedResult || '-')}</td></tr>`).join('');

  return `
    ${test.description ? `<p class="cv-prev-desc">${esc(test.description)}</p>` : ''}
    ${meta}
    ${test.type === 'SETUP_TRACKED' ? `
      <h4 class="cv-prev-head">Setups <span class="label-hint">what this verification runs against</span></h4>
      ${cvPreviewSetupsHtml(test)}` : ''}
    ${steps ? `
      <h4 class="cv-prev-head">Steps</h4>
      <div class="cv-prev-scroll">
        <table class="steps-table">
          <thead><tr><th>#</th><th>Action</th><th>Expected Result</th></tr></thead>
          <tbody>${steps}</tbody>
        </table>
      </div>` : '<p class="text-muted text-sm">No steps defined.</p>'}`;
}

/**
 * The setups table, DESCRIPTIVE columns only.
 *
 * Deliberately not setupMatrixHtml(): that renders the tracker's **Status** and
 * **Tester Name** columns and a coverage bar above them, and all three come off
 * the definition's own setup rows - which are shared by every version linking it.
 * On a screen whose whole subject is what two versions hold differently, a
 * "9/9 passed" bar sitting inside one side's row reads as that version's result
 * when it is nothing of the kind. Each version's real verdict is the badge on the
 * row above; here we show only what the setup *is*.
 */
function cvPreviewSetupsHtml(test) {
  const cols = test.setupColumns || [], setups = test.setups || [];
  if (!cols.length || !setups.length) return '<p class="text-muted text-sm">No setups defined.</p>';
  const skip = new Set([statusColIndex(cols), testerColIndex(cols)].filter(i => i >= 0));
  const shown = cols.map((c, ci) => ({ c, ci })).filter(({ ci }) => !skip.has(ci));
  if (!shown.length) return '<p class="text-muted text-sm">No descriptive setup columns.</p>';
  return `
    <div class="cv-prev-scroll">
      <table class="steps-table">
        <thead><tr>${shown.map(({ c }) => `<th>${esc(c)}</th>`).join('')}</tr></thead>
        <tbody>${setups.map(s => `<tr>${shown.map(({ c }) =>
          `<td>${esc((s.data && s.data[c]) || '')}</td>`).join('')}</tr>`).join('')}</tbody>
      </table>
    </div>`;
}

/**
 * Open or close a definition's preview. The panel is filled on first open rather
 * than up front - a version with ninety verifications would otherwise render
 * ninety steps tables nobody asked for - and the open set lives on `_cv`, so the
 * state survives a structural re-render.
 */
function cvTogglePreview(testDefId) {
  const open = !_cv.openPreviews.has(testDefId);
  if (open) _cv.openPreviews.add(testDefId); else _cv.openPreviews.delete(testDefId);

  // A shared definition is one record shown on both sides; both panels follow.
  document.querySelectorAll(`[id="cv-prev-${CSS.escape(testDefId)}"]`).forEach(panel => {
    if (open && !panel.innerHTML.trim()) panel.innerHTML = cvPreviewBodyHtml(testDefId);
    panel.classList.toggle('hidden', !open);
  });
  for (const btn of document.querySelectorAll(`#cv-tests .vd-disclosure`)) {
    if (!btn.getAttribute('onclick')?.includes(testDefId)) continue;
    btn.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.title = `${open ? 'Hide' : 'Show'} this verification's content`;
  }
}

/**
 * What can be done to this pair. Copying only makes sense between two DIFFERENT
 * definitions; membership is staged; and across projects the only honest offer
 * is a duplicate, because the server refuses a second project outright.
 */
function cvGutterHtml(k, li, ri, shared) {
  const { left, right } = _cv;
  const parts = [`<span class="cmp-mark"></span>`];

  if (li && ri && !shared) {
    parts.push(`<button class="cmp-arrow" title="Copy title and tags to ${esc(ri.testId)}"
      onclick="cvCopyDef(${k},'left')">${ICONS.arrowR}</button>`);
    parts.push(`<button class="cmp-arrow" title="Copy title and tags to ${esc(li.testId)}"
      onclick="cvCopyDef(${k},'right')">${ICONS.arrowL}</button>`);
  }
  if (li && !ri) parts.push(cvAddArrowHtml(k, 'left', left, right, li));
  if (ri && !li) parts.push(cvAddArrowHtml(k, 'right', right, left, ri));

  for (const [side, item] of [[left, li], [right, ri]]) {
    if (!item) continue;
    if (item.pendingAdd) {
      parts.push(`<button class="cmp-arrow" title="Don't add ${esc(item.testId)} to ${esc(side.origFields.name)}"
        onclick="cvUnstage('${side.key}','${escJs(item.uid)}')">↶</button>`);
    } else if (item.pendingRemove) {
      parts.push(`<button class="cmp-arrow" title="Keep ${esc(item.testId)} in ${esc(side.origFields.name)}"
        onclick="cvUnstage('${side.key}','${escJs(item.uid)}')">↶</button>`);
    } else {
      parts.push(`<button class="cmp-arrow cmp-arrow-del" title="Remove ${esc(item.testId)} from ${esc(side.origFields.name)}"
        onclick="cvStageRemove('${side.key}','${escJs(item.uid)}')">${ICONS.trash}</button>`);
    }
  }
  return parts.join('');
}

function cvAddArrowHtml(k, fromKey, from, to, item) {
  const icon = fromKey === 'left' ? ICONS.arrowR : ICONS.arrowL;
  if (from.projectId !== to.projectId) {
    if (to.frozen) return cvBlockedArrowHtml(icon, `${to.origFields.name} is ${badgeLabel(to.origFields.status)} - its verification scope is closed.`);
    return `<button class="cmp-arrow cv-arrow-dup" title="Duplicate ${esc(item.testId)} into ${esc(to.projectName)} · ${esc(to.origFields.name)}"
      onclick="cvDuplicateInto(${k},'${fromKey}')">${icon}</button>`;
  }
  if (to.frozen) {
    return cvBlockedArrowHtml(icon,
      `${to.origFields.name} is ${badgeLabel(to.origFields.status)} - its verification scope is closed and nothing can be added to it.`);
  }
  return `<button class="cmp-arrow" title="Add ${esc(item.testId)} to ${esc(to.origFields.name)}"
    onclick="cvStageAdd(${k},'${fromKey}')">${icon}</button>`;
}

function cvBlockedArrowHtml(icon, why) {
  return `<span class="cmp-arrow is-blocked" title="${esc(why)}">${icon}</span>`;
}

// ── Row actions ───────────────────────────────────────────────────────────────

function cvCopyDef(k, from) {
  const r = _cv.align[k];
  const li = cvItemAt(_cv.left, r.li), ri = cvItemAt(_cv.right, r.ri);
  if (!li || !ri) return;
  const src = from === 'left' ? li : ri, dst = from === 'left' ? ri : li;
  const s = _cv.defs.get(src.testDefId), d = _cv.defs.get(dst.testDefId);
  if (!s || !d) return;
  d.title = s.title;
  d.tags = s.tags;
  cvRediff({ structural: true });
}

function cvStageAdd(k, fromKey) {
  const r = _cv.align[k];
  const src = cvItemAt(_cv[fromKey], fromKey === 'left' ? r.li : r.ri);
  const dst = fromKey === 'left' ? _cv.right : _cv.left;
  if (!src || dst.frozen) return;
  if (dst.items.some(i => i.testDefId === src.testDefId)) return;
  dst.items = cvSortItems([...dst.items, cvStagedItem(src)]);
  cvRediff({ structural: true });
}

function cvStageRemove(key, uid) {
  const item = _cv[key].items.find(i => i.uid === uid);
  if (!item) return;
  item.pendingRemove = true;
  cvRediff({ structural: true });
}

/** Undo a staged add (drop the row) or a staged removal (clear the flag). */
function cvUnstage(key, uid) {
  const side = _cv[key];
  const item = side.items.find(i => i.uid === uid);
  if (!item) return;
  if (item.pendingAdd) side.items = side.items.filter(i => i !== item);
  else item.pendingRemove = false;
  cvRediff({ structural: true });
}

/**
 * The cross-project escape hatch. A verification belongs to one project, so it
 * cannot be linked into the other version - but its definition can be copied
 * into a new verification there. That is exactly what Duplicate already does, so
 * this opens that form with the target version preselected rather than minting a
 * record behind the user's back.
 */
async function cvDuplicateInto(k, fromKey) {
  const r = _cv.align[k];
  const src = cvItemAt(_cv[fromKey], fromKey === 'left' ? r.li : r.ri);
  const dst = fromKey === 'left' ? _cv.right : _cv.left;
  if (!src || dst.frozen) return;
  if (cvHasUnsavedWork()) {
    toast('Save or discard your changes before duplicating - the screen reloads afterwards', 'error');
    return;
  }
  try {
    const test = await API.tests.get(src.testDefId);   // full definition, incl. steps and setups
    openNewTestModal({
      source: test,
      linkVersion: { projectId: dst.projectId, versionId: dst.version.id },
      onCreated: () => cvReloadAll(),
    });
  } catch (err) { toast(err.message, 'error'); }
}

/** Conversion is a definition-level operation with its own endpoint, so it is
 *  applied at once rather than staged - exactly as on the verification compare. */
async function cvConvert(testDefId) {
  if (cvHasUnsavedWork()) {
    toast('Save or discard your changes before converting a verification', 'error');
    return;
  }
  const def = _cv.defs.get(testDefId) || {};
  const ok = await confirmDialog(`Convert ${def.title || 'this verification'} to setup-tracked?`,
    'It gains a setups table (Test ID, Setup Details, Status, Tester Name). Its fields and steps are unchanged, ' +
    'and every version linking it sees the change.',
    { confirmLabel: 'Convert' });
  if (!ok) return;
  try {
    await API.tests.convert(testDefId, 'SETUP_TRACKED');
    toast('Converted to setup-tracked', 'success');
    await cvReloadAll();
  } catch (err) { toast(err.message, 'error'); }
}

/** Open the verification diff for this pair - two records, so two sides. */
function cvDrill(k) {
  const r = _cv.align[k];
  const li = cvItemAt(_cv.left, r.li), ri = cvItemAt(_cv.right, r.ri);
  if (!li || !ri || li.testDefId === ri.testDefId) return;
  navigate('compare', { left: li.testDefId, right: ri.testDefId });
}

// ── Render / re-diff ──────────────────────────────────────────────────────────

function cvRender() {
  cvRenderFields();
  _cv.align = cvAlignItems();
  cvRenderTests();
}

/**
 * Recompute the diff.
 *   structural  rebuild the rows themselves (pairing may have changed). Only on
 *               copy-across, stage/unstage or convert - never on a keystroke, so
 *               the focused field is never rewritten.
 */
function cvRediff({ structural = false } = {}) {
  if (!_cv) return;
  cvRefreshDirty(_cv.left);
  cvRefreshDirty(_cv.right);
  const both = document.getElementById('cv-save-both');
  if (both) {
    const n = cvChangeCount(['left', 'right']);
    both.disabled = !n;
    both.textContent = n ? `Save both · ${n} change${n === 1 ? '' : 's'}` : 'Save both';
  }
  if (structural) {
    const focus = cvCaptureFocus();
    _cv.align = cvAlignItems();
    cvRenderTests();
    cvRestoreFocus(focus);
  }
  cvDecorate();
}

function cvCaptureFocus() {
  const el = document.activeElement;
  const root = document.getElementById('cmp-root');
  if (!el || !root || !root.contains(el) || !el.id) return null;
  return { id: el.id, sel: el.selectionStart ?? 0 };
}

function cvRestoreFocus(f) {
  if (!f) return;
  const el = document.getElementById(f.id);
  if (!el) return;
  el.focus();
  if (el.setSelectionRange) {
    const at = Math.min(f.sel, el.value.length);
    try { el.setSelectionRange(at, at); } catch { /* selects don't take a range */ }
  }
}

// ── Decoration: kinds, highlights, the difference counter ─────────────────────

/** Everything about one side of a verification row that counts as content. The
 *  verdict is deliberately absent: it is derived, not authored. */
function cvRowText(item) {
  if (!item) return '';
  const d = _cv.defs.get(item.testDefId) || {};
  return [d.title || '', d.tags || '', d.type || 'STANDARD'].join('\n');
}

function cvDecorate() {
  let n = 0;

  // Project - read-only, but a genuine difference when the two versions come
  // from different projects.
  const projRow = document.querySelector('#cv-fields .cmp-row[data-field="__project"]');
  if (projRow) n += cmpMarkRow(projRow, _cv.left.projectId === _cv.right.projectId ? 'same' : 'changed', n);

  for (const f of CV_FIELDS) {
    const row = document.querySelector(`#cv-fields .cmp-row[data-field="${f.key}"]`);
    if (!row) continue;
    const l = _cv.left.fields[f.key], r = _cv.right.fields[f.key];
    const same = diffNorm(l) === diffNorm(r);
    n += cmpMarkRow(row, same ? 'same' : 'changed', n);
    if (f.select) continue;
    const ops = same ? null : diffWordOps(l, r);
    cmpPaintUnderlay(document.getElementById(cvFieldId(_cv.left, f.key)), ops, 'left');
    cmpPaintUnderlay(document.getElementById(cvFieldId(_cv.right, f.key)), ops, 'right');
  }

  _cv.align.forEach((r, k) => {
    const row = document.querySelector(`#cv-tests .cmp-row[data-k="${k}"]`);
    if (!row) return;
    const li = cvItemAt(_cv.left, r.li), ri = cvItemAt(_cv.right, r.ri);
    const kind = !li ? 'added' : !ri ? 'removed'
      : diffKey(cvRowText(li)) === diffKey(cvRowText(ri)) ? 'same' : 'changed';
    n += cmpMarkRow(row, kind, n);

    // A shared definition has ONE editor per field - there are no two values to
    // highlight against each other.
    const shared = li && ri && li.testDefId === ri.testDefId;
    if (li && ri && !shared) {
      for (const field of ['title', 'tags']) {
        const a = (_cv.defs.get(li.testDefId) || {})[field] || '';
        const b = (_cv.defs.get(ri.testDefId) || {})[field] || '';
        const ops = diffNorm(a) === diffNorm(b) ? null : diffWordOps(a, b);
        cmpPaintUnderlay(document.getElementById(cvDefId(li.testDefId, field)), ops, 'left');
        cmpPaintUnderlay(document.getElementById(cvDefId(ri.testDefId, field)), ops, 'right');
      }
    }
  });

  _cv.total = n;
  const counter = document.getElementById('cmp-diff-count');
  if (counter) {
    counter.textContent = !n ? 'No differences'
      : `${_cv.cursor >= 0 ? `${_cv.cursor + 1}/` : ''}${n} difference${n === 1 ? '' : 's'}`;
  }
}

// ── Dirty state ───────────────────────────────────────────────────────────────

/** Everything a save of this side would write, canonically. */
function cvSnapshot(side) {
  const defIds = [...new Set(side.items.filter(i => !i.pendingRemove).map(i => i.testDefId))].sort();
  return {
    fields: { ...side.fields, name: (side.fields.name || '').trim() },
    defs: defIds.map(id => [id, cvCanonDef(_cv.defs.get(id))]),
    adds: side.items.filter(i => i.pendingAdd).map(i => i.testDefId).sort(),
    removes: side.items.filter(i => i.pendingRemove && i.vtId).map(i => i.vtId).sort(),
  };
}

function cvOrigSnapshot(side) {
  const defIds = [...new Set(side.items.filter(i => !i.pendingAdd).map(i => i.testDefId))].sort();
  return {
    fields: { ...side.origFields, name: (side.origFields.name || '').trim() },
    defs: defIds.map(id => [id, cvCanonDef(_cv.defsOrig.get(id))]),
    adds: [],
    removes: [],
  };
}

function cvCanonDef(d) {
  if (!d) return null;
  return [(d.title || '').trim(), cvCanonTags(d.tags), d.type || 'STANDARD'];
}

/** Tags compare as the list they become, so " a , b " and "a, b" are one value. */
function cvCanonTags(raw) {
  return String(raw ?? '').split(',').map(t => t.trim()).filter(Boolean).join(',');
}

function cvRefreshDirty(side) {
  side.dirty = JSON.stringify(cvSnapshot(side)) !== JSON.stringify(cvOrigSnapshot(side));
  const btn = document.getElementById(`cv-save-${side.tag}`);
  if (btn) btn.disabled = !side.dirty;
  document.getElementById(`cv-dot-${side.tag}`)?.classList.toggle('on', side.dirty);
}

/** How many individual writes a save of these sides would make - the number on
 *  the Save both button, so it promises exactly what it does. */
function cvChangeCount(keys) {
  const plan = cvPlan(keys);
  return plan.defs.length + plan.removes.length + plan.adds.length + plan.versions.length;
}

function cvHasUnsavedWork() { return !!_cv && (_cv.left.dirty || _cv.right.dirty); }

function cvDirtySummary() {
  const names = ['left', 'right'].filter(k => _cv[k].dirty).map(k => _cv[k].origFields.name);
  return names.length === 2
    ? `${names[0]} and ${names[1]} both have unsaved changes.`
    : `${names[0]} has unsaved changes.`;
}

function cvDiscard() {
  _cv = null;
  clearTimeout(_cvRediffTimer);
}

// ── Reading aids ──────────────────────────────────────────────────────────────

function cvToggleDiffsOnly(cb) {
  _cv.diffsOnly = cb.checked;
  document.getElementById('cmp-root').classList.toggle('is-diffs-only', cb.checked);
  syncUrlParams(cvUrlParams());
}

/** The jump logic is identical to the verification screen's, so it is that
 *  function driven by this screen's state rather than a second copy. */
function cvJump(dir) { cmpJump(dir, _cv); }

function cvUrlParams() {
  const p = { leftVersion: _cv.left.version.id, rightVersion: _cv.right.version.id };
  if (_cv.diffsOnly) p.diffs = '1';
  return p;
}

function cvSwap() {
  navigate('compare', { ...cvUrlParams(), leftVersion: _cv.right.version.id, rightVersion: _cv.left.version.id });
}

function cvChangeSide(key) {
  const keep = key === 'left' ? _cv.right.version.id : _cv.left.version.id;
  navigate('compare', key === 'left' ? { rightVersion: keep } : { leftVersion: keep });
}

// ── Saving ────────────────────────────────────────────────────────────────────

/**
 * Everything a save of these sides would write, as a list of concrete calls.
 *
 * Definitions are collected across BOTH named sides and deduped by id, because a
 * verification present in both versions is one record: writing it twice would
 * produce two audit entries for one edit.
 */
function cvPlan(keys) {
  const plan = { defs: [], removes: [], adds: [], versions: [] };
  if (!_cv) return plan;

  const seenDef = new Set();
  for (const key of keys) {
    const side = _cv[key];
    for (const item of side.items) {
      if (item.pendingRemove || seenDef.has(item.testDefId)) continue;
      seenDef.add(item.testDefId);
      const now = _cv.defs.get(item.testDefId), was = _cv.defsOrig.get(item.testDefId);
      if (!now || !was) continue;
      if (JSON.stringify(cvCanonDef(now)) === JSON.stringify(cvCanonDef(was))) continue;
      plan.defs.push({
        testDefId: item.testDefId,
        testId: item.testId,
        payload: {
          title: (now.title || '').trim(),
          tags: cvCanonTags(now.tags).split(',').filter(Boolean),
        },
      });
    }
  }

  for (const key of keys) {
    const side = _cv[key];
    for (const item of side.items) {
      if (item.pendingRemove && item.vtId) plan.removes.push({ side, item });
      if (item.pendingAdd) plan.adds.push({ side, item });
    }
    const f = { ...side.fields, name: (side.fields.name || '').trim() };
    if (JSON.stringify(f) !== JSON.stringify({ ...side.origFields, name: (side.origFields.name || '').trim() })) {
      plan.versions.push({ side, payload: f });
    }
  }
  return plan;
}

/**
 * Everything this save would do that cannot be undone, or that reaches beyond
 * the versions on screen - named before it happens, the way the verification
 * compare names a steps reset.
 */
function cvImpact(plan) {
  const lines = [], notes = [];

  for (const { side, item } of plan.removes) {
    const runs = item.executionCount
      ? `deletes its ${item.executionCount} recorded execution${item.executionCount === 1 ? '' : 's'}, ` +
        'their signatures and evidence'
      : 'discards any in-progress draft recorded against it there';
    lines.push(`Removing ${item.testId} from ${side.origFields.name} ${runs}. This cannot be undone.`);
  }

  for (const d of plan.defs) {
    const links = (_cv.testsById.get(d.testDefId)?.links || [])
      .filter(l => l.versionId !== _cv.left.version.id && l.versionId !== _cv.right.version.id);
    if (!links.length) continue;
    const where = links.map(l => `${l.projectName} · ${l.versionName}`).join(', ');
    notes.push(`${d.testId} is one shared definition: its new title and tags also apply in ${where}. ` +
      'Titles and tags do not reset recorded runs.');
  }

  for (const { side, payload } of plan.versions) {
    if (payload.status !== side.origFields.status && isVersionFrozen({ status: payload.status })) {
      lines.push(`Setting ${side.origFields.name} to ${badgeLabel(payload.status)} closes its verification scope: ` +
        'nothing can be added to it afterwards.');
    }
  }
  return { lines, notes };
}

function cvSave(key) { return cvRunSave([key]); }
function cvSaveBoth() {
  const dirty = ['left', 'right'].filter(k => _cv[k].dirty);
  return cvRunSave(dirty.length ? dirty : ['left', 'right']);
}

/**
 * Write the plan.
 *
 * The order is deliberate: additions go in BEFORE the version PUT, so a save
 * that both adds a verification and moves the version to Released does not have
 * its own additions refused by the freeze it is about to apply.
 */
async function cvRunSave(keys) {
  const plan = cvPlan(keys);
  const total = plan.defs.length + plan.removes.length + plan.adds.length + plan.versions.length;
  if (!total) return;

  const { lines, notes } = cvImpact(plan);
  if (lines.length) {
    const losesRuns = plan.removes.some(r => r.item.executionCount > 0);
    const ok = await confirmDialog(
      losesRuns ? 'This save deletes recorded runs'
        : plan.removes.length ? 'This save removes verifications from a version'
        : 'This save closes a version',
      lines.join(' '),
      { note: notes.join(' '), confirmLabel: 'Save', danger: !!plan.removes.length });
    if (!ok) return;
  } else if (notes.length) {
    const ok = await confirmDialog('This edit reaches other versions', notes.join(' '),
      { confirmLabel: 'Save' });
    if (!ok) return;
  }

  const savedDefIds = new Set(), savedSides = new Set();
  let wrote = 0;
  try {
    for (const d of plan.defs) {
      await API.tests.update(d.testDefId, d.payload);
      savedDefIds.add(d.testDefId);
      wrote++;
    }
    for (const r of plan.removes) {
      await API.tests.removeFromVersion(r.side.version.id, r.item.vtId);
      wrote++;
    }
    for (const a of plan.adds) {
      await API.tests.addToVersion(a.side.version.id, { testDefId: a.item.testDefId });
      wrote++;
    }
    for (const v of plan.versions) {
      await API.projects.updateVersion(v.side.projectId, v.side.version.id, v.payload);
      wrote++;
    }
    for (const key of keys) savedSides.add(key);
    toast(`Saved · ${wrote} change${wrote === 1 ? '' : 's'}`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
  // Reload either way: after a partial failure the screen must show what the
  // server actually holds, not what was asked for.
  await cvReloadAll({ defIds: savedDefIds, sides: savedSides });
}

/**
 * Re-read both versions, then put back whatever this save did not write.
 *
 * Both sides are re-read rather than just the saved one because a shared
 * definition belongs to both: saving it from the left changes what the right
 * shows. Edits that were NOT part of the save are replayed on top so nothing a
 * user typed is lost to someone else's Save button.
 */
async function cvReloadAll({ defIds = new Set(), sides = new Set() } = {}) {
  if (!_cv) return;
  const keep = {
    defs: new Map([..._cv.defs].map(([id, d]) => [id, { ...d }])),
    left: cvKeepOf(_cv.left),
    right: cvKeepOf(_cv.right),
    diffsOnly: _cv.diffsOnly,
    openPreviews: new Set(_cv.openPreviews),
  };
  const leftId = _cv.left.version.id, rightId = _cv.right.version.id;

  try {
    await cvLoad(leftId, rightId, { diffsOnly: keep.diffsOnly, openPreviews: keep.openPreviews });
  } catch (err) {
    toast(err.message, 'error');
    return;
  }

  // Definitions the save did not write keep their pending edit.
  for (const [id, was] of keep.defs) {
    if (defIds.has(id)) continue;
    const fresh = _cv.defs.get(id);
    if (fresh) Object.assign(fresh, { title: was.title, tags: was.tags });
  }
  for (const key of ['left', 'right']) {
    if (!sides.has(key)) cvApplyKeep(_cv[key], keep[key]);
  }

  const el = document.getElementById('page-compare');
  el.innerHTML = cvPageHtml();
  cvRender();
  cvRediff({ structural: true });
  cvMount();
}

/** One side's unsaved edits, in a form that survives a reload. */
function cvKeepOf(side) {
  return {
    fields: { ...side.fields },
    origFields: { ...side.origFields },
    removes: side.items.filter(i => i.pendingRemove && i.vtId).map(i => i.vtId),
    adds: side.items.filter(i => i.pendingAdd).map(i => ({ testDefId: i.testDefId, testId: i.testId })),
  };
}

function cvApplyKeep(side, keep) {
  for (const f of Object.keys(side.fields)) {
    if (keep.fields[f] !== keep.origFields[f]) side.fields[f] = keep.fields[f];
  }
  for (const item of side.items) {
    if (keep.removes.includes(item.vtId)) item.pendingRemove = true;
  }
  // A staged add that the server now holds (someone saved it) is no longer
  // pending; the rest are re-staged.
  for (const add of keep.adds) {
    if (side.items.some(i => i.testDefId === add.testDefId)) continue;
    side.items.push(cvStagedItem(add));
  }
  side.items = cvSortItems(side.items);
}

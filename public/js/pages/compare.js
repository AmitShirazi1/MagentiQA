/**
 * pages/compare.js - Compare Verifications.
 *
 * Two verification definitions side by side, differences emphasised, both sides
 * editable in place. The catalogue grows by Duplicate and by re-import, so
 * near-identical verifications accumulate; this screen is where the divergence
 * between two of them is found and resolved without opening two Edit modals.
 *
 * Design notes worth knowing before changing anything here:
 *
 *  - ALIGNMENT IS DERIVED, NOT AUTHORED. textdiff.js pairs steps and setups by
 *    content, so the two panes are always index-for-index: aligned row k on the
 *    left faces aligned row k on the right, padded with placeholder rows where a
 *    side has no counterpart. That is why scrolling stays in sync with no
 *    scroll-event plumbing - the alignment is structural.
 *
 *  - THE DOM IS TRUTH for fields and steps; the shared setups model
 *    (setupModelFor, in pages/tests.js) is truth for setups. Both match the
 *    component being reused, so there is no second copy of the text to fall out
 *    of step with the editors.
 *
 *  - TWO UPDATE TIERS. Typing only ever re-runs `decoration` (row classes,
 *    badges, highlight underlays, the difference counter); the row STRUCTURE is
 *    rebuilt only when something structural happens (copy across, add/remove,
 *    reorder, convert). The focused textarea is never rewritten, so the caret is
 *    never stolen mid-word.
 *
 *  - SAVING IS DESTRUCTIVE and this screen must say so before it happens. See
 *    cmpSave(): a steps change wipes recorded runs in every non-frozen version,
 *    and a setup whose Test ID disappears loses its runs silently. Both are
 *    predicted client-side by mirroring the server's own rules.
 *
 * Everything writes through the existing PUT /api/tests/:id - there is no
 * compare-specific endpoint, and a save from here is audited exactly like a save
 * from the Edit modal.
 */

// The definition fields this screen edits. Deliberately the same eight the Edit
// modal exposes, so Compare can never write a field the normal editor cannot.
// `objective` and `setup` exist on the record but have no editor anywhere; the
// PUT is a partial merge for scalars, so omitting them is what preserves them.
const CMP_FIELDS = [
  { key: 'title',         label: 'Title',          single: true },
  { key: 'path',          label: 'Path',           single: true },
  { key: 'tags',          label: 'Tags',           single: true, hint: 'comma-separated' },
  { key: 'configuration', label: 'Configuration' },
  { key: 'files',         label: 'Files' },
  { key: 'description',   label: 'Description' },
  { key: 'preconditions', label: 'Pre conditions' },
  { key: 'notes',         label: 'Notes' },
];

const CMP_KIND_GLYPH = { same: '=', changed: '≈', added: '+', removed: '−', moved: '↕' };
const CMP_KIND_TITLE = {
  same: 'Identical', changed: 'Differs', added: 'Only on the right',
  removed: 'Only on the left', moved: 'Same content, different position',
};

// Page state, or null when the screen isn't mounted.
let _cmp = null;
let _cmpRediffTimer = null;
let _cmpHeightFrame = null;

// ── Entry point ───────────────────────────────────────────────────────────────

async function renderCompare(params = {}) {
  // The Compare tab has two modes and one route; which one is asked for is
  // carried by the parameter names, so a bookmarked comparison of either kind
  // reopens as itself. See pages/compareVersions.js.
  if (params.leftVersion || params.rightVersion) return renderVersionCompare(params);

  const el = document.getElementById('page-compare');
  el.innerHTML = skeletonPage();
  document.querySelectorAll('.page').forEach(p => { p.classList.remove('active'); p.classList.add('hidden'); });
  el.classList.remove('hidden');
  el.classList.add('active');

  _cmp = null;
  const leftId = params.left || '', rightId = params.right || '';

  // No pair chosen yet (or reached from the sidebar): offer the two pickers.
  if (!leftId || !rightId) return cmpRenderPicker(el, params);
  if (leftId === rightId) {
    el.innerHTML = cmpShellHtml(emptyState('Pick two different verifications',
      'A verification is always identical to itself - choose a second one to compare it against.',
      { action: { label: 'Choose verifications', onclick: `navigate('compare')` } }),
      { title: 'Compare Verifications', subtitle: 'Line two verifications up side by side, and edit either one in place.' });
    return;
  }

  try {
    const [left, right] = await Promise.all([API.tests.get(leftId), API.tests.get(rightId)]);
    _cmp = {
      left:  cmpMakeSide('left', 'L', left),
      right: cmpMakeSide('right', 'R', right),
      align: { steps: [], setupSlots: [], setupRows: [] },
      diffsOnly: params.diffs === '1',
      pairMoves: params.moves !== '0',
      cursor: -1,
    };
    setPageDetail(`${left.testId} ↔ ${right.testId}`);
    el.innerHTML = cmpPageHtml();
    cmpMount();
  } catch (err) {
    el.innerHTML = `<div class="page-body"><div class="form-error">${ICONS.alert} ${esc(err.message)}</div></div>`;
  }
}

/** Freeze the server's version of a side, so dirty state and the save payload
 *  can both be measured against it. */
function cmpMakeSide(key, tag, test) {
  const side = {
    key, tag, test,
    id: test.id,
    testId: test.testId,
    tracked: (test.type || 'STANDARD') === 'SETUP_TRACKED',
    links: test.links || [],
    stepsCid: `cmp-steps-${tag}`,
    setupEd:  `cmp-setup-${tag}`,
    dirty: false,
  };
  side.orig = {
    fields: cmpFieldsOf(test),
    steps: (test.steps || []).map(s => ({ action: s.action || '', expectedResult: s.expectedResult || '' })),
    setup: side.tracked
      ? { columns: [...(test.setupColumns || [])], setups: (test.setups || []).map(s => ({ ...s })) }
      : null,
  };
  side.digest = cmpDigest(side.orig);
  return side;
}

/** The eight editable fields as plain strings, tags flattened to their input form. */
function cmpFieldsOf(test) {
  return {
    title:         test.title || '',
    path:          test.path || '',
    tags:          (test.tags || []).join(', '),
    configuration: test.configuration || test.configurations || '',
    files:         test.files || '',
    description:   test.description || '',
    preconditions: test.preconditions || '',
    notes:         test.notes || '',
  };
}

// ── Picker (nothing chosen yet) ───────────────────────────────────────────────
// Both modes are offered here, side by side, because "compare" is one question
// asked at two levels - which two verifications, or which two versions.

let _cmpPickerAll = null;

async function cmpRenderPicker(el, params) {
  el.innerHTML = cmpShellHtml(`
    <div class="cmp-picker cmp-picker-cards">
      <div class="cmp-picker-card">
        <h3 class="cmp-section-title">Compare verifications</h3>
        <p class="text-muted">Choose two verifications. Their fields, steps and setups are lined up
          side by side, and you can edit either one from that screen.</p>
        <div class="cmp-picker-grid">
          ${['left', 'right'].map(s => `
            <div class="field-group">
              <label for="cmp-pick-${s}">${s === 'left' ? 'Left' : 'Right'}</label>
              <input type="text" class="cmp-pick-filter" id="cmp-pick-${s}-filter" placeholder="Filter by ID, title or tag…"
                     oninput="cmpFilterPicker('${s}')">
              <select id="cmp-pick-${s}" size="10" onchange="cmpPickerChanged()"></select>
            </div>`).join('')}
        </div>
        <div class="btn-row">
          <button class="btn-primary is-disabled" id="cmp-pick-go" onclick="cmpPickerGo()">${ICONS.arrowR} Compare</button>
        </div>
      </div>
      ${cvPickerCardHtml()}
    </div>`);
  cvPickerInit(params);
  try {
    if (!_cmpPickerAll) _cmpPickerAll = await API.tests.list();
    if (!document.getElementById('cmp-pick-left')) return;   // navigated away mid-load
    cmpFilterPicker('left', params.left);
    cmpFilterPicker('right', params.right);
    cmpPickerChanged();
  } catch (err) { toast(err.message, 'error'); }
}

function cmpFilterPicker(which, preselect) {
  const sel = document.getElementById(`cmp-pick-${which}`);
  if (!sel) return;
  const q = (document.getElementById(`cmp-pick-${which}-filter`)?.value || '').toLowerCase().trim();
  const keep = _cmpPickerAll.filter(t => !q
    || (t.testId || '').toLowerCase().includes(q)
    || (t.title || '').toLowerCase().includes(q)
    || (t.tags || []).some(tag => tag.toLowerCase().includes(q)));
  const chosen = preselect || sel.value;
  sel.innerHTML = keep.map(t =>
    `<option value="${esc(t.id)}" ${t.id === chosen ? 'selected' : ''}>${esc(t.testId)} · ${esc(t.title)}</option>`).join('')
    || '<option disabled>No verification matches</option>';
  cmpPickerChanged();
}

function cmpPickerChanged() {
  const l = document.getElementById('cmp-pick-left')?.value || '';
  const r = document.getElementById('cmp-pick-right')?.value || '';
  const btn = document.getElementById('cmp-pick-go');
  if (!btn) return;
  const blocked = !l || !r || l === r;
  btn.classList.toggle('is-disabled', blocked);
  btn.title = !l || !r ? 'Choose a verification on each side'
    : l === r ? 'Choose two different verifications'
    : 'Compare these two';
}

function cmpPickerGo() {
  const left = document.getElementById('cmp-pick-left')?.value || '';
  const right = document.getElementById('cmp-pick-right')?.value || '';
  if (!left || !right || left === right) { toast('Choose two different verifications', 'error'); return; }
  navigate('compare', { left, right });
}

// ── Page chrome ───────────────────────────────────────────────────────────────

/** The page frame both modes share when there is no diff to show yet - the
 *  picker, and the "you chose the same thing twice" states. */
function cmpShellHtml(body, opts = {}) {
  return `
    <div class="page-header">
      <a class="back-link" href="#/tests" onclick="navigate('tests');return false">${ICONS.arrowL} Verifications</a>
      <h1>${esc(opts.title || 'Compare')}</h1>
      <p class="subtitle">${esc(opts.subtitle
        || 'Line two verifications, or two versions, up side by side - and edit either one in place.')}</p>
    </div>
    <div class="page-body">${body}</div>`;
}

function cmpPageHtml() {
  const { left, right } = _cmp;
  return `
    <div class="page-header">
      <a class="back-link" href="#/tests" onclick="navigate('tests');return false">${ICONS.arrowL} Verifications</a>
      <h1>Compare Verifications</h1>
      <p class="subtitle">
        <span class="mono">${esc(left.testId)}</span> ${esc(left.orig.fields.title)}
        <span class="cmp-vs">↔</span>
        <span class="mono">${esc(right.testId)}</span> ${esc(right.orig.fields.title)}
      </p>
    </div>

    <div class="toolbar cmp-toolbar">
      <label class="cmp-toggle">
        <input type="checkbox" id="cmp-diffs-only" ${_cmp.diffsOnly ? 'checked' : ''} onchange="cmpToggleDiffsOnly(this)">
        Differences only
      </label>
      <label class="cmp-toggle" title="Treat a reordered step as a deletion plus an addition instead of one moved row">
        <input type="checkbox" id="cmp-ignore-moves" ${_cmp.pairMoves ? '' : 'checked'} onchange="cmpToggleMoves(this)">
        Ignore moves
      </label>
      <div class="cmp-jump">
        <button class="icon-btn" title="Previous difference (Alt+↑)" onclick="cmpJump(-1)">${ICONS.chevR}</button>
        <span id="cmp-diff-count" class="text-sm tabular">—</span>
        <button class="icon-btn" title="Next difference (Alt+↓)" onclick="cmpJump(1)">${ICONS.chevR}</button>
      </div>
      <div class="ml-auto btn-row">
        <button class="btn-secondary btn-sm" title="Swap the two sides" onclick="cmpSwap()">${ICONS.reset} Swap</button>
        <button class="btn-primary" id="cmp-save-both" disabled onclick="cmpSaveBoth()">Save both</button>
      </div>
    </div>

    <div class="page-body cmp-root ${_cmp.diffsOnly ? 'is-diffs-only' : ''}" id="cmp-root">
      <div class="cmp-panehead">
        ${cmpPaneHeadHtml(left)}
        <div class="cmp-panehead-gap"></div>
        ${cmpPaneHeadHtml(right)}
      </div>

      <section class="cmp-section">
        <h3 class="cmp-section-title">Fields</h3>
        <div class="cmp-rows" id="cmp-fields"></div>
      </section>

      <section class="cmp-section">
        <h3 class="cmp-section-title">Steps</h3>
        <div class="cmp-steps" id="cmp-steps">
          <div class="cmp-pane" id="cmp-steps-L"></div>
          <div class="cmp-pane" id="cmp-steps-R"></div>
        </div>
        <div class="cmp-steps-add">
          <button class="btn-ghost btn-sm" onclick="cmpAddStep('left')">${ICONS.plus} Step on ${esc(left.testId)}</button>
          <button class="btn-ghost btn-sm" onclick="cmpAddStep('right')">${ICONS.plus} Step on ${esc(right.testId)}</button>
        </div>
        <p class="setup-editor-hint"><kbd>Enter</kbd> new step · <kbd>Shift</kbd><kbd>Enter</kbd> line break ·
          drag the grip to reorder within one side</p>
      </section>

      <section class="cmp-section" id="cmp-setups-section"></section>
    </div>`;
}

function cmpPaneHeadHtml(side) {
  const other = side.key === 'left' ? _cmp.right : _cmp.left;
  return `
    <div class="cmp-pane-head" id="cmp-head-${side.tag}">
      <div class="cmp-pane-id">
        <span class="mono bold">${esc(side.testId)}</span>
        <span class="tag">${side.tracked ? 'Setup-tracked' : 'Standard'}</span>
        <span class="cmp-dot" id="cmp-dot-${side.tag}" title="Unsaved changes"></span>
      </div>
      <div class="cmp-pane-links">${linkedVersionsCell(side.links)}</div>
      <div class="btn-row">
        <button class="btn-ghost btn-sm" title="Compare a different verification on this side"
                onclick="cmpChangeSide('${side.key}')">Change…</button>
        <button class="btn-secondary btn-sm" id="cmp-save-${side.tag}" disabled
                onclick="cmpSave('${side.key}')">Save ${esc(side.testId)}</button>
      </div>
      <p class="cmp-pane-note text-muted text-sm">${other.id === side.id ? '' : ''}</p>
    </div>`;
}

// ── Mount: build every section, then wire the listeners ───────────────────────

function cmpMount() {
  cmpRenderFields();
  cmpSeedSteps();
  cmpRenderSetupsSection();
  cmpRediff({ structural: true });

  const root = document.getElementById('cmp-root');
  // One delegated listener per screen rather than handlers on every field: the
  // reused step rows and setup cells already carry their own oninput, and both
  // events bubble.
  root.addEventListener('input', cmpOnEdit);
  root.addEventListener('change', cmpOnEdit);
  // The highlight underlay sits behind the text and can only be pixel-perfect
  // when it isn't competing with a caret, so it is hidden while the field has
  // focus - which is also when it is least useful.
  root.addEventListener('focusin', e => e.target.closest?.('.cmp-field')?.classList.add('is-focused'));
  root.addEventListener('focusout', e => {
    e.target.closest?.('.cmp-field')?.classList.remove('is-focused');
    cmpRediff({ structural: false });
  });
  // A drag ends with the row already reparented by stepDragOver, so the panes
  // must be re-aligned around its new position.
  root.addEventListener('dragend', () => cmpRediff({ structural: true }));
  // A step row's Remove button comes from stepRowHTML and drops the row inline,
  // firing nothing this screen listens for - so catch the click and re-align
  // once its own handler has run, or the two panes drift apart by a row.
  root.addEventListener('click', e => {
    if (e.target.closest?.('.step-edit-row .icon-btn')) setTimeout(() => cmpRediff({ structural: true }), 0);
  });
  // A capped setup cell scrolls internally; its highlight underlay has to scroll
  // with it or the marks drift off the words. Scroll doesn't bubble, so capture.
  root.addEventListener('scroll', e => {
    const ta = e.target;
    if (!ta.classList?.contains('setup-cell-area')) return;
    const under = ta.parentElement?.querySelector('.cmp-underlay');
    if (under) under.scrollTop = ta.scrollTop;
  }, true);
  window.addEventListener('resize', cmpQueueHeights);
}

function cmpOnEdit() {
  clearTimeout(_cmpRediffTimer);
  _cmpRediffTimer = setTimeout(() => cmpRediff({ structural: false }), 180);
}

// ── Fields ────────────────────────────────────────────────────────────────────

function cmpFieldId(side, key) { return `cmp-${side.tag}-${key}`; }

function cmpRenderFields() {
  const { left, right } = _cmp;
  const typeRow = left.tracked === right.tracked ? '' : `
    <div class="cmp-row cmp-row-readonly" data-section="fields" data-field="__type">
      <div class="cmp-label">Type</div>
      <div class="cmp-cell">${badge(left.tracked ? 'setup_tracked' : 'standard')}
        ${left.tracked ? '' : `<button class="btn-ghost btn-sm" onclick="cmpConvert('left')">Convert to setup-tracked</button>`}</div>
      <div class="cmp-gutter"><span class="cmp-mark cmp-mark-changed" title="${CMP_KIND_TITLE.changed}">${CMP_KIND_GLYPH.changed}</span></div>
      <div class="cmp-cell">${badge(right.tracked ? 'setup_tracked' : 'standard')}
        ${right.tracked ? '' : `<button class="btn-ghost btn-sm" onclick="cmpConvert('right')">Convert to setup-tracked</button>`}</div>
    </div>`;

  document.getElementById('cmp-fields').innerHTML = typeRow + CMP_FIELDS.map(f => `
    <div class="cmp-row" data-section="fields" data-field="${f.key}">
      <div class="cmp-label">${esc(f.label)}${f.hint ? `<span class="label-hint">${esc(f.hint)}</span>` : ''}</div>
      ${cmpFieldCellHtml(_cmp.left, f)}
      <div class="cmp-gutter">
        <span class="cmp-mark"></span>
        <button class="cmp-arrow" title="Copy to ${esc(_cmp.right.testId)}" onclick="cmpCopyField('left','${f.key}')">${ICONS.arrowR}</button>
        <button class="cmp-arrow" title="Copy to ${esc(_cmp.left.testId)}" onclick="cmpCopyField('right','${f.key}')">${ICONS.arrowL}</button>
      </div>
      ${cmpFieldCellHtml(_cmp.right, f)}
    </div>`).join('');

  for (const f of CMP_FIELDS) {
    for (const side of [_cmp.left, _cmp.right]) autoGrowStep(document.getElementById(cmpFieldId(side, f.key)));
  }
}

function cmpFieldCellHtml(side, f) {
  return `
    <div class="cmp-cell">
      <div class="cmp-field">
        <div class="cmp-underlay" aria-hidden="true"></div>
        <textarea id="${cmpFieldId(side, f.key)}" rows="1" data-single="${f.single ? '1' : ''}"
          aria-label="${esc(f.label)} of ${esc(side.testId)}"
          onkeydown="cmpFieldKey(event, this)"
          oninput="autoGrowStep(this)">${esc(side.orig.fields[f.key])}</textarea>
      </div>
    </div>`;
}

/** Every field is an auto-growing textarea for a consistent highlight underlay,
 *  so the ones that must stay one line refuse Enter rather than storing a
 *  newline the rest of the app would have to cope with. */
function cmpFieldKey(e, el) {
  if (e.key === 'Enter' && el.dataset.single) e.preventDefault();
}

function cmpCopyField(from, key) {
  const src = from === 'left' ? _cmp.left : _cmp.right;
  const dst = from === 'left' ? _cmp.right : _cmp.left;
  const a = document.getElementById(cmpFieldId(src, key));
  const b = document.getElementById(cmpFieldId(dst, key));
  if (!a || !b) return;
  b.value = a.value;
  autoGrowStep(b);
  cmpRediff({ structural: false });
}

// ── Steps ─────────────────────────────────────────────────────────────────────

function cmpStepRecords(steps) {
  return diffRecords(steps, s => `${s.action}\n${s.expectedResult}`);
}

/**
 * Put each side's own steps into its pane, unaligned. The diff reads the panes
 * rather than the loaded records, so they have to hold something before the
 * first pass - which then re-renders them in aligned order.
 */
function cmpSeedSteps() {
  for (const side of [_cmp.left, _cmp.right]) {
    document.getElementById(side.stepsCid).innerHTML =
      side.orig.steps.map(s => stepRowHTML(side.stepsCid, s.action, s.expectedResult)).join('');
  }
}

/**
 * Every step row on screen, including one just added and still blank.
 * `collectSteps` drops blank rows, which is right for a save but wrong here: a
 * freshly added row would be aligned away before it could be typed into.
 * Placeholder rows carry no action field and are skipped either way.
 */
function cmpCollectAllSteps(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return [];
  return [...container.children]
    .filter(row => row.querySelector('.step-edit-action'))
    .map(row => ({
      action: row.querySelector('.step-edit-action').value.trim(),
      expectedResult: row.querySelector('.step-edit-expected')?.value.trim() || '',
    }));
}

/** The steps a save would actually write (blank rows are not steps). */
function cmpRealSteps(steps) { return (steps || []).filter(s => s.action); }

/** Rebuild both step panes from the current alignment. */
function cmpRenderSteps(snapL, snapR) {
  const rows = _cmp.align.steps;
  for (const [side, snap] of [[_cmp.left, snapL], [_cmp.right, snapR]]) {
    const pane = document.getElementById(side.stepsCid);
    pane.innerHTML = rows.map(r => {
      const i = side.key === 'left' ? r.li : r.ri;
      // A placeholder holds this side's slot open so aligned rows stay level. It
      // deliberately carries neither .step-edit-row nor an action field, so the
      // reused collectSteps / renumberSteps / stepKey all skip it.
      if (i === null) return '<div class="cmp-ghost-row"></div>';
      const s = snap.steps[i];
      return stepRowHTML(side.stepsCid, s.action, s.expectedResult);
    }).join('');
    [...pane.children].forEach((row, k) => {
      row.dataset.k = k;
      if (!row.classList.contains('step-edit-row')) return;
      row.insertAdjacentHTML('beforeend', cmpStepToolsHtml(side, k));
      cmpWrapFields(row, '.step-edit-field');
    });
    renumberSteps(side.stepsCid);
    growAllSteps(side.stepsCid);
  }
}

function cmpStepToolsHtml(side, k) {
  const other = side.key === 'left' ? _cmp.right : _cmp.left;
  const dir = side.key === 'left' ? ICONS.arrowR : ICONS.arrowL;
  return `
    <div class="cmp-step-tools">
      <button class="cmp-arrow" title="Copy this step to ${esc(other.testId)}"
              onclick="cmpCopyStep('${side.key}', ${k})">${dir}</button>
      <button class="cmp-arrow cmp-arrow-move" title="Move the other side's step to match this position"
              onclick="cmpMatchStepOrder('${side.key}', ${k})">⇅</button>
    </div>`;
}

/**
 * Give each textarea in `row` a highlight underlay, without touching the markup
 * stepRowHTML produces. Wrapping is safe because every reader of a step row
 * (collectSteps, stepKey, the drag handlers) looks the field up by class rather
 * than by position.
 */
function cmpWrapFields(row, selector) {
  row.querySelectorAll(selector).forEach(ta => {
    if (ta.parentElement?.classList.contains('cmp-field')) return;
    const wrap = document.createElement('div');
    // The modifier is what lets the CSS place Action above Expected: at half the
    // screen width, four columns of prose is unreadable.
    wrap.className = `cmp-field ${ta.classList.contains('step-edit-expected') ? 'cmp-field-expected' : 'cmp-field-action'}`;
    const under = document.createElement('div');
    under.className = 'cmp-underlay';
    under.setAttribute('aria-hidden', 'true');
    ta.parentNode.insertBefore(wrap, ta);
    wrap.appendChild(under);
    wrap.appendChild(ta);
  });
}

function cmpAddStep(key) {
  const side = _cmp[key];
  addStepRow(side.stepsCid);
  cmpRediff({ structural: true });
}

/** Copy one aligned step across, creating the row on the other side if needed. */
function cmpCopyStep(from, k) {
  const src = _cmp[from];
  const dst = from === 'left' ? _cmp.right : _cmp.left;
  const srcRow = document.getElementById(src.stepsCid).children[k];
  const dstPane = document.getElementById(dst.stepsCid);
  let dstRow = dstPane.children[k];
  if (!srcRow || !dstRow) return;

  if (!dstRow.classList.contains('step-edit-row')) {
    // The other side has no step here - turn its placeholder into a real row.
    dstRow.insertAdjacentHTML('beforebegin', stepRowHTML(dst.stepsCid));
    const created = dstRow.previousElementSibling;
    dstRow.remove();
    dstRow = created;
  }
  for (const sel of ['.step-edit-action', '.step-edit-expected']) {
    const a = srcRow.querySelector(sel), b = dstRow.querySelector(sel);
    if (a && b) { b.value = a.value; autoGrowStep(b); }
  }
  cmpRediff({ structural: true });
}

/** Pull the other side's counterpart to this row's position, resolving a move. */
function cmpMatchStepOrder(from, k) {
  const row = _cmp.align.steps[k];
  if (!row || row.li === null || row.ri === null) return;
  const dst = from === 'left' ? _cmp.right : _cmp.left;
  const pane = document.getElementById(dst.stepsCid);
  const moving = pane.children[k];
  if (!moving || !moving.classList.contains('step-edit-row')) return;

  // Where this row sits on the source side, counted in real steps, is where it
  // should sit on the target side too.
  const srcPane = document.getElementById(_cmp[from].stepsCid);
  let target = 0;
  for (let i = 0; i < k; i++) if (srcPane.children[i]?.classList.contains('step-edit-row')) target++;
  const real = [...pane.children].filter(c => c.classList.contains('step-edit-row') && c !== moving);
  const before = real[target] || null;
  pane.insertBefore(moving, before);
  renumberSteps(dst.stepsCid);
  cmpRediff({ structural: true });
}

// ── Setups ────────────────────────────────────────────────────────────────────

/**
 * Pair the two trackers' columns.
 *
 * The Test ID / Status / Tester columns carry a role the whole app recognises
 * (idColIndex & co. in pages/tests.js match them on their name), and that role
 * is forced to align: "Tester Name" against "Tester", or "Status" against "Test
 * Status", pairs as one renamed column instead of reading as one removed and
 * another added - which plain similarity would not do, the names being too
 * short. A column those regexes don't recognise has no role here either, so it
 * is matched on its name like any other.
 *
 * Everything between the anchors is aligned normally.
 */
function cmpSetupColumnSlots(colsL, colsR) {
  const recs = cols => diffRecords(cols, c => c);
  const roles = [
    [idColIndex(colsL), idColIndex(colsR), 'id'],
    [statusColIndex(colsL), statusColIndex(colsR), 'status'],
    [testerColIndex(colsL), testerColIndex(colsR), 'tester'],
  ].filter(([i, j]) => i >= 0 && j >= 0).sort((x, y) => x[0] - y[0]);

  // Anchors must ascend on both axes or the segment slicing breaks; a role whose
  // two columns sit in a crossing order simply isn't anchored.
  const anchors = [];
  const roleAt = new Map();
  let li = -1, ri = -1;
  for (const [i, j, role] of roles) {
    if (i > li && j > ri) { anchors.push([i, j]); roleAt.set(i, role); li = i; ri = j; }
  }

  return diffAlignAnchored(recs(colsL), recs(colsR), anchors,
    { threshold: DIFF_SIM_COLUMNS, pairMoves: false })
    .map((r, slot) => ({
      slot,
      ci: { left: r.li, right: r.ri },
      label: { left: r.li === null ? null : colsL[r.li], right: r.ri === null ? null : colsR[r.ri] },
      shared: r.li !== null && r.ri !== null,
      role: r.anchored ? roleAt.get(r.li) || null : null,
    }));
}

/**
 * Records for one side's setup rows. The key is the setup's Test ID - its stable
 * identity, and what keys its execution history - so a row whose details were
 * rewritten still pairs with its counterpart. The similarity text is built from
 * the SHARED columns only: scoring a column the other side hasn't got would drag
 * every score down and stop rows pairing at all.
 */
function cmpSetupRecords(model, slots, side) {
  const shared = slots.filter(s => s.shared);
  const idCi = idColIndex(model.columns);
  return diffRecords(model.rows,
    row => shared.map(s => diffNorm(row[s.ci[side]] || '')).join(' ¦ '),
    row => diffKey(row[idCi] || ''));
}

function cmpRenderSetupsSection() {
  const el = document.getElementById('cmp-setups-section');
  const { left, right } = _cmp;

  if (!left.tracked && !right.tracked) { el.innerHTML = ''; el.classList.add('hidden'); return; }
  el.classList.remove('hidden');

  // Only one side tracks setups: there is nothing to align, so each side shows
  // what it has and the standard one offers the conversion that would give it a
  // tracker to compare.
  if (left.tracked !== right.tracked) {
    const tracked = left.tracked ? left : right;
    const plain   = left.tracked ? right : left;
    initSetupModel(tracked.setupEd, tracked.orig.setup.columns, tracked.orig.setup.setups);
    el.innerHTML = `
      <h3 class="cmp-section-title">Setups</h3>
      <div class="cmp-notice">
        <b>${esc(plain.testId)}</b> is a standard verification and has no setups.
        <b>${esc(tracked.testId)}</b> tracks ${tracked.orig.setup.setups.length} setup(s)
        under ${tracked.orig.setup.columns.length} column(s).
        Convert ${esc(plain.testId)} to compare the two trackers.
      </div>
      <div class="cmp-setups-split">
        ${left.tracked ? '<div id="cmp-setup-L"></div>' : cmpConvertPaneHtml(plain)}
        ${right.tracked ? '<div id="cmp-setup-R"></div>' : cmpConvertPaneHtml(plain)}
      </div>`;
    renderSetupEditor(tracked.setupEd);
    return;
  }

  initSetupModel(left.setupEd,  left.orig.setup.columns,  left.orig.setup.setups);
  initSetupModel(right.setupEd, right.orig.setup.columns, right.orig.setup.setups);
  el.innerHTML = `
    <h3 class="cmp-section-title">Setups</h3>
    <div class="cmp-setups-wrap"><table class="cmp-setups-table" id="cmp-setups-table"></table></div>
    <div class="btn-row cmp-steps-add">
      <button class="btn-ghost btn-sm" onclick="cmpAddSetupRow('left')">${ICONS.plus} Setup on ${esc(left.testId)}</button>
      <button class="btn-ghost btn-sm" onclick="cmpAddSetupRow('right')">${ICONS.plus} Setup on ${esc(right.testId)}</button>
      <button class="btn-ghost btn-sm" onclick="cmpAddSetupColumn('left')">${ICONS.plus} Column on ${esc(left.testId)}</button>
      <button class="btn-ghost btn-sm" onclick="cmpAddSetupColumn('right')">${ICONS.plus} Column on ${esc(right.testId)}</button>
    </div>
    <p class="setup-editor-hint">A setup's <b>Test ID</b> is its identity: it keys the runs recorded
      against it, so renaming one detaches its history.</p>`;
}

function cmpConvertPaneHtml(plain) {
  return `<div class="cmp-convert-pane">${emptyState('No setups',
    `${plain.testId} is a standard verification.`,
    { action: { label: `Convert ${plain.testId} to setup-tracked`, onclick: `cmpConvert('${plain.key}')` } })}</div>`;
}

/** Rebuild the interleaved setups table from both models. */
function cmpRenderSetupsTable() {
  const table = document.getElementById('cmp-setups-table');
  if (!table) return;
  const { left, right } = _cmp;
  const mL = setupModelFor(left.setupEd), mR = setupModelFor(right.setupEd);
  const slots = _cmp.align.setupSlots;
  const rows  = _cmp.align.setupRows;

  const head1 = slots.map(s => {
    const same = s.shared && diffKey(s.label.left) === diffKey(s.label.right);
    const name = same ? esc(s.label.left)
      : s.shared ? `${esc(s.label.left)} <span class="cmp-vs">→</span> ${esc(s.label.right)}`
      : esc(s.label.left ?? s.label.right);
    const tag = s.shared ? '' : (s.label.left !== null
      ? `<span class="cmp-only cmp-only-l">only on ${esc(left.testId)}</span>`
      : `<span class="cmp-only cmp-only-r">only on ${esc(right.testId)}</span>`);
    const copy = s.shared ? '' : (s.label.left !== null
      ? `<button class="cmp-arrow" title="Add this column to ${esc(right.testId)}" onclick="cmpCopySetupColumn('left',${s.slot})">${ICONS.arrowR}</button>`
      : `<button class="cmp-arrow" title="Add this column to ${esc(left.testId)}" onclick="cmpCopySetupColumn('right',${s.slot})">${ICONS.arrowL}</button>`);
    return `<th colspan="2" class="${s.shared ? '' : 'cmp-col-onesided'}">
      <div class="cmp-col-head">${name}${tag}${copy}</div></th>`;
  }).join('');

  const head2 = slots.map(s => `
    <th class="cmp-sub">${s.ci.left === null ? '' : cmpColNameInput(left, s.ci.left)}</th>
    <th class="cmp-sub">${s.ci.right === null ? '' : cmpColNameInput(right, s.ci.right)}</th>`).join('');

  const body = rows.map((r, k) => `
    <tr class="cmp-srow" data-k="${k}">
      <td class="cmp-gutter-cell">
        <span class="cmp-mark cmp-mark-${r.kind}" title="${CMP_KIND_TITLE[r.kind]}">${CMP_KIND_GLYPH[r.kind]}</span>
        ${r.li !== null ? `<button class="cmp-arrow" title="Copy this setup's details to ${esc(right.testId)}"
            onclick="cmpCopySetupRow('left',${k})">${ICONS.arrowR}</button>` : ''}
        ${r.ri !== null ? `<button class="cmp-arrow" title="Copy this setup's details to ${esc(left.testId)}"
            onclick="cmpCopySetupRow('right',${k})">${ICONS.arrowL}</button>` : ''}
        ${r.li !== null ? `<button class="cmp-arrow cmp-arrow-del" title="Remove this setup from ${esc(left.testId)}"
            onclick="cmpRemoveSetupRow('left',${k})">${ICONS.trash}</button>` : ''}
        ${r.ri !== null ? `<button class="cmp-arrow cmp-arrow-del" title="Remove this setup from ${esc(right.testId)}"
            onclick="cmpRemoveSetupRow('right',${k})">${ICONS.trash}</button>` : ''}
      </td>
      ${slots.map(s => cmpSetupCellHtml(left, mL, s, r.li, 'left') + cmpSetupCellHtml(right, mR, s, r.ri, 'right')).join('')}
    </tr>`).join('');

  table.innerHTML = `
    <thead>
      <tr><th rowspan="2" class="cmp-gutter-cell"></th>${head1}</tr>
      <tr>${head2}</tr>
    </thead>
    <tbody>${body || `<tr><td class="table-empty-cell" colspan="${slots.length * 2 + 1}">Neither verification has any setups yet.</td></tr>`}</tbody>`;

  table.querySelectorAll('.setup-cell-area').forEach(autoGrowStep);
}

function cmpColNameInput(side, ci) {
  const m = setupModelFor(side.setupEd);
  return `<input class="setup-col-name" data-c="${ci}" value="${esc(m.columns[ci])}" placeholder="Column"
    aria-label="Column name on ${esc(side.testId)}"
    oninput="setupSetColName('${side.setupEd}', ${ci}, this.value); cmpOnStructural()">`;
}

function cmpSetupCellHtml(side, model, slot, rowIndex, which) {
  const ci = slot.ci[which];
  // Either this side hasn't got the column, or it hasn't got the row.
  if (ci === null || rowIndex === null) return '<td class="cmp-void"></td>';
  const value = model.rows[rowIndex]?.[ci] ?? '';
  if (slot.role === 'status') {
    return `<td><select class="setup-cell" data-r="${rowIndex}" data-c="${ci}"
      onchange="setupSetCell('${side.setupEd}',${rowIndex},${ci},this.value); cmpOnStructural()">
      ${['', 'PASSED', 'FAILED', 'PENDING'].map(o =>
        `<option value="${o}" ${o === (value || '') ? 'selected' : ''}>${o || '-'}</option>`).join('')}
    </select></td>`;
  }
  return `<td><div class="cmp-field"><div class="cmp-underlay" aria-hidden="true"></div>
    <textarea rows="1" class="setup-cell setup-cell-area" data-r="${rowIndex}" data-c="${ci}"
      aria-label="${esc(slot.label[which] || 'Setup detail')} of ${esc(side.testId)}"
      oninput="setupSetCell('${side.setupEd}',${rowIndex},${ci},this.value); autoGrowStep(this)"
    >${esc(value)}</textarea></div></td>`;
}

/** Setup cells write straight into the model, so the table must be re-aligned. */
function cmpOnStructural() { cmpRediff({ structural: true }); }

function cmpAddSetupRow(key) {
  setupModelAddRow(_cmp[key].setupEd);
  cmpRediff({ structural: true });
}

function cmpAddSetupColumn(key) {
  setupModelAddColumn(_cmp[key].setupEd);
  cmpRediff({ structural: true });
}

function cmpRemoveSetupRow(key, k) {
  const r = _cmp.align.setupRows[k];
  const i = r && (key === 'left' ? r.li : r.ri);
  if (i === null || i === undefined) return;
  setupModelRemoveRow(_cmp[key].setupEd, i);
  cmpRediff({ structural: true });
}

/** Add a one-sided column to the other tracker so the two line up. */
function cmpCopySetupColumn(from, slotIndex) {
  const slot = _cmp.align.setupSlots[slotIndex];
  if (!slot || slot.shared) return;
  const src = _cmp[from];
  const dst = from === 'left' ? _cmp.right : _cmp.left;
  const name = slot.label[from];
  const at = setupModelAddColumn(dst.setupEd);
  const m = setupModelFor(dst.setupEd);
  m.columns[at] = name;
  // Carry the values across for whichever rows are already paired.
  const srcModel = setupModelFor(src.setupEd);
  for (const r of _cmp.align.setupRows) {
    const si = from === 'left' ? r.li : r.ri;
    const ti = from === 'left' ? r.ri : r.li;
    if (si === null || ti === null) continue;
    m.rows[ti][at] = srcModel.rows[si][slot.ci[from]] ?? '';
  }
  cmpRediff({ structural: true });
}

/**
 * Copy one setup's DESCRIPTIVE cells across, mapped through the column slots so
 * a column the other side hasn't got simply has nowhere to land. Status and
 * Tester are never copied: they are the recorded verdict and signer of a run
 * that happened on this side only - the Duplicate flow blanks them for the same
 * reason.
 */
function cmpCopySetupRow(from, k) {
  const r = _cmp.align.setupRows[k];
  if (!r) return;
  const src = _cmp[from];
  const dst = from === 'left' ? _cmp.right : _cmp.left;
  const to = from === 'left' ? 'right' : 'left';
  const si = from === 'left' ? r.li : r.ri;
  if (si === null) return;

  const mS = setupModelFor(src.setupEd), mT = setupModelFor(dst.setupEd);
  let ti = from === 'left' ? r.ri : r.li;
  if (ti === null) ti = setupModelAddRow(dst.setupEd);

  for (const s of _cmp.align.setupSlots) {
    if (!s.shared || s.role === 'status' || s.role === 'tester') continue;
    mT.rows[ti][s.ci[to]] = mS.rows[si][s.ci[from]] ?? '';
  }
  cmpRediff({ structural: true });
}

async function cmpConvert(key) {
  const side = _cmp[key];
  if (side.dirty) {
    toast(`Save or discard your changes to ${side.testId} before converting it`, 'error');
    return;
  }
  const ok = await confirmDialog(`Convert ${side.testId} to setup-tracked?`,
    'It gains a setups table (Test ID, Setup Details, Status, Tester Name) that you can then compare and edit here. ' +
    'Its fields and steps are unchanged.',
    { confirmLabel: 'Convert', danger: false });
  if (!ok) return;
  try {
    await API.tests.convert(side.id, 'SETUP_TRACKED');
    toast(`${side.testId} is now setup-tracked`, 'success');
    navigate('compare', cmpUrlParams(), false);
    renderCompare(cmpUrlParams());
  } catch (err) { toast(err.message, 'error'); }
}

// ── Snapshot, dirty state, diffing ────────────────────────────────────────────

/** Exactly what this side would be saved as, right now. */
function cmpSnapshot(side) {
  const fields = {};
  for (const f of CMP_FIELDS) {
    const raw = document.getElementById(cmpFieldId(side, f.key))?.value ?? '';
    fields[f.key] = f.single ? raw.replace(/\s+/g, ' ').trim() : raw.trim();
  }
  return {
    fields,
    steps: cmpCollectAllSteps(side.stepsCid),   // blank rows kept - see cmpRealSteps
    setup: side.tracked ? collectSetupData(side.setupEd) : null,
  };
}

/**
 * Canonical form of everything a save would write, so "dirty" survives a
 * type-and-undo instead of latching on the first keystroke.
 */
function cmpDigest(snap) {
  const fields = snap.fields || {};
  const setup = snap.setup;
  return JSON.stringify([
    CMP_FIELDS.map(f => (fields[f.key] || '').trim()),
    // Only real steps count, so an empty row waiting to be typed into doesn't
    // read as an unsaved change.
    cmpRealSteps(snap.steps).map(s => [(s.action || '').trim(), (s.expectedResult || '').trim()]),
    setup ? [
      (setup.columns || []).map(c => (c || '').trim()),
      (setup.setups || []).map(s => [s.setupId, s.status || '', s.testerName || '', cmpCanonData(s.data)]),
    ] : null,
  ]);
}

// Mirrors routes/tests.js canonData(): key-order-independent serialisation of a
// setup's DESCRIPTIVE data only. Keep the two in step - it decides whether the
// pre-save warning fires.
function cmpCanonData(obj) {
  const o = obj || {};
  return JSON.stringify(Object.keys(o).sort().reduce((a, k) => { a[k] = o[k]; return a; }, {}));
}

// Mirrors routes/tests.js stepsDiffer(): the ordered action + expectedResult
// sequence is exactly what invalidates recorded runs. Keep the two in step.
function cmpStepsDiffer(a, b) {
  if (a.length !== b.length) return true;
  return a.some((s, i) =>
    (s.action || '').trim() !== (b[i].action || '').trim() ||
    (s.expectedResult || '').trim() !== (b[i].expectedResult || '').trim());
}

/** Whether the tracker (columns or any setup) changed at all. */
function cmpSetupsDiffer(orig, collected) {
  if (!orig || !collected) return !!orig !== !!collected;
  if (JSON.stringify(orig.columns) !== JSON.stringify(collected.columns)) return true;
  if ((orig.setups || []).length !== collected.setups.length) return true;
  return collected.setups.some((s, i) => {
    const o = orig.setups[i] || {};
    return o.setupId !== s.setupId || (o.status || '') !== (s.status || '')
      || (o.testerName || '') !== (s.testerName || '') || cmpCanonData(o.data) !== cmpCanonData(s.data);
  });
}

function cmpRefreshDirty(side, snap) {
  side.dirty = cmpDigest(snap) !== side.digest;
  const btn = document.getElementById(`cmp-save-${side.tag}`);
  if (btn) btn.disabled = !side.dirty;
  document.getElementById(`cmp-dot-${side.tag}`)?.classList.toggle('on', side.dirty);
}

function cmpHasUnsavedWork() { return !!_cmp && (_cmp.left.dirty || _cmp.right.dirty); }

function cmpDirtySummary() {
  const names = ['left', 'right'].filter(k => _cmp[k].dirty).map(k => _cmp[k].testId);
  return names.length === 2
    ? `${names[0]} and ${names[1]} both have unsaved changes.`
    : `${names[0]} has unsaved changes.`;
}

function cmpDiscard() {
  // These two models are keyed per side without an element of their own, so the
  // registry's own sweep leaves them alone - this screen clears them itself.
  if (_cmp) for (const s of [_cmp.left, _cmp.right]) _setupEditors.delete(s.setupEd);
  _cmp = null;
  clearTimeout(_cmpRediffTimer);
  window.removeEventListener('resize', cmpQueueHeights);
}

/**
 * Recompute the diff.
 *   structural  rebuild the rows themselves (pairing may have changed). Only on
 *               copy-across, add/remove, reorder or convert - never on a
 *               keystroke, so the focused textarea is never rewritten.
 */
function cmpRediff({ structural = false } = {}) {
  if (!_cmp) return;
  const snapL = cmpSnapshot(_cmp.left), snapR = cmpSnapshot(_cmp.right);
  cmpRefreshDirty(_cmp.left, snapL);
  cmpRefreshDirty(_cmp.right, snapR);
  const both = document.getElementById('cmp-save-both');
  if (both) {
    const n = (_cmp.left.dirty ? 1 : 0) + (_cmp.right.dirty ? 1 : 0);
    both.disabled = !n;
    both.textContent = n ? `Save both · ${n} changed` : 'Save both';
  }

  // The alignment is recomputed ONLY on a structural pass, because it is what
  // the rendered rows are built from: re-pairing on a keystroke would leave
  // _cmp.align describing a layout the DOM hasn't got, and the decoration below
  // would then mark the wrong rows. A typing pass instead re-derives each
  // existing row's kind from its current text (cmpLiveKind).
  const bothTracked = _cmp.left.tracked && _cmp.right.tracked;
  if (structural) {
    _cmp.align.steps = diffAlign(cmpStepRecords(snapL.steps), cmpStepRecords(snapR.steps),
      { threshold: DIFF_SIM_STEPS, pairMoves: _cmp.pairMoves });
    if (bothTracked) {
      const mL = setupModelFor(_cmp.left.setupEd), mR = setupModelFor(_cmp.right.setupEd);
      _cmp.align.setupSlots = cmpSetupColumnSlots(mL.columns, mR.columns);
      _cmp.align.setupRows = diffAlign(
        cmpSetupRecords(mL, _cmp.align.setupSlots, 'left'),
        cmpSetupRecords(mR, _cmp.align.setupSlots, 'right'),
        { threshold: DIFF_SIM_ROWS, pairMoves: _cmp.pairMoves });
    }
    const focus = cmpCaptureFocus();
    cmpRenderSteps(snapL, snapR);
    if (bothTracked) cmpRenderSetupsTable();
    cmpRestoreFocus(focus);
  }
  cmpDecorate(snapL, snapR);
  cmpQueueHeights();
}

// ── Decoration: kinds, highlights, the difference counter ─────────────────────

/**
 * A row's kind as its content stands right now. Which two items face each other
 * is fixed until the next structural pass; whether they still match is not.
 */
function cmpLiveKind(r, textL, textR) {
  if (r.li === null) return 'added';
  if (r.ri === null) return 'removed';
  if (diffKey(textL) !== diffKey(textR)) return 'changed';
  return r.kind === 'moved' ? 'moved' : 'same';
}

function cmpDecorate(snapL, snapR) {
  let n = 0;

  // Fields: always paired, so only same/changed are possible.
  for (const f of CMP_FIELDS) {
    const row = document.querySelector(`.cmp-row[data-field="${f.key}"]`);
    if (!row) continue;
    const l = snapL.fields[f.key], r = snapR.fields[f.key];
    const same = diffNorm(l) === diffNorm(r);
    n += cmpMarkRow(row, same ? 'same' : 'changed', n);
    const ops = same ? null : diffWordOps(l, r);
    cmpPaintUnderlay(document.getElementById(cmpFieldId(_cmp.left, f.key)), ops, 'left');
    cmpPaintUnderlay(document.getElementById(cmpFieldId(_cmp.right, f.key)), ops, 'right');
  }
  const typeRow = document.querySelector('.cmp-row[data-field="__type"]');
  if (typeRow) n += cmpMarkRow(typeRow, 'changed', n);

  // Steps: one aligned row spans both panes, so both panes' row k share a kind.
  const paneL = document.getElementById(_cmp.left.stepsCid);
  const paneR = document.getElementById(_cmp.right.stepsCid);
  _cmp.align.steps.forEach((r, k) => {
    const rowL = paneL.children[k], rowR = paneR.children[k];
    const sl = r.li === null ? null : snapL.steps[r.li];
    const sr = r.ri === null ? null : snapR.steps[r.ri];
    const kind = cmpLiveKind(r,
      sl ? `${sl.action}\n${sl.expectedResult}` : '',
      sr ? `${sr.action}\n${sr.expectedResult}` : '');
    const idx = n;
    n += cmpMarkRow(rowL, kind, idx, r);
    cmpMarkRow(rowR, kind, idx, r);
    for (const field of ['action', 'expectedResult']) {
      const sel = field === 'action' ? '.step-edit-action' : '.step-edit-expected';
      const ops = (kind === 'changed' && sl && sr && diffNorm(sl[field]) !== diffNorm(sr[field]))
        ? diffWordOps(sl[field], sr[field]) : null;
      cmpPaintUnderlay(rowL?.querySelector(sel), ops, 'left');
      cmpPaintUnderlay(rowR?.querySelector(sel), ops, 'right');
    }
  });

  // Setup rows.
  if (_cmp.left.tracked && _cmp.right.tracked) {
    const mL = setupModelFor(_cmp.left.setupEd), mR = setupModelFor(_cmp.right.setupEd);
    const shared = _cmp.align.setupSlots.filter(s => s.shared);
    const rowText = (m, i, which) => i === null ? ''
      : shared.map(s => diffNorm(m.rows[i]?.[s.ci[which]] || '')).join(' ¦ ');
    _cmp.align.setupRows.forEach((r, k) => {
      const tr = document.querySelector(`.cmp-srow[data-k="${k}"]`);
      if (!tr) return;
      n += cmpMarkRow(tr, cmpLiveKind(r, rowText(mL, r.li, 'left'), rowText(mR, r.ri, 'right')), n, r);
      for (const s of _cmp.align.setupSlots) {
        if (!s.shared || r.li === null || r.ri === null) continue;
        const a = mL.rows[r.li]?.[s.ci.left] ?? '', b = mR.rows[r.ri]?.[s.ci.right] ?? '';
        const ops = diffNorm(a) === diffNorm(b) ? null : diffWordOps(a, b);
        cmpPaintUnderlay(tr.querySelector(`.setup-cell-area[data-r="${r.li}"][data-c="${s.ci.left}"]`), ops, 'left');
        cmpPaintUnderlay(tr.querySelector(`.setup-cell-area[data-r="${r.ri}"][data-c="${s.ci.right}"]`), ops, 'right');
      }
    });
  }

  _cmp.total = n;
  const counter = document.getElementById('cmp-diff-count');
  if (counter) {
    counter.textContent = !n ? 'No differences'
      : `${_cmp.cursor >= 0 ? `${_cmp.cursor + 1}/` : ''}${n} difference${n === 1 ? '' : 's'}`;
  }
}

/** Apply a row's kind. Returns 1 if it counts as a difference, 0 otherwise. */
function cmpMarkRow(row, kind, index, r = null) {
  if (!row) return 0;
  for (const k of Object.keys(CMP_KIND_GLYPH)) row.classList.toggle(`is-${k}`, k === kind);
  const isDiff = kind !== 'same';
  row.classList.toggle('is-diff', isDiff);
  if (isDiff) row.dataset.diffIndex = index; else delete row.dataset.diffIndex;

  const mark = row.querySelector('.cmp-mark');
  if (mark && !mark.classList.contains('cmp-mark-locked')) {
    mark.textContent = CMP_KIND_GLYPH[kind];
    mark.title = r && kind === 'moved' && r.movedBy
      ? `${CMP_KIND_TITLE.moved} (${r.movedBy > 0 ? '+' : ''}${r.movedBy})`
      : CMP_KIND_TITLE[kind];
    mark.className = `cmp-mark cmp-mark-${kind}`;
  }
  // A move can only be resolved when both sides have the row.
  const moveBtn = row.querySelector('.cmp-arrow-move');
  if (moveBtn) moveBtn.classList.toggle('hidden', kind !== 'moved');
  return isDiff ? 1 : 0;
}

/**
 * Word-level highlight for one textarea. The underlay carries the same string
 * with the changed runs wrapped, sitting behind a transparent-background
 * textarea so the highlight lands under the reader's own text. Passing
 * ops = null clears it.
 */
function cmpPaintUnderlay(ta, ops, side) {
  const under = ta?.parentElement?.classList.contains('cmp-field')
    ? ta.parentElement.querySelector('.cmp-underlay') : null;
  if (!under) return;
  if (!ops) { under.innerHTML = ''; return; }
  const cls = side === 'left' ? 'cmp-del' : 'cmp-ins';
  under.innerHTML = diffSideSpans(ops, side)
    .map(s => s.changed ? `<span class="${cls}">${esc(s.text)}</span>` : esc(s.text))
    .join('') + '\n';   // a trailing newline so a final wrapped line matches
}

// ── Row heights: what keeps the two panes level ───────────────────────────────

function cmpQueueHeights() {
  if (_cmpHeightFrame) return;
  _cmpHeightFrame = requestAnimationFrame(() => { _cmpHeightFrame = null; cmpAlignRowHeights(); });
}

function cmpAlignRowHeights() {
  if (!_cmp) return;
  const L = [...(document.getElementById(_cmp.left.stepsCid)?.children || [])];
  const R = [...(document.getElementById(_cmp.right.stepsCid)?.children || [])];
  // Clear first, or each pass ratchets the rows taller than the last.
  L.forEach(e => { e.style.minHeight = ''; });
  R.forEach(e => { e.style.minHeight = ''; });
  for (let k = 0; k < Math.max(L.length, R.length); k++) {
    const h = Math.max(L[k]?.offsetHeight || 0, R[k]?.offsetHeight || 0);
    if (L[k]) L[k].style.minHeight = `${h}px`;
    if (R[k]) R[k].style.minHeight = `${h}px`;
  }
}

// ── Focus: captured logically, because a copy-across can insert rows above it ──

function cmpCaptureFocus() {
  const el = document.activeElement;
  const root = document.getElementById('cmp-root');
  if (!el || !root || !root.contains(el)) return null;
  const sel = el.selectionStart ?? 0;
  const stepRow = el.closest?.('.step-edit-row');
  if (stepRow) {
    const pane = stepRow.parentElement;
    const key = pane.id === _cmp.left.stepsCid ? 'left' : 'right';
    const index = [...pane.children].filter(r => r.classList.contains('step-edit-row')).indexOf(stepRow);
    return { kind: 'step', key, index, field: el.classList.contains('step-edit-action') ? 'action' : 'expected', sel };
  }
  const cell = el.closest?.('.setup-cell');
  if (cell) return { kind: 'cell', ed: cmpEditorOfCell(el), r: +el.dataset.r, c: +el.dataset.c, sel };
  if (el.id) return { kind: 'field', id: el.id, sel };
  return null;
}

function cmpEditorOfCell(el) {
  const tr = el.closest('tr');
  if (!tr) return null;
  // Left cells come first within each column slot pair, so parity of the cell's
  // position within its slot tells us the side.
  const tds = [...tr.children];
  const at = tds.indexOf(el.closest('td'));
  return ((at - 1) % 2 === 0) ? _cmp.left.setupEd : _cmp.right.setupEd;
}

function cmpRestoreFocus(f) {
  if (!f) return;
  let el = null;
  if (f.kind === 'step') {
    const pane = document.getElementById(_cmp[f.key].stepsCid);
    const row = [...pane.children].filter(r => r.classList.contains('step-edit-row'))[f.index];
    el = row?.querySelector(f.field === 'action' ? '.step-edit-action' : '.step-edit-expected');
  } else if (f.kind === 'cell') {
    el = document.querySelector(`#cmp-setups-table .setup-cell[data-r="${f.r}"][data-c="${f.c}"]`);
  } else if (f.kind === 'field') {
    el = document.getElementById(f.id);
  }
  if (!el) return;
  el.focus();
  if (el.setSelectionRange) {
    const at = Math.min(f.sel, el.value.length);
    try { el.setSelectionRange(at, at); } catch { /* selects don't take a range */ }
  }
}

// ── Reading aids ──────────────────────────────────────────────────────────────

function cmpToggleDiffsOnly(cb) {
  _cmp.diffsOnly = cb.checked;
  document.getElementById('cmp-root').classList.toggle('is-diffs-only', cb.checked);
  syncUrlParams(cmpUrlParams());
  cmpQueueHeights();
}

function cmpToggleMoves(cb) {
  _cmp.pairMoves = !cb.checked;
  syncUrlParams(cmpUrlParams());
  cmpRediff({ structural: true });
}

function cmpUrlParams() {
  const p = { left: _cmp.left.id, right: _cmp.right.id };
  if (_cmp.diffsOnly) p.diffs = '1';
  if (!_cmp.pairMoves) p.moves = '0';
  return p;
}

/**
 * Step to the next/previous difference and put it on screen.
 *
 * `state` is whichever screen is mounted - the two Compare modes mark their rows
 * the same way (data-diff-index inside #cmp-root), so the walk is shared rather
 * than written twice. It only needs `total` and a mutable `cursor`.
 */
function cmpJump(dir, state) {
  const st = state || _cmp;
  if (!st || !st.total) return;
  const rows = [...document.querySelectorAll('#cmp-root [data-diff-index]')]
    .filter(r => r.offsetParent !== null)     // skip anything the filter is hiding
    .sort((a, b) => (+a.dataset.diffIndex) - (+b.dataset.diffIndex));
  if (!rows.length) return;
  const seen = [];
  for (const r of rows) if (!seen.some(x => x.dataset.diffIndex === r.dataset.diffIndex)) seen.push(r);
  st.cursor = (st.cursor + dir + seen.length + (st.cursor < 0 && dir < 0 ? 1 : 0)) % seen.length;
  if (st.cursor < 0) st.cursor += seen.length;
  const target = seen[st.cursor];
  target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  document.querySelectorAll('.cmp-flash').forEach(e => e.classList.remove('cmp-flash'));
  target.classList.add('cmp-flash');
  const counter = document.getElementById('cmp-diff-count');
  if (counter) counter.textContent = `${st.cursor + 1}/${seen.length} differences`;
}

async function cmpSwap() {
  navigate('compare', { ...cmpUrlParams(), left: _cmp.right.id, right: _cmp.left.id });
}

function cmpChangeSide(key) {
  const keep = key === 'left' ? _cmp.right.id : _cmp.left.id;
  navigate('compare', key === 'left' ? { right: keep } : { left: keep });
}

// ── Saving ────────────────────────────────────────────────────────────────────

/** The versions whose recorded runs a definition edit would reset (the frozen
 *  ones keep their signed records - see lib/versions.js). */
function cmpOpenLinks(side) {
  return (side.links || []).filter(l => !isVersionFrozen({ status: l.versionStatus }));
}

/**
 * Everything a save of this side would do that cannot be undone, worked out by
 * mirroring the server's own rules so the dialog can name it before it happens.
 */
function cmpSaveImpact(side, snap) {
  const stepsChanged = cmpStepsDiffer(side.orig.steps, cmpRealSteps(snap.steps));
  const setupsChanged = side.tracked && cmpSetupsDiffer(side.orig.setup, snap.setup);
  const changedSetupIds = [], lostSetupIds = [];
  if (side.tracked && snap.setup) {
    const before = new Map((side.orig.setup.setups || []).map(s => [s.setupId, s]));
    const after = new Set(snap.setup.setups.map(s => s.setupId));
    for (const s of snap.setup.setups) {
      const prev = before.get(s.setupId);
      if (prev && cmpCanonData(prev.data) !== cmpCanonData(s.data)) changedSetupIds.push(s.setupId);
    }
    // saveSetups() rebuilds the rows keyed on setupId, so a Test ID that no
    // longer exists takes its recorded runs out of the coverage rollup - with no
    // reset and no audit entry of its own. Always warn.
    for (const id of before.keys()) if (!after.has(id)) lostSetupIds.push(id);
  }
  return { stepsChanged, setupsChanged, changedSetupIds, lostSetupIds, openLinks: cmpOpenLinks(side) };
}

function cmpImpactLines(side, impact) {
  const lines = [];
  const names = impact.openLinks.map(l => `${l.projectName} · ${l.versionName}`);
  if (impact.openLinks.length && impact.stepsChanged) {
    lines.push(`Editing the steps invalidates every recorded run of ${side.testId}: it resets to Not Started in ` +
      `${impact.openLinks.length} open version${impact.openLinks.length === 1 ? '' : 's'} (${names.join(', ')}). ` +
      'Executions, signatures, evidence and drafts there are deleted permanently.');
  } else if (impact.openLinks.length && impact.changedSetupIds.length) {
    lines.push(`Editing the details of ${impact.changedSetupIds.join(', ')} clears those setups' results in ` +
      `${impact.openLinks.length} open version${impact.openLinks.length === 1 ? '' : 's'} (${names.join(', ')}).`);
  }
  return lines;
}

function cmpImpactNote(side, impact) {
  const notes = [];
  if (impact.lostSetupIds.length) {
    notes.push(`Setup Test IDs that will no longer exist on ${side.testId}: ${impact.lostSetupIds.join(', ')}. ` +
      'Runs recorded against them stop counting toward coverage.');
  }
  const frozen = (side.links || []).length - impact.openLinks.length;
  if (frozen > 0) notes.push(`${frozen} frozen version${frozen === 1 ? '' : 's'} keep their signed records untouched.`);
  return notes.join(' ');
}

async function cmpSave(key) {
  const side = _cmp[key];
  const snap = cmpSnapshot(side);
  if (!side.dirty) return;
  const impact = cmpSaveImpact(side, snap);

  const lines = cmpImpactLines(side, impact);
  const note = cmpImpactNote(side, impact);
  if (lines.length || impact.lostSetupIds.length) {
    const ok = await confirmDialog(
      lines.length ? 'This save resets recorded runs' : 'Setup Test IDs are changing',
      lines.length ? lines.join(' ') : `Saving ${side.testId} changes which setups exist.`,
      { note, confirmLabel: lines.length ? 'Save & reset' : 'Save anyway' });
    if (!ok) return;
  }
  if (snap.setup && !await confirmSetupIdRenames(snap.setup)) return;

  try {
    await cmpPut(side, snap, impact);
    await cmpReloadSide(key);
  } catch (err) { toast(err.message, 'error'); }
}

async function cmpSaveBoth() {
  const dirty = ['left', 'right'].filter(k => _cmp[k].dirty);
  if (!dirty.length) return;
  if (dirty.length === 1) return cmpSave(dirty[0]);

  const snaps = {}, impacts = {}, lines = [], notes = [];
  for (const k of dirty) {
    snaps[k] = cmpSnapshot(_cmp[k]);
    impacts[k] = cmpSaveImpact(_cmp[k], snaps[k]);
    lines.push(...cmpImpactLines(_cmp[k], impacts[k]));
    const n = cmpImpactNote(_cmp[k], impacts[k]);
    if (n) notes.push(n);
  }
  if (lines.length) {
    const ok = await confirmDialog('These saves reset recorded runs', lines.join(' '),
      { note: notes.join(' '), confirmLabel: 'Save both & reset' });
    if (!ok) return;
  }
  for (const k of dirty) {
    if (snaps[k].setup && !await confirmSetupIdRenames(snaps[k].setup)) return;
  }
  try {
    for (const k of dirty) await cmpPut(_cmp[k], snaps[k], impacts[k]);
    for (const k of dirty) await cmpReloadSide(k);
  } catch (err) { toast(err.message, 'error'); }
}

/**
 * Write one side. Steps and setups are sent only when they actually changed:
 * the server replaces them wholesale, so resending an unchanged list would
 * delete and recreate every row for nothing - and could trigger a reset this
 * screen did not predict and therefore did not warn about.
 */
async function cmpPut(side, snap, impact) {
  const payload = {
    ...snap.fields,
    tags: snap.fields.tags.split(',').map(t => t.trim()).filter(Boolean),
  };
  if (impact.stepsChanged) payload.steps = cmpRealSteps(snap.steps);
  if (impact.setupsChanged) {
    payload.setupColumns = snap.setup.columns;
    payload.setupMeta = snap.setup.meta;
    payload.setups = snap.setup.setups;
  }
  const saved = await API.tests.update(side.id, payload);
  const ar = saved?.autoReset;
  toast(ar && ar.verifications
    ? `${side.testId} saved · reset to Not Started in ${ar.verifications} verification(s) across ${ar.versions} open version(s)`
    : `${side.testId} saved`, 'success');
  recordRecentVerification({ id: side.id, testId: side.testId, title: snap.fields.title });
}

/** Re-read one side from the server - it may have renamed a duplicate setupId -
 *  and re-render just that pane. The other side's unsaved edits live in its own
 *  DOM and model, so they are untouched. */
async function cmpReloadSide(key) {
  const fresh = await API.tests.get(_cmp[key].id);
  _cmp[key] = cmpMakeSide(key, key === 'left' ? 'L' : 'R', fresh);
  const head = document.getElementById(`cmp-head-${_cmp[key].tag}`);
  if (head) head.outerHTML = cmpPaneHeadHtml(_cmp[key]);
  // Fields are rebuilt for both sides, but only this one's values changed - the
  // other side's textareas are re-seeded from its *snapshot*, not its original.
  const otherKey = key === 'left' ? 'right' : 'left';
  const otherSnap = cmpSnapshot(_cmp[otherKey]);
  cmpRenderFields();
  for (const f of CMP_FIELDS) {
    const el = document.getElementById(cmpFieldId(_cmp[otherKey], f.key));
    if (el) { el.value = otherSnap.fields[f.key]; autoGrowStep(el); }
  }
  cmpRenderSetupsSection();
  if (_cmp[otherKey].tracked) {
    // Restore the other side's in-progress tracker edits, which cmpRenderSetupsSection
    // just reset to its server state.
    initSetupModel(_cmp[otherKey].setupEd, otherSnap.setup.columns,
      otherSnap.setup.setups);
  }
  cmpRediff({ structural: true });
}

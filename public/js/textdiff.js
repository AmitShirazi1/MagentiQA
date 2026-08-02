/**
 * textdiff.js - dependency-free text & sequence diff.
 *
 * Used by the Compare Verifications page to align two verifications' steps and
 * setups by CONTENT rather than by position, and to highlight what changed inside
 * a changed value. Pure functions: no DOM, no app globals, no HTML escaping - the
 * caller renders the returned data (which is what keeps this file standalone).
 *
 * Alignment runs in three passes, and the order is deliberate:
 *   1. an exact-match LCS over normalised keys produces the anchors, so anything
 *      genuinely unchanged is ALWAYS aligned;
 *   2. the unmatched bands between those anchors are paired by content
 *      similarity, promoting an added+removed pair into one "changed" row;
 *   3. leftovers whose text matches exactly somewhere else were reordered, not
 *      rewritten, so they become "moved".
 * A single fuzzy-scored alignment would instead trade a real pair of edits for a
 * bogus substitution whenever that scores better, which reads as nonsense. Pass 2
 * runs before pass 3 so a reword in place beats an identical match far away.
 */

const DIFF_MAX_ITEMS   = 300;    // per side; beyond this we degrade to positional
const DIFF_MAX_BAND    = 4000;   // similarity comparisons per band before windowing
const DIFF_BAND_WINDOW = 8;      // ± positions compared once a band exceeds that
const DIFF_MAX_WORDS   = 400;    // per value; beyond this no inline word diff

// Similarity at or above which an added+removed pair becomes one "changed" row.
// Tuned per content kind: prose steps tolerate a lower bar than short column
// names, where a low threshold would pair "Video Card" with "Sound Card".
const DIFF_SIM_STEPS   = 0.55;
const DIFF_SIM_ROWS    = 0.5;
const DIFF_SIM_COLUMNS = 0.7;

// ── Normalisation ─────────────────────────────────────────────────────────────

/** Collapse runs of whitespace - re-wrapped text is not changed text. */
function diffNorm(s) { return String(s ?? '').replace(/\s+/g, ' ').trim(); }

/** Comparison key: case, spacing and punctuation are noise, not content. */
function diffKey(s) {
  return diffNorm(s).toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, '').replace(/\s+/g, ' ').trim();
}

/** Words with their separators kept as tokens, so a token list rejoins losslessly. */
function diffWords(s) { return String(s ?? '').match(/\s+|\S+/g) || []; }

// ── Similarity ────────────────────────────────────────────────────────────────

function diffCounts(list) {
  const m = new Map();
  for (const t of list) m.set(t, (m.get(t) || 0) + 1);
  return m;
}

function diffBigrams(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) {
    const g = s.slice(i, i + 2);
    m.set(g, (m.get(g) || 0) + 1);
  }
  return m;
}

/** Sorensen-Dice coefficient over two multisets. */
function diffDice(a, b) {
  let inter = 0, na = 0, nb = 0;
  for (const n of a.values()) na += n;
  for (const [g, n] of b) {
    nb += n;
    const x = a.get(g);
    if (x) inter += Math.min(x, n);
  }
  if (!na && !nb) return 1;
  return (na + nb) ? (2 * inter) / (na + nb) : 0;
}

/**
 * Content similarity of two strings, 0..1.
 *
 * Word overlap carries the meaning ("Click OK and wait" vs "Click OK, then
 * wait"); character-bigram overlap rescues short labels and typos ("Video Card"
 * vs "Video card 2"). Both are O(length) - a Levenshtein ratio would be O(n*m)
 * per pair, and alignment scores thousands of pairs.
 */
function diffSimilarity(a, b) {
  const ka = diffKey(a), kb = diffKey(b);
  if (!ka && !kb) return 1;
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const words   = diffDice(diffCounts(ka.split(' ')), diffCounts(kb.split(' ')));
  const bigrams = diffDice(diffBigrams(ka), diffBigrams(kb));
  return 0.5 * words + 0.5 * bigrams;
}

// ── Longest common subsequence ────────────────────────────────────────────────

/**
 * LCS of two key arrays as ascending [[i, j], ...] index pairs.
 * O(n*m) time and space; callers cap n and m (DIFF_MAX_ITEMS / DIFF_MAX_WORDS).
 */
function diffLcsPairs(ka, kb) {
  const n = ka.length, m = kb.length;
  if (!n || !m) return [];
  const W = m + 1;
  const dp = new Int32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * W + j] = ka[i] === kb[j]
        ? dp[(i + 1) * W + j + 1] + 1
        : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (ka[i] === kb[j]) { out.push([i, j]); i++; j++; }
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++;
    else j++;
  }
  return out;
}

// ── Sequence alignment ────────────────────────────────────────────────────────

/**
 * Wrap a list into diff records. The CALLER supplies how each side derives its
 * comparison text and key, which is what lets the setups diff score rows on
 * their SHARED columns only, and key them on their setupId.
 *   @returns {{item, i, text, key}[]}
 */
function diffRecords(list, textOf, keyOf) {
  return (list || []).map((item, i) => {
    const text = textOf ? textOf(item, i) : String(item ?? '');
    return { item, i, text, key: keyOf ? keyOf(item, i) : diffKey(text) };
  });
}

/**
 * Align two record lists by content.
 *   opts.threshold  similarity at or above which a pair becomes 'changed'
 *   opts.pairMoves  put a reordered item on ONE row (default) rather than two
 * @returns {{kind, li, ri, sim, movedBy}[]} in display order.
 *   kind     'same' | 'changed' | 'moved' | 'added' | 'removed'
 *   li / ri  indices into a / b; null where that side has no counterpart
 *   movedBy  (ri - li) on a moved row, so the UI can say "step 3 -> step 7"
 */
function diffAlign(a, b, opts = {}) {
  const { threshold = DIFF_SIM_STEPS, pairMoves = true } = opts;
  a = a || []; b = b || [];
  if (a.length > DIFF_MAX_ITEMS || b.length > DIFF_MAX_ITEMS) return diffAlignPositional(a, b);

  const ka = a.map(r => r.key), kb = b.map(r => r.key);
  const anchors = diffLcsPairs(ka, kb);

  const pair = new Map();          // li -> { ri, kind, sim }
  const takenR = new Set();
  for (const [i, j] of anchors) {
    pair.set(i, { ri: j, kind: 'same', sim: 1 });
    takenR.add(j);
  }

  // Bands: the unmatched stretches between (and around) the anchors. Pairing is
  // confined to a band so a near-match can never jump across an anchor.
  const bands = [];
  let pi = 0, pj = 0;
  for (const [i, j] of anchors) {
    if (i > pi || j > pj) bands.push([pi, i, pj, j]);
    pi = i + 1; pj = j + 1;
  }
  if (pi < a.length || pj < b.length) bands.push([pi, a.length, pj, b.length]);

  // Pass 2 - near matches inside each band, best score first. Greedy: an optimal
  // assignment isn't worth a Hungarian solve for bands this small.
  for (const [i0, i1, j0, j1] of bands) {
    const windowed = (i1 - i0) * (j1 - j0) > DIFF_MAX_BAND;
    const cands = [];
    for (let i = i0; i < i1; i++) {
      const lo = windowed ? Math.max(j0, j0 + (i - i0) - DIFF_BAND_WINDOW) : j0;
      const hi = windowed ? Math.min(j1, j0 + (i - i0) + DIFF_BAND_WINDOW + 1) : j1;
      for (let j = lo; j < hi; j++) {
        const s = diffSimilarity(a[i].text, b[j].text);
        if (s >= threshold) cands.push([s, i, j]);
      }
    }
    cands.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
    for (const [s, i, j] of cands) {
      if (pair.has(i) || takenR.has(j)) continue;
      pair.set(i, { ri: j, kind: 'changed', sim: s });
      takenR.add(j);
    }
  }

  // Pass 3 - moves. An item still unmatched whose text exists verbatim elsewhere
  // was reordered, not deleted and re-added. Empty keys are skipped: two blank
  // rows are not "the same row moved".
  if (pairMoves) {
    const freeR = new Map();
    for (let j = 0; j < b.length; j++) {
      if (takenR.has(j) || !kb[j]) continue;
      if (!freeR.has(kb[j])) freeR.set(kb[j], []);
      freeR.get(kb[j]).push(j);
    }
    for (let i = 0; i < a.length; i++) {
      if (pair.has(i) || !ka[i]) continue;
      const queue = freeR.get(ka[i]);
      if (!queue || !queue.length) continue;
      const j = queue.shift();
      pair.set(i, { ri: j, kind: 'moved', sim: 1 });
      takenR.add(j);
    }
  }

  // Emit in left order, then splice each right-only item where its neighbours
  // imply it belongs.
  const rows = [];
  for (let i = 0; i < a.length; i++) {
    const p = pair.get(i);
    rows.push(p
      ? { kind: p.kind, li: i, ri: p.ri, sim: p.sim, movedBy: p.kind === 'moved' ? p.ri - i : 0 }
      : { kind: 'removed', li: i, ri: null, sim: 0, movedBy: 0 });
  }
  for (let j = 0; j < b.length; j++) {
    if (takenR.has(j)) continue;
    let at = rows.length;
    for (let k = 0; k < rows.length; k++) {
      if (rows[k].ri != null && rows[k].ri > j) { at = k; break; }
    }
    rows.splice(at, 0, { kind: 'added', li: null, ri: j, sim: 0, movedBy: 0 });
  }
  return rows;
}

/** Index-for-index alignment - the guard for pathological input. O(n). */
function diffAlignPositional(a, b) {
  a = a || []; b = b || [];
  const rows = [];
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const l = k < a.length ? k : null;
    const r = k < b.length ? k : null;
    if (l === null)      rows.push({ kind: 'added',   li: null, ri: r, sim: 0, movedBy: 0 });
    else if (r === null) rows.push({ kind: 'removed', li: l, ri: null, sim: 0, movedBy: 0 });
    else {
      const same = a[l].key === b[r].key;
      rows.push({
        kind: same ? 'same' : 'changed', li: l, ri: r,
        sim: same ? 1 : diffSimilarity(a[l].text, b[r].text), movedBy: 0,
      });
    }
  }
  return rows;
}

/**
 * Align with forced anchors - pairs that are the same thing whatever they are
 * called. Used for the setups tracker columns, whose Test ID / Status / Tester
 * roles are detected structurally, so a renamed "Tester Name" -> "Performed By"
 * still lines up instead of becoming an added + removed pair. The segments
 * between anchors are aligned normally.
 *   @param anchors [[i, j], ...] ascending and non-crossing on both indices.
 */
function diffAlignAnchored(a, b, anchors, opts = {}) {
  a = a || []; b = b || [];
  if (!anchors || !anchors.length) return diffAlign(a, b, opts);
  const shift = (rows, di, dj) => rows.map(r => ({
    ...r,
    li: r.li === null ? null : r.li + di,
    ri: r.ri === null ? null : r.ri + dj,
  }));
  const out = [];
  let pi = 0, pj = 0;
  for (const [i, j] of anchors) {
    if (i > pi || j > pj) out.push(...shift(diffAlign(a.slice(pi, i), b.slice(pj, j), opts), pi, pj));
    const same = a[i].key === b[j].key;
    out.push({
      kind: same ? 'same' : 'changed', li: i, ri: j,
      sim: same ? 1 : diffSimilarity(a[i].text, b[j].text), movedBy: 0, anchored: true,
    });
    pi = i + 1; pj = j + 1;
  }
  if (pi < a.length || pj < b.length) out.push(...shift(diffAlign(a.slice(pi), b.slice(pj), opts), pi, pj));
  return out;
}

// ── Word-level diff ───────────────────────────────────────────────────────────

/**
 * Word diff of two strings. Words are matched on their normalised key so case
 * and punctuation noise isn't flagged, but every op carries BOTH sides' raw text
 * so each side can be rendered in its own spelling.
 * @returns {{op: -1|0|1, text: string, textB?: string}[]}
 *   -1 left only · 0 common (text = left's, textB = right's) · 1 right only
 */
function diffWordOps(a, b) {
  const wa = diffWords(a), wb = diffWords(b);
  if (wa.length > DIFF_MAX_WORDS || wb.length > DIFF_MAX_WORDS) {
    // Too long to align word by word - report a wholesale replacement.
    return [{ op: -1, text: String(a ?? '') }, { op: 1, text: String(b ?? '') }];
  }
  // Every run of whitespace normalises to one space, so re-wrapping alone never
  // registers as a change.
  const norm = w => (/^\s+$/.test(w) ? ' ' : diffKey(w));
  const pairs = diffLcsPairs(wa.map(norm), wb.map(norm));

  const ops = [];
  const push = (op, text, textB) => {
    if (!text && !textB) return;
    const last = ops[ops.length - 1];
    if (last && last.op === op) {
      last.text += text;
      if (op === 0) last.textB += textB;
    } else {
      ops.push(op === 0 ? { op, text, textB } : { op, text });
    }
  };
  let i = 0, j = 0;
  for (const [pi, pj] of pairs) {
    while (i < pi) push(-1, wa[i++]);
    while (j < pj) push(1, wb[j++]);
    push(0, wa[pi], wb[pj]);
    i = pi + 1; j = pj + 1;
  }
  while (i < wa.length) push(-1, wa[i++]);
  while (j < wb.length) push(1, wb[j++]);
  return ops;
}

/**
 * One side's spans, for highlighting inside that side's own text.
 *   @param side 'left' | 'right'
 *   @returns {{text: string, changed: boolean}[]} - concatenating `text` in order
 *            reproduces that side's string exactly, which is what lets a
 *            highlight underlay line up with the textarea in front of it.
 */
function diffSideSpans(ops, side) {
  const mine = side === 'left' ? -1 : 1;
  const out = [];
  for (const o of ops) {
    if (o.op === 0) out.push({ text: side === 'left' ? o.text : o.textB, changed: false });
    else if (o.op === mine) out.push({ text: o.text, changed: true });
  }
  return out;
}

/** Fraction of the text that changed - lets the UI say "rewritten" over "edited". */
function diffChangeRatio(ops) {
  let same = 0, diff = 0;
  for (const o of ops) {
    if (o.op === 0) same += o.text.length;
    else diff += o.text.length;
  }
  return (same + diff) ? diff / (same + diff) : 0;
}

// Node (the test harness) requires this file; the browser just loads it as a
// script and picks the functions up off window.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    DIFF_MAX_ITEMS, DIFF_MAX_WORDS, DIFF_SIM_STEPS, DIFF_SIM_ROWS, DIFF_SIM_COLUMNS,
    diffNorm, diffKey, diffWords, diffSimilarity, diffLcsPairs,
    diffRecords, diffAlign, diffAlignPositional, diffAlignAnchored,
    diffWordOps, diffSideSpans, diffChangeRatio,
  };
}

/**
 * textdiff.js - dependency-free text & sequence diff.
 *
 * Used by the Compare pages to align two verifications' steps and setups by
 * CONTENT rather than by position, to align the verifications two VERSIONS
 * contain, and to highlight what changed inside a changed value. Pure functions:
 * no DOM, no app globals, no HTML escaping - the caller renders the returned data
 * (which is what keeps this file standalone).
 *
 * TWO ALIGNERS, because there are two kinds of list here.
 *
 * `diffAlign` is for SEQUENCES - steps, setup rows, columns - where position is
 * part of the meaning. It runs three passes, and the order is deliberate:
 *   1. an exact-match LCS over normalised keys produces the anchors, so anything
 *      genuinely unchanged is ALWAYS aligned;
 *   2. the unmatched bands between those anchors are paired by content
 *      similarity, promoting an added+removed pair into one "changed" row;
 *   3. leftovers whose text matches exactly somewhere else were reordered, not
 *      rewritten, so they become "moved".
 * A single fuzzy-scored alignment would instead trade a real pair of edits for a
 * bogus substitution whenever that scores better, which reads as nonsense. Pass 2
 * runs before pass 3 so a reword in place beats an identical match far away.
 *
 * `diffAlignSets` is for SETS - the verifications a version contains - where
 * position means nothing at all. An LCS cannot be used there: it only keeps a
 * MONOTONE run of the matches, so two lists holding the same items in unrelated
 * orders lose every match that "crosses" another, and the band rule then stops
 * pass 2 from recovering them. It matches by identity, then by exact key, then by
 * a global best-first assignment, and is order-blind end to end.
 */

const DIFF_MAX_ITEMS   = 300;    // per side; beyond this we degrade to positional
const DIFF_MAX_BAND    = 4000;   // similarity comparisons per band before windowing
const DIFF_BAND_WINDOW = 8;      // ± positions compared once a band exceeds that
const DIFF_MAX_WORDS   = 400;    // per value; beyond this no inline word diff
const DIFF_MAX_PAIRS   = 40000;  // set alignment: pairs scored before it blocks
const DIFF_BLOCK_SKIP  = 0.25;   // set alignment: tokens in more than this share
                                 // of one side index nothing useful, so they are
                                 // not used to generate candidates

// Similarity at or above which an added+removed pair becomes one "changed" row.
// Tuned per content kind: prose steps tolerate a lower bar than short column
// names, where a low threshold would pair "Video Card" with "Sound Card".
const DIFF_SIM_STEPS   = 0.55;
const DIFF_SIM_ROWS    = 0.5;
const DIFF_SIM_COLUMNS = 0.7;
// Set alignment is scored on a whole record rather than one string, and a wrong
// pair there is far more expensive to read than a missing one (it claims two
// unrelated verifications are the same work), so the bar is higher.
const DIFF_SIM_SETS    = 0.62;
// DIFF_SET_MARGIN breaks TIES, and is deliberately tiny. It is tempting to make it
// a confidence band - "only pair when clearly better than the runner-up" - but that
// cascades: a pair refused for being close keeps its counterpart reserved, which
// then blocks the next-best pair, and so on down the list. Measured over a battery
// of renames on real versions, raising it to 0.08 lost nine correct pairs and
// prevented no wrong one; at 0.01 a genuine tie ("Delay test" against both "Delay
// test alpha" and "Delay test bravo") is still refused, which is all it is for.
// Telling near-identical titles apart is the numeric guard's and the threshold's
// job, not this one's.
const DIFF_SET_MARGIN  = 0.01;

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

/** Sorensen-Dice coefficient over two multisets, each token optionally weighted.
 *  Without weights every token counts 1 and this is the plain coefficient. */
function diffDice(a, b, weights) {
  let inter = 0, na = 0, nb = 0;
  const w = weights ? (t => weights.get(t) ?? 1) : (() => 1);
  for (const [g, n] of a) na += w(g) * n;
  for (const [g, n] of b) {
    nb += w(g) * n;
    const x = a.get(g);
    if (x) inter += w(g) * Math.min(x, n);
  }
  if (!na && !nb) return 1;
  return (na + nb) ? (2 * inter) / (na + nb) : 0;
}

/**
 * Everything needed to score one string, computed once.
 *
 * diffSimilarity used to re-derive the key, the word counts and the bigram map on
 * every call while alignment scored thousands of pairs - so records now carry
 * their profile and build it on first use instead.
 */
function diffProfile(text) {
  const key = diffKey(text);
  const words = key ? key.split(' ') : [];
  return { key, words, counts: diffCounts(words), bigrams: diffBigrams(key) };
}

/** The profile of a diff record, memoised on the record. */
function diffRecProfile(r) { return r.profile || (r.profile = diffProfile(r.text)); }

/**
 * Content similarity of two profiles, 0..1.
 *
 * Word overlap carries the meaning ("Click OK and wait" vs "Click OK, then
 * wait"); character-bigram overlap rescues short labels and typos ("Video Card"
 * vs "Video card 2"). Both are O(length) - a Levenshtein ratio would be O(n*m)
 * per pair.
 *
 * `weights` (see diffCorpusWeights) applies to the word half only: it says which
 * WORDS carry identity, and character bigrams have no document frequency to
 * weigh in the first place.
 */
function diffSimilarityOf(pa, pb, weights) {
  if (!pa.key && !pb.key) return 1;
  if (!pa.key || !pb.key) return 0;
  if (pa.key === pb.key) return 1;
  return 0.5 * diffDice(pa.counts, pb.counts, weights) + 0.5 * diffDice(pa.bigrams, pb.bigrams);
}

/** Content similarity of two strings, 0..1. */
function diffSimilarity(a, b) { return diffSimilarityOf(diffProfile(a), diffProfile(b)); }

/**
 * Inverse-document-frequency weight per word over a corpus of texts.
 *
 * In a verification catalogue the words that carry identity are the rare ones:
 * "test", "mode" and "report" appear in dozens of titles while "scopeguide"
 * appears in two. Unweighted overlap treats them alike, which is why whole
 * families of titles score alike and a fuzzy pass cannot tell which member of the
 * family it is looking at. log(1 + N/df) leaves common words counting for
 * something (they are still evidence) and lets the rare word decide.
 */
function diffCorpusWeights(texts) {
  const df = new Map();
  let n = 0;
  for (const t of texts || []) {
    n++;
    for (const w of new Set(diffProfile(t).words)) df.set(w, (df.get(w) || 0) + 1);
  }
  const out = new Map();
  for (const [t, d] of df) out.set(t, Math.log(1 + n / d));
  return out;
}

/**
 * True when two token lists both carry numbers and share none of them.
 *
 * "Full Movie - Test 1" and "Full Movie - Test 2" overlap in almost every word
 * and almost every bigram, so no amount of weighting separates them - but the
 * numeral is the whole of their identity. Word overlap cannot see that; this can,
 * and the caller uses it to hold such a pair apart.
 */
function diffNumericConflict(wordsA, wordsB) {
  const na = (wordsA || []).filter(t => /\d/.test(t));
  const nb = (wordsB || []).filter(t => /\d/.test(t));
  if (!na.length || !nb.length) return false;
  const sa = new Set(na);
  return !nb.some(t => sa.has(t));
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
      const pi2 = diffRecProfile(a[i]);
      for (let j = lo; j < hi; j++) {
        const s = diffSimilarityOf(pi2, diffRecProfile(b[j]));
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

// ── Set alignment ─────────────────────────────────────────────────────────────

/**
 * Align two lists whose ORDER CARRIES NO MEANING - the verifications two versions
 * contain, which are a set each and are merely displayed in some sorted order.
 *
 * Four passes, most trustworthy evidence first, and each pass only ever looks at
 * what the previous one left over:
 *
 *  0. THE CALLER'S OWN ANSWER - `opts.pinned` pairs are taken before anything is
 *     computed, and `opts.vetoed` pairs are never taken by any later pass. A person
 *     who has told the screen "these two are the same verification" outranks every
 *     inference in this file.
 *  1. IDENTITY - `opts.identityOf` returns a stable id (a definition id), and two
 *     records carrying the same one are the same record however they are titled.
 *     Nothing may outbid this.
 *  2. EXACT KEY - equal normalised keys, matched as a multiset so that N copies of
 *     one title on the left pair with N on the right. Unlike the LCS in
 *     `diffAlign`, EVERY such pair is taken: there is no ordering to respect, so
 *     nothing is dropped for "crossing".
 *  3. BEST-FIRST ASSIGNMENT - what is left is scored pairwise by `opts.scoreOf`
 *     and taken highest score first, so each pair taken is the best one still
 *     available to both of its sides. Two guards apply:
 *       - `threshold`, the score below which a pair is not a pair at all;
 *       - `margin`, which refuses a TIE. Where two candidates score the same, one
 *         of them is not "the match" and picking either would be arbitrary, so
 *         both sides stay unpaired. See the constant for why it is not larger.
 *
 * There is no 'moved' kind: a set cannot be reordered.
 *
 *   opts.pinned [[i, j], ...]                   pairs the caller insists on
 *   opts.vetoed Set('i|j')                      pairs the caller has ruled out
 *   opts.identityOf(item, i) -> string | null   hard anchor, pass 1
 *   opts.scoreOf(recA, recB) -> 0..1            pass 3 score; defaults to the
 *                                               records' text similarity
 *   opts.blockOf(rec) -> string[]               tokens used to find candidates
 *                                               when the lists are too big to
 *                                               score exhaustively
 * @returns {{kind, li, ri, sim, movedBy, pinned?}[]} - same shape as diffAlign, so
 *   the callers' decoration, counting and jump logic are shared. `pinned` marks a
 *   row the caller asked for, so the UI can say so rather than claim a match.
 */
function diffAlignSets(a, b, opts = {}) {
  a = a || []; b = b || [];
  const {
    threshold = DIFF_SIM_SETS,
    margin = DIFF_SET_MARGIN,
    identityOf = null,
    scoreOf = null,
    blockOf = null,
    pinned = null,
    vetoed = null,
  } = opts;

  const pair = new Map();        // li -> { ri, kind, sim, pinned }
  const takenR = new Set();
  const link = (i, j, kind, sim, byHand) => {
    pair.set(i, { ri: j, kind, sim, pinned: !!byHand });
    takenR.add(j);
  };
  const forbidden = (i, j) => !!vetoed && vetoed.has(`${i}|${j}`);
  const kindOf = (i, j) => (a[i].key === b[j].key ? 'same' : 'changed');

  // Pass 0 - what the caller already decided.
  for (const [i, j] of pinned || []) {
    if (!a[i] || !b[j] || pair.has(i) || takenR.has(j)) continue;
    // The score is carried for information only - a pinned pair is not a claim
    // this file made, so nothing here may overrule or re-rank it.
    const sim = scoreOf ? scoreOf(a[i], b[j]) : diffSimilarityOf(diffRecProfile(a[i]), diffRecProfile(b[j]));
    link(i, j, kindOf(i, j), sim, true);
  }

  // Pass 1 - identity.
  if (identityOf) {
    const byId = new Map();
    b.forEach((r, j) => {
      const id = identityOf(r.item, j);
      if (id && !byId.has(id)) byId.set(id, j);
    });
    a.forEach((r, i) => {
      const id = identityOf(r.item, i);
      const j = id == null ? undefined : byId.get(id);
      if (j === undefined || pair.has(i) || takenR.has(j) || forbidden(i, j)) return;
      link(i, j, kindOf(i, j), 1);
    });
  }

  // Pass 2 - exact keys, as a multiset.
  const byKey = new Map();
  b.forEach((r, j) => {
    if (takenR.has(j) || !r.key) return;
    if (!byKey.has(r.key)) byKey.set(r.key, []);
    byKey.get(r.key).push(j);
  });
  a.forEach((r, i) => {
    if (pair.has(i) || !r.key) return;
    const q = byKey.get(r.key);
    if (!q || !q.length) return;
    // A vetoed counterpart is skipped rather than consumed, so it stays available
    // to whichever left-hand record the caller did not rule out.
    const at = q.findIndex(j => !forbidden(i, j));
    if (at >= 0) link(i, q.splice(at, 1)[0], 'same', 1);
  });

  // Pass 3 - assignment over the leftovers.
  const freeL = [], freeR = [];
  for (let i = 0; i < a.length; i++) if (!pair.has(i)) freeL.push(i);
  for (let j = 0; j < b.length; j++) if (!takenR.has(j)) freeR.push(j);

  if (freeL.length && freeR.length) {
    const score = scoreOf || ((x, y) => diffSimilarityOf(diffRecProfile(x), diffRecProfile(y)));
    const byI = new Map(), byJ = new Map();     // index -> [[s, i, j], ...] desc
    const cands = [];
    const consider = (i, j) => {
      if (forbidden(i, j)) return;
      const s = score(a[i], b[j]);
      if (s < threshold) return;
      const c = [s, i, j];
      cands.push(c);
      if (!byI.has(i)) byI.set(i, []);
      if (!byJ.has(j)) byJ.set(j, []);
      byI.get(i).push(c);
      byJ.get(j).push(c);
    };

    if (freeL.length * freeR.length <= DIFF_MAX_PAIRS) {
      for (const i of freeL) for (const j of freeR) consider(i, j);
    } else {
      // Too many pairs to score them all. Only records sharing a token can plausibly
      // clear the threshold, so an inverted index generates the candidates - and
      // tokens common to a large share of one side are skipped, because a posting
      // list that long identifies nothing (it is "test", not "scopeguide").
      const inv = new Map();
      for (const j of freeR) {
        for (const t of new Set(blockOf ? blockOf(b[j]) : diffRecProfile(b[j]).words)) {
          if (!inv.has(t)) inv.set(t, []);
          inv.get(t).push(j);
        }
      }
      const cap = Math.max(64, Math.floor(freeR.length * DIFF_BLOCK_SKIP));
      for (const i of freeL) {
        const seen = new Set();
        for (const t of new Set(blockOf ? blockOf(a[i]) : diffRecProfile(a[i]).words)) {
          const posting = inv.get(t);
          if (!posting || posting.length > cap) continue;
          for (const j of posting) if (!seen.has(j)) { seen.add(j); consider(i, j); }
        }
      }
    }

    // Highest score first; ties broken by index so the result never depends on
    // Map iteration order.
    cands.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
    // The best score still on offer to one side, ignoring the pair being weighed.
    const bestAlt = (list, self) => {
      let best = 0;
      for (const c of list || []) {
        if (c === self || pair.has(c[1]) || takenR.has(c[2])) continue;
        if (c[0] > best) best = c[0];
      }
      return best;
    };
    // A pair refused as a tie is not revisited if its rival is later taken by
    // someone else. With a margin this small that means an exact tie, where leaving
    // both sides unpaired was the answer anyway.
    for (const c of cands) {
      const [s, i, j] = c;
      if (pair.has(i) || takenR.has(j)) continue;
      if (s - Math.max(bestAlt(byI.get(i), c), bestAlt(byJ.get(j), c)) < margin) continue;
      link(i, j, 'changed', s);
    }
  }

  // Display order. Order is not content, so no sequence is "correct" - but the
  // left column should read in its own order, and a right-only record should
  // appear where it sits on the RIGHT rather than be swept to the end.
  const rows = [];
  const rowOfRight = new Map();
  for (let i = 0; i < a.length; i++) {
    const p = pair.get(i);
    rows.push(p
      ? { kind: p.kind, li: i, ri: p.ri, sim: p.sim, movedBy: 0, pinned: p.pinned }
      : { kind: 'removed', li: i, ri: null, sim: 0, movedBy: 0 });
    if (p) rowOfRight.set(p.ri, rows.length - 1);
  }
  const after = new Map();          // row index -> right-only indices to follow it
  let anchor = -1;                  // -1 = before every row
  for (let j = 0; j < b.length; j++) {
    if (rowOfRight.has(j)) { anchor = rowOfRight.get(j); continue; }
    if (!after.has(anchor)) after.set(anchor, []);
    after.get(anchor).push(j);
  }
  const out = [];
  const addedRow = j => ({ kind: 'added', li: null, ri: j, sim: 0, movedBy: 0 });
  for (const j of after.get(-1) || []) out.push(addedRow(j));
  rows.forEach((r, k) => {
    out.push(r);
    for (const j of after.get(k) || []) out.push(addedRow(j));
  });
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
    DIFF_MAX_ITEMS, DIFF_MAX_WORDS, DIFF_MAX_PAIRS,
    DIFF_SIM_STEPS, DIFF_SIM_ROWS, DIFF_SIM_COLUMNS, DIFF_SIM_SETS, DIFF_SET_MARGIN,
    diffNorm, diffKey, diffWords, diffLcsPairs,
    diffProfile, diffRecProfile, diffCorpusWeights, diffNumericConflict,
    diffSimilarity, diffSimilarityOf, diffDice,
    diffRecords, diffAlign, diffAlignPositional, diffAlignAnchored, diffAlignSets,
    diffWordOps, diffSideSpans, diffChangeRatio,
  };
}

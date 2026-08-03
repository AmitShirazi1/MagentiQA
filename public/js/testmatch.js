/**
 * testmatch.js - deciding which of two versions' verifications are the same work.
 *
 * The Compare Versions screen lines up the verifications two versions contain.
 * When both versions belong to one project that is trivial - they link the very
 * same rows in `tests`, so identity settles it. Across projects nothing is shared:
 * the two sides hold separate records, separate Test IDs, and the only evidence
 * that VT-0173 here and VT-0216 there are the same verification is what they say.
 *
 * This file is that judgement, kept out of the page (which is DOM work) and out of
 * textdiff.js (which knows nothing about verifications). It is pure, so it can be
 * tested directly - see `npm test`.
 *
 * The rules, in the order they are applied, most trustworthy evidence first:
 *
 *   1. IDENTITY - the same definition row on both sides is the same verification,
 *      whatever it is titled. Never outbid.
 *   2. EQUAL TITLES - matched as a multiset, so two verifications sharing a title
 *      on the left pair with two on the right.
 *   3. SCORE - the weighted field comparison below, assigned globally and only
 *      where a pair also beats its own runner-up.
 *
 * Order is never consulted. A version's scope is a set; the screen happens to sort
 * it by Test ID, and two versions number their verifications independently, so any
 * order-sensitive alignment (an LCS, a positional walk) discards genuine matches
 * for "crossing" - which is exactly the bug this file was written to end.
 */

// The browser loads textdiff.js as a script before this one; Node has to be told.
if (typeof window === 'undefined' && typeof require !== 'undefined') {
  Object.assign(global, require('./textdiff.js'));
}

/**
 * How much each field is allowed to say, and the shape matters more than the
 * numbers:
 *
 *  - THE TITLE DECIDES. It is the only field authored to identify the
 *    verification. Everything else is corroboration, so it is capped at `support`
 *    of the score and can never lift a title that failed `titleGate`: a shared tag
 *    and a familiar-looking step list are true of whole families of verifications
 *    at once ("hardware, connection quality" covers eight of them), and letting
 *    that outvote the title is how a diff starts pairing unrelated work.
 *
 *  - SUPPORTING FIELDS ARE WEIGHTED BY HOW MUCH THEY NARROW THINGS DOWN.
 *    `sourceFile` is near-unique per verification, so it is the strongest of them;
 *    tags are one of a dozen values; `type` is one of two and only breaks ties.
 *    A field missing on either side is left out of the average rather than scored
 *    zero - silence is not disagreement.
 */
const TM = {
  titleGate: 0.45,      // below this the titles are not the same verification, full stop
  support: 0.25,        // share of the final score the supporting fields may carry
  weights: { source: 1.4, tags: 1, steps: 0.8, type: 0.4 },
  numericPenalty: 0.55, // applied when the titles' numbers disagree outright
  stepChars: 2000,      // step text scored per verification; beyond that it is boilerplate
};

function tmTags(raw) {
  return String(raw ?? '').split(',').map(t => diffKey(t)).filter(Boolean);
}

/**
 * Everything tmScore needs about one verification.
 *
 * `def` carries the LIVE, editable title/tags/type, so retitling a verification on
 * screen re-pairs it. `test` is the read-only catalogue row, for the corroborating
 * fields. Step and source profiles are built on first use: the title gate rejects
 * almost every candidate pair, and bigram-profiling ninety step lists that will
 * never be looked at is the one genuinely expensive thing here.
 */
function tmProfile(def = {}, test = {}) {
  return {
    title: diffProfile(def.title || ''),
    tags: new Set(tmTags(def.tags)),
    type: def.type || 'STANDARD',
    sourceText: test.sourceFile || '',
    stepsText: (test.steps || [])
      .map(s => `${s.action || ''} ${s.expectedResult || ''}`).join(' ').slice(0, TM.stepChars),
  };
}

function tmLazy(p, field) {
  const at = `_${field}`;
  return p[at] || (p[at] = diffProfile(p[`${field}Text`]));
}

function tmJaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

/** 0 when these two are not the same verification; otherwise how sure we are. */
function tmScore(A, B, weights) {
  let title = diffSimilarityOf(A.title, B.title, weights);
  // "Full Movie - Test 1" and "Full Movie - Test 2" share every word but the one
  // that identifies them, and no amount of weighting separates those two.
  if (diffNumericConflict(A.title.words, B.title.words)) title *= TM.numericPenalty;
  if (title < TM.titleGate) return 0;

  const w = TM.weights, support = [];
  if (A.sourceText && B.sourceText) support.push([w.source, diffSimilarityOf(tmLazy(A, 'source'), tmLazy(B, 'source'))]);
  if (A.tags.size || B.tags.size)   support.push([w.tags, tmJaccard(A.tags, B.tags)]);
  if (A.stepsText && B.stepsText)   support.push([w.steps, diffSimilarityOf(tmLazy(A, 'steps'), tmLazy(B, 'steps'))]);
  // Type is one of two values, so it can only ever break a tie between fields that
  // actually say something - on its own, "both are STANDARD" is not corroboration.
  if (support.length) support.push([w.type, A.type === B.type ? 1 : 0]);

  // Nothing to corroborate with: the title is then the whole of the evidence, and
  // the score is that similarity rather than an arbitrary bonus or penalty.
  const wsum = support.reduce((n, [x]) => n + x, 0);
  const corroboration = wsum ? support.reduce((n, [x, v]) => n + x * v, 0) / wsum : title;
  return (1 - TM.support) * title + TM.support * corroboration;
}

/**
 * Align two versions' verification lists.
 *
 * Word weights are IDF over both sides' titles (diffCorpusWeights), so the word
 * that tells this verification apart from its neighbours counts for more than the
 * word every title in the suite shares - "scopeguide" over "test".
 *
 * `pinned` and `vetoed` are the reader's own corrections - pairs they joined by hand
 * and pairs they pulled apart - given as [leftId, rightId] using the same ids
 * `identityOf` returns, because indices do not survive a reload and ids do. An
 * entry naming a verification that is no longer on its side is ignored, which is
 * what makes a correction safe to keep across a save.
 *
 *   @param leftItems / rightItems  the screen's row items, any shape
 *   @param lookup.identityOf(item) stable id shared by the same record (definition id)
 *   @param lookup.defOf(item)      { title, tags, type } - live, editable values
 *   @param lookup.testOf(item)     catalogue row - sourceFile, steps
 *   @param lookup.pinned           [[leftId, rightId], ...] - pair these, whatever the score
 *   @param lookup.vetoed           [[leftId, rightId], ...] - never pair these
 *   @returns diffAlignSets rows: {kind, li, ri, sim, movedBy, pinned}[]
 */
function tmAlignVerifications(leftItems, rightItems, lookup = {}) {
  const { identityOf = null, defOf = () => ({}), testOf = () => ({}),
          pinned = [], vetoed = [] } = lookup;
  const titleOf = it => defOf(it)?.title || '';
  const recs = items => diffRecords(items, titleOf, it => diffKey(titleOf(it)));
  const L = recs(leftItems), R = recs(rightItems);
  for (const r of [...L, ...R]) r.match = tmProfile(defOf(r.item), testOf(r.item));

  // id -> index, per side, for translating the reader's corrections.
  const indexOf = list => {
    const m = new Map();
    if (identityOf) list.forEach((r, i) => { const id = identityOf(r.item); if (id != null && !m.has(id)) m.set(id, i); });
    return m;
  };
  const li = indexOf(L), ri = indexOf(R);
  const toIndices = list => (list || [])
    .map(([l, r]) => [li.get(l), ri.get(r)])
    .filter(([i, j]) => i !== undefined && j !== undefined);

  const weights = diffCorpusWeights([...L, ...R].map(r => r.text));
  return diffAlignSets(L, R, {
    identityOf: identityOf ? (item => identityOf(item)) : null,
    scoreOf: (x, y) => tmScore(x.match, y.match, weights),
    pinned: toIndices(pinned),
    vetoed: new Set(toIndices(vetoed).map(([i, j]) => `${i}|${j}`)),
  });
}

/**
 * Rank candidates for one verification, best first - what the "Pair with…" picker
 * offers. The same scorer the automatic pass uses, so the order the reader is shown
 * is the order the matcher itself would have considered, and a candidate it rejected
 * is still offered (with its score) rather than hidden: the reader knows things the
 * titles do not say.
 *
 *   @returns [{ item, score }] - score 0 where the matcher saw no resemblance
 */
function tmRankCandidates(item, candidates, lookup = {}) {
  const { defOf = () => ({}), testOf = () => ({}) } = lookup;
  const all = [item, ...candidates];
  const weights = diffCorpusWeights(all.map(it => defOf(it)?.title || ''));
  const profileOf = it => tmProfile(defOf(it), testOf(it));
  const self = profileOf(item);
  return candidates
    .map(c => ({ item: c, score: tmScore(self, profileOf(c), weights) }))
    .sort((x, y) => y.score - x.score);
}

// Node (the tests) requires this file; the browser just loads it as a script and
// picks the functions up off window.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TM, tmTags, tmProfile, tmJaccard, tmScore, tmAlignVerifications, tmRankCandidates };
}

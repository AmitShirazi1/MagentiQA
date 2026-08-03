/**
 * scripts/test-diff.js - tests for the diff engine and the verification matcher.
 *
 * `npm test`. These two modules decide what the Compare pages show, they are pure
 * functions with no DOM and no database, and a silent regression in either reads
 * as a plausible-looking diff rather than as a crash - so they are the one part of
 * this app that is worth testing directly.
 *
 * Run with Node's own test runner; no dev dependency.
 */

const { test } = require('node:test');
const assert = require('node:assert');

const TD = require('../public/js/textdiff.js');
Object.assign(global, TD);
const TM = require('../public/js/testmatch.js');
const { tmAlignVerifications, tmScore, tmProfile } = TM;

// ── Helpers ───────────────────────────────────────────────────────────────────

const recs = list => TD.diffRecords(list, s => s);
/** The set of (left title, right title) pairs an alignment produced. */
const pairsOf = (rows, L, R, key = x => x.title) => rows
  .filter(r => r.li != null && r.ri != null)
  .map(r => `${key(L[r.li])}|${key(R[r.ri])}`)
  .sort();
const kindsOf = rows => rows.map(r => r.kind).join(',');

/**
 * Verification items for tmAlignVerifications. Definition ids are unique per
 * suite, as they are across two projects - so nothing pairs by identity here
 * unless a test says so, and the matching itself is what is under test.
 */
let _suiteN = 0;
function suite(defs) {
  const s = ++_suiteN;
  return defs.map((d, i) => ({ id: d.id || `s${s}-def-${i}`, ...d }));
}
function lookup(withIdentity = true) {
  return {
    identityOf: withIdentity ? (it => it.id) : null,
    defOf: it => ({ title: it.title, tags: it.tags || '', type: it.type || 'STANDARD' }),
    testOf: it => ({ sourceFile: it.sourceFile || '', steps: it.steps || [] }),
  };
}

// ── Normalisation and similarity ──────────────────────────────────────────────

test('diffKey ignores case, punctuation and spacing', () => {
  assert.equal(TD.diffKey('  Full Movie -  Test 1 '), TD.diffKey('full movie: test 1'));
  assert.notEqual(TD.diffKey('Test 1'), TD.diffKey('Test 2'));
});

test('diffSimilarity is 1 for equal keys, 0 when one side is empty', () => {
  assert.equal(TD.diffSimilarity('Report Button', 'report  button!'), 1);
  assert.equal(TD.diffSimilarity('', 'anything'), 0);
  assert.equal(TD.diffSimilarity('', ''), 1);
});

test('diffSimilarity is unchanged by the profile refactor', () => {
  // The pre-refactor formula, spelled out.
  const legacy = (a, b) => {
    const ka = TD.diffKey(a), kb = TD.diffKey(b);
    if (!ka && !kb) return 1;
    if (!ka || !kb) return 0;
    if (ka === kb) return 1;
    const counts = s => { const m = new Map(); for (const t of s.split(' ')) m.set(t, (m.get(t) || 0) + 1); return m; };
    const bigrams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
    return 0.5 * TD.diffDice(counts(ka), counts(kb)) + 0.5 * TD.diffDice(bigrams(ka), bigrams(kb));
  };
  for (const [a, b] of [
    ['Click OK and wait', 'Click OK, then wait'], ['Video Card', 'Video card 2'],
    ['Delay test 4K', 'Delay test FHD'], ['DisplayPort to SDI test', 'DisplayPort to HDMI test'],
  ]) assert.equal(TD.diffSimilarity(a, b), legacy(a, b), `${a} / ${b}`);
});

test('corpus weights favour the rare word over the common one', () => {
  const titles = ['Report Button', 'Report Configuration', 'Report in Full Screen', 'Endoscope with Scopeguide'];
  const w = TD.diffCorpusWeights(titles);
  assert.ok(w.get('scopeguide') > w.get('report'), 'rare token must weigh more');
});

test('numeric conflict sees a family member, and only when both sides number themselves', () => {
  const words = s => TD.diffProfile(s).words;
  assert.equal(TD.diffNumericConflict(words('Full Movie - Test 1'), words('Full Movie - Test 2')), true);
  assert.equal(TD.diffNumericConflict(words('Full Movie - Test 1'), words('Full Movie - Test 1')), false);
  assert.equal(TD.diffNumericConflict(words('Delay test'), words('Delay test 4K')), false);
  assert.equal(TD.diffNumericConflict(words('Update to 1.19.0EU'), words('Update to 1.19.0PL')), true);
});

// ── Sequence alignment (steps, setups) must be untouched ──────────────────────

test('diffAlign keeps unchanged rows aligned around an insertion', () => {
  const rows = TD.diffAlign(recs(['a', 'b', 'c']), recs(['a', 'x', 'b', 'c']));
  assert.equal(kindsOf(rows), 'same,added,same,same');
});

test('diffAlign pairs a reworded row rather than adding and removing it', () => {
  const rows = TD.diffAlign(
    recs(['Open the report', 'Close the app']),
    recs(['Open the report screen', 'Close the app']),
    { threshold: TD.DIFF_SIM_STEPS });
  assert.equal(kindsOf(rows), 'changed,same');
  assert.ok(rows[0].sim >= TD.DIFF_SIM_STEPS);
});

test('diffAlign reports a reorder as a move, and can be told not to', () => {
  const a = recs(['one', 'two', 'three']), b = recs(['three', 'one', 'two']);
  assert.ok(TD.diffAlign(a, b).some(r => r.kind === 'moved'));
  assert.ok(!TD.diffAlign(a, b, { pairMoves: false }).some(r => r.kind === 'moved'));
});

test('diffAlign degrades to positional beyond its cap instead of hanging', () => {
  const big = n => recs(Array.from({ length: n }, (_, i) => `step ${i}`));
  const rows = TD.diffAlign(big(TD.DIFF_MAX_ITEMS + 1), big(TD.DIFF_MAX_ITEMS + 1));
  assert.equal(rows.length, TD.DIFF_MAX_ITEMS + 1);
  assert.ok(rows.every(r => r.kind === 'same'));
});

// ── Set alignment ─────────────────────────────────────────────────────────────

test('diffAlignSets pairs every equal key regardless of order (the reported bug)', () => {
  // Two versions holding the same four verifications, each sorted by its own IDs.
  const L = recs(['About Button', 'Crop Calculation', 'Full Movie - Test 1', 'Disconnect Input']);
  const R = recs(['Disconnect Input', 'Full Movie - Test 1', 'About Button', 'Crop Calculation']);
  const rows = TD.diffAlignSets(L, R);
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 4);
  assert.ok(rows.every(r => r.kind === 'same'));

  // The sequence aligner is what could not do this.
  const seq = TD.diffAlign(L, R, { pairMoves: false });
  assert.ok(seq.filter(r => r.li != null && r.ri != null).length < 4, 'LCS should be the weaker one here');
});

test('diffAlignSets matches duplicate titles as a multiset', () => {
  const rows = TD.diffAlignSets(recs(['dup', 'dup', 'other']), recs(['dup', 'dup']));
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 2);
  assert.equal(rows.filter(r => r.kind === 'removed').length, 1);
});

test('diffAlignSets never emits a move', () => {
  const rows = TD.diffAlignSets(recs(['a', 'b']), recs(['b', 'a']));
  assert.ok(!rows.some(r => r.kind === 'moved'));
});

test('diffAlignSets lets identity beat a closer-looking title', () => {
  const L = TD.diffRecords([{ id: 'x', t: 'Renamed entirely' }], r => r.t);
  const R = TD.diffRecords([{ id: 'y', t: 'Renamed entirely' }, { id: 'x', t: 'Old name' }], r => r.t);
  const rows = TD.diffAlignSets(L, R, { identityOf: it => it.id });
  const paired = rows.find(r => r.li === 0);
  assert.equal(paired.ri, 1, 'must pair with the same record, not the same words');
  assert.equal(paired.kind, 'changed');
});

test('diffAlignSets places a right-only row next to its right-hand neighbour', () => {
  const L = recs(['a', 'b', 'c']);
  const R = recs(['a', 'NEW', 'b', 'c']);
  const rows = TD.diffAlignSets(L, R);
  assert.equal(kindsOf(rows), 'same,added,same,same');
  assert.equal(rows[1].ri, 1);
});

test('diffAlignSets refuses an ambiguous pair rather than guessing', () => {
  // One left row, two equally-plausible right rows: no pair is honest.
  const L = recs(['Delay test']);
  const R = recs(['Delay test alpha', 'Delay test bravo']);
  const rows = TD.diffAlignSets(L, R, { threshold: 0.3 });
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 0);
});

test('diffAlignSets still pairs when one candidate is clearly best', () => {
  const rows = TD.diffAlignSets(recs(['Report Button Availability']),
    recs(['Report Button Availability check', 'Entirely different thing']), { threshold: 0.5 });
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 1);
});

test('a merely-close rival does not block a pair, and does not cascade', () => {
  // The margin refuses ties, not close calls. If it were a confidence band, the
  // weak rival below would block the strong pair, whose counterpart would then stay
  // reserved and block the next pair too - which measurably cost real matches.
  const L = recs(['Cecum Detection and Snapshots', 'Cecum Detection']);
  const R = recs(['Cecum Detection and Snapshots test', 'Cecum Detection test']);
  const rows = TD.diffAlignSets(L, R, { threshold: 0.5 });
  assert.deepEqual(pairsOf(rows, L, R, r => r.text), [
    'Cecum Detection and Snapshots|Cecum Detection and Snapshots test',
    'Cecum Detection|Cecum Detection test',
  ].sort());
});

test('diffAlignSets blocks candidate generation on large inputs and stays fast', () => {
  const n = 700;                                     // 490k pairs - past DIFF_MAX_PAIRS
  const L = recs(Array.from({ length: n }, (_, i) => `verification alpha${i} of the suite`));
  const R = recs(Array.from({ length: n }, (_, i) => `verification alpha${n - 1 - i} of the suite`));
  const t0 = process.hrtime.bigint();
  const rows = TD.diffAlignSets(L, R);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.equal(rows.filter(r => r.kind === 'same').length, n, 'exact matches survive reversal');
  assert.ok(ms < 2000, `expected well under 2s, took ${ms.toFixed(0)}ms`);
});

// ── Pairing the caller insists on, or rules out ────────────────────────────────

test('a pinned pair outranks identity, an equal title and every score', () => {
  const L = TD.diffRecords([{ id: 'x', t: 'Report Button' }], r => r.t);
  const R = TD.diffRecords([{ id: 'x', t: 'Report Button' }, { id: 'z', t: 'Nothing alike at all' }], r => r.t);
  const rows = TD.diffAlignSets(L, R, { identityOf: it => it.id, pinned: [[0, 1]] });
  const p = rows.find(r => r.li === 0);
  assert.equal(p.ri, 1);
  assert.equal(p.pinned, true);
  assert.equal(p.kind, 'changed');
  // The record that identity would have taken is now simply absent from the left.
  assert.ok(rows.some(r => r.kind === 'added' && r.ri === 0));
});

test('a pinned pair reports the score without being ranked by it', () => {
  const L = recs(['Open the report screen']);
  const R = recs(['Open the report screen slowly']);
  const [row] = TD.diffAlignSets(L, R, { pinned: [[0, 0]], threshold: 0.99 });
  assert.equal(row.pinned, true);
  assert.ok(row.sim > 0 && row.sim < 1, 'the score is carried for the UI to show');
});

test('an out-of-range pin is ignored rather than throwing', () => {
  const rows = TD.diffAlignSets(recs(['a']), recs(['a']), { pinned: [[0, 7], [9, 0]] });
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 1);
  assert.equal(rows[0].pinned, false);
});

test('a vetoed pair is refused by identity, by equal title and by score', () => {
  const L = TD.diffRecords([{ id: 'x', t: 'Report Button' }], r => r.t);
  const R = TD.diffRecords([{ id: 'x', t: 'Report Button' }], r => r.t);
  const rows = TD.diffAlignSets(L, R, { identityOf: it => it.id, vetoed: new Set(['0|0']) });
  // Two one-sided rows. The right-only one leads, having no pair to sit after.
  assert.equal(kindsOf(rows), 'added,removed');
});

test('a veto frees the counterpart for another left-hand record', () => {
  // Two identical titles on the left, one on the right, and the FIRST is vetoed:
  // the second must still get it rather than the queue being consumed.
  const L = recs(['Delay test', 'Delay test']);
  const R = recs(['Delay test']);
  const rows = TD.diffAlignSets(L, R, { vetoed: new Set(['0|0']) });
  const paired = rows.filter(r => r.li != null && r.ri != null);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].li, 1);
});

test('pinning and vetoing travel by id through tmAlignVerifications', () => {
  const L = suite([{ id: 'l1', title: 'Start Session' }, { id: 'l2', title: 'About Button' }]);
  const R = suite([{ id: 'r1', title: 'Open demo session' }, { id: 'r2', title: 'About Button' }]);
  const rows = tmAlignVerifications(L, R, {
    ...lookup(), pinned: [['l1', 'r1']], vetoed: [['l2', 'r2']],
  });
  assert.deepEqual(pairsOf(rows, L, R), ['Start Session|Open demo session']);
  assert.ok(rows.find(r => r.li != null && r.ri != null).pinned);
  assert.equal(rows.filter(r => r.li == null || r.ri == null).length, 2, 'the vetoed pair is two rows');
});

test('a correction naming a verification that is gone is ignored', () => {
  const L = suite([{ id: 'l1', title: 'About Button' }]);
  const R = suite([{ id: 'r1', title: 'About Button' }]);
  const rows = tmAlignVerifications(L, R, {
    ...lookup(), pinned: [['deleted', 'r1'], ['l1', 'deleted']], vetoed: [['deleted', 'deleted']],
  });
  assert.deepEqual(pairsOf(rows, L, R), ['About Button|About Button']);
});

// ── Verification matching ─────────────────────────────────────────────────────

test('tmAlignVerifications lines up identical titles across projects', () => {
  const L = suite([
    { title: 'Full Movie - Test 1', tags: 'procedure movies' },
    { title: 'About Button', tags: 'online mode' },
  ]);
  const R = suite([
    { title: 'About Button', tags: 'online mode' },
    { title: 'Full Movie - Test 1', tags: 'procedure movies' },
  ]);
  const rows = tmAlignVerifications(L, R, lookup());
  assert.deepEqual(pairsOf(rows, L, R),
    ['About Button|About Button', 'Full Movie - Test 1|Full Movie - Test 1']);
});

test('tmAlignVerifications pairs a renamed verification with its original', () => {
  const L = suite([{ title: 'Report Button Availability', tags: 'report', sourceFile: 'report button availability.docx' }]);
  const R = suite([{ title: 'Report Button Availability Test', tags: 'report', sourceFile: 'report button availability.docx' }]);
  const rows = tmAlignVerifications(L, R, lookup());
  const p = rows.find(r => r.li != null && r.ri != null);
  assert.ok(p, 'a rename must still line up');
  assert.ok(p.sim < 1 && p.sim >= TD.DIFF_SIM_SETS, `sim ${p.sim} should read as a fuzzy match`);
});

test('tmAlignVerifications keeps numbered family members apart', () => {
  const L = suite([{ title: 'Full Movie - Test 5', tags: 'procedure movies' }]);
  const R = suite([{ title: 'Full Movie - Test 9', tags: 'procedure movies' }]);
  const rows = tmAlignVerifications(L, R, lookup());
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 0);
});

test('tmAlignVerifications prefers the exact title when a variant is also present', () => {
  const L = suite([{ title: 'Delay test 4K', tags: 'hardware' }]);
  const R = suite([
    { title: 'Delay test 4K - Magewell', tags: 'hardware' },
    { title: 'Delay test 4K', tags: 'hardware' },
  ]);
  const rows = tmAlignVerifications(L, R, lookup());
  assert.deepEqual(pairsOf(rows, L, R), ['Delay test 4K|Delay test 4K']);
  assert.equal(rows.filter(r => r.kind === 'added').length, 1);
});

test('shared tags and familiar steps cannot pair two unrelated verifications', () => {
  const steps = [{ action: 'Start a session and open the report screen', expectedResult: 'The report opens' }];
  const L = suite([{ title: 'Cecum Detection and Snapshots', tags: 'report', steps }]);
  const R = suite([{ title: 'Run system for a long time', tags: 'report', steps }]);
  const rows = tmAlignVerifications(L, R, lookup());
  assert.equal(rows.filter(r => r.li != null && r.ri != null).length, 0);
});

test('corroborating fields raise a plausible title, but cannot rescue a hopeless one', () => {
  const score = (a, b, extraA = {}, extraB = {}) => tmScore(
    tmProfile({ title: a, tags: extraA.tags }, { sourceFile: extraA.src }),
    tmProfile({ title: b, tags: extraB.tags }, { sourceFile: extraB.src }),
    TD.diffCorpusWeights([a, b]));
  const backing = { tags: 'hardware, connection quality', src: 'disconnect input.docx' };

  // Close enough to be the same verification: the shared source file and tags help.
  const bare = score('Disconnect Input', 'Disconnect Input Test');
  const backed = score('Disconnect Input', 'Disconnect Input Test', backing, backing);
  assert.ok(bare > 0 && backed > bare, `support must raise a plausible pair (${bare} -> ${backed})`);

  // Nowhere near the same verification: identical tags and source change nothing.
  assert.equal(score('Report Configuration', 'German Translation', backing, backing), 0);
});

test('tmAlignVerifications is symmetric in what it pairs', () => {
  const A = suite([{ title: 'About Button' }, { title: 'Crop Calculation' }, { title: 'Frames Per Second' }]);
  const B = suite([{ title: 'Crop Calculation' }, { title: 'Frames Per Second' }, { title: 'New Thing' }]);
  const fwd = pairsOf(tmAlignVerifications(A, B, lookup()), A, B);
  const rev = pairsOf(tmAlignVerifications(B, A, lookup()), B, A).map(s => s.split('|').reverse().join('|')).sort();
  assert.deepEqual(fwd, rev);
});

test('tmAlignVerifications handles an empty side', () => {
  const L = suite([{ title: 'Only here' }]);
  assert.equal(kindsOf(tmAlignVerifications(L, [], lookup())), 'removed');
  assert.equal(kindsOf(tmAlignVerifications([], L, lookup())), 'added');
  assert.equal(tmAlignVerifications([], [], lookup()).length, 0);
});

// ── Word-level diff ───────────────────────────────────────────────────────────

test('diffWordOps marks only what changed, and each side keeps its own spelling', () => {
  const ops = TD.diffWordOps('Click the OK button', 'Click the Cancel button');
  assert.equal(TD.diffSideSpans(ops, 'left').map(s => s.text).join(''), 'Click the OK button');
  assert.equal(TD.diffSideSpans(ops, 'right').map(s => s.text).join(''), 'Click the Cancel button');
  assert.deepEqual(TD.diffSideSpans(ops, 'left').filter(s => s.changed).map(s => s.text), ['OK']);
});

test('diffWordOps treats re-wrapping as no change', () => {
  const ops = TD.diffWordOps('one two\nthree', 'one   two three');
  assert.ok(ops.every(o => o.op === 0));
});

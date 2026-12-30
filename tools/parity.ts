import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { load } from '../engine/host';
const cases = new Map([
  ['@context\t"f"\t"f"', 'ok'],
  ['@context\t"f"', 'invalid'],
  ['@context\t"f"\t"f"\tbad', 'invalid'],
  ['@context\t"f"\t"f"\t-""\t-""\t+""', 'ok\t=""\t-""'],
  ['@context\t"f"\t"f"\t-"x"\t+"x"\t+"x"', 'ok\t="x"\t+"x"'],
  ['@context\t"f"\t"g"\t-"x : ℕ"\t+"x : ℕ"', 'ok\t+"x : ℕ"\t-"x : ℕ"'],
  ['@context\t"f"\t"f"\t-"x : ℕ"\t+"x : ℤ"', 'ok\t+"x : ℤ"\t-"x : ℕ"'],
  ['@context\t"f"\t"f"\t-"x"\t-"y"\t-"x"\t-"z"\t+"z"\t+"x"', 'ok\t="z"\t="x"\t-"y"\t-"x"'],
  [
    '@context\t"f"\t"f"\t-"a\\tb"\t+"a\\tb"\t+"join : { inl | inr }"',
    'ok\t="a\\tb"\t+"join : { inl | inr }"',
  ],
  ['@diff\t0\t0', '0\t0\t0'],
  ['@diff\t3\t1', '1\t0\t2'],
  ['@diff\t1\t3', '1\t2\t0'],
  ['@diff\t2\t2', '2\t0\t0'],
  ['@diff\tbad\t1', 'invalid'],
  ['@diff\t1', 'invalid'],
  [
    '@guide\toverflow_add-total\treturns\toverflow_add-total',
    '2\tEstablish the postcondition on normal return.\tShow that the sum fits the result type.',
  ],
  ['@guide\tx\tx\tx', '0\t\t'],
  ['@guide\t\tloop-i-init', '0\tEstablish the invariant before entering the loop.'],
  ['@impact\t0\t1,2\t2\t0,3\t', '0:0,1:0,2:0,3:2,'],
  ['@impact\t1\t1\t1,8\t', '1:1,'],
  ['@impact\t3\t1\t1\t', 'invalid'],
  ['@impact\t0\t1,bad,1,7,1\t0,0', '0:0,1:0,'],
  ['@impact\t2\t\t3\t2,1,0,0\t0', '2:2,1:2,0:2,3:1,'],
  ['add_scaled-asm-by_hand\tadd_scaled', '5\tadd_scaled'],
  ['impl-Node-sum-at-sum-requires\timpl-Node-sum', '12\timpl-Node-sum'],
  ['@step\toverflow_add-total', '+\ttotal'],
  ['@step\toverflow_sub-i', '-\ti'],
  ['@step\toverflow_mul-j', '*\tj'],
  ['@step\tunrecognized', '0'],
  ['@path\texpr::impl UnOp::eval', 'expr-impl-UnOp-eval'],
  ['@path\timpl Ord for Point as ByX::cmp', 'impl-Ord-for-Point-as-ByX-cmp'],
  ['a-b-returns-goal\ta\ta-b', '255'],
  ['sum-needs\tassume\tsum2', '0'],
  ['f--goal\tf', '0'],
  ['foo-needs\tfoo\tfoo\tbar', '255'],
  ['foo-needs\tfoo\tfoo\tfoo', '255'],
  ['loop-i.invariant\tloop-i', '11\tloop-i'],
]);
for (const owner of ['x', 'impl-Node-sum', 'expr-impl-BinOp-eval', 'loop-index', '𝓁']) {
  for (const [i, suffix] of [
    '',
    '-needs',
    '-given',
    '-size',
    '-by_hand',
    '-measure',
    '-init',
    '-preserved',
    '-smaller',
    '-returns-goal',
  ].entries()) {
    for (const paths of [[owner], ['other', owner], [owner, 'other'], [owner, owner]]) {
      cases.set(
        [owner + suffix, ...paths].join('\t'),
        paths[0] === paths[1] ? '255' : i + 1 + '\t' + owner,
      );
    }
  }
}
const bundle = ['tool', 'plan', 'inputs', 'tool', 'plan', 'inputs'];
cases.set('@bundle', 'fresh');
cases.set('@bundle\t', 'fresh');
for (const mode of ['verify', 'candidate', 'trace', 'traces', '', 'Generated', 'remaining ']) {
  cases.set(['@bundle', mode, ...bundle].join('\t'), 'fresh');
}
for (const mode of ['generated', 'remaining']) {
  const key = ['@bundle', mode, ...bundle].join('\t');
  cases.set(key, 'reuse');
  cases.set(key + '\t', 'fresh');
  cases.set(key + '\textra', 'fresh');
  cases.set(key.slice(0, key.lastIndexOf('\t')), 'fresh');
  for (let i = 0; i < bundle.length; i++) {
    for (const value of ['', 'different']) {
      const fields = bundle.slice();
      fields[i] = value;
      cases.set(['@bundle', mode, ...fields].join('\t'), 'fresh');
    }
    if (i < 3) {
      const fields = bundle.slice();
      fields[i] = fields[i + 3] = '';
      cases.set(['@bundle', mode, ...fields].join('\t'), 'fresh');
    }
  }
}

// Every directed graph on three vertices, including self-loops. Two hops
// suffice for every shortest path, so the oracle can enumerate by depth.
const vertices = [0, 1, 2];
for (let mask = 0; mask < 512; mask++) {
  const rows = vertices.map((u) => vertices.filter((v) => mask & (1 << (3 * u + v))));
  for (const root of vertices) {
    const parents = new Map([[root, root]]);
    for (const v of rows[root]) parents.set(v, root);
    for (const u of rows[root]) {
      for (const v of rows[u]) if (!parents.has(v)) parents.set(v, u);
    }
    cases.set(
      ['@impact', root, ...rows.map((row) => row.join(','))].join('\t'),
      [...parents].map(([node, parent]) => `${node}:${parent},`).join(''),
    );
  }
}

let seed = 71;
function sample() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed;
}
for (let i = 0; i < 128; i++) {
  const base = sample();
  const current = sample();
  const common = Math.min(base, current);
  cases.set(
    ['@diff', base, current].join('\t'),
    [common, current - common, base - common].join('\t'),
  );
}
// Live revision and owner, issued revision and owner, event, attachment, count.
for (const [event, owner, count, result] of [
  [0, 0, 0, 0], [1, 1, 4, 1], [2, 1, 2, 2], [2, 1, 0, 3],
  [3, 0, 0, 6], [3, 0, 1, 5], [3, 0, 2, 6], [3, 1, 1, 0], [4, 0, 1, 7],
  [1, 0, 1, 0], [2, 0, 0, 0], [9, 0, 1, 0],
]) {
  for (const [live, focus, attached, expected] of [
    [9, owner, 1, result], [10, owner, 1, 0], [9, owner + 1, 1, 0],
    [9, owner, 0, result === 5 ? 4 : result],
  ]) {
    cases.set(['@evidence', live, focus, 9, owner, event, attached, count].join('\t'), String(expected));
  }
}
cases.set('@evidence\t9\t0\t9\t0\t3\t1', 'invalid');
cases.set('@evidence\t9\t0\t9\t0\t3\t1\t1\t1', 'invalid');
cases.set('@evidence\tx\t0\t9\t0\t3\t1\t1', 'invalid');

for (const prior of [0, 1, 2, 3, 4]) for (const event of [0, 1, 2, 3]) {
  for (const same of [0, 1, 2]) for (const verdict of [0, 1, 2, 3, 4, 5, 6, 7]) {
    const next = same !== 1 ? 3 : prior === 0 && event === 1 ? 1
      : prior === 1 && event === 2 && verdict === 5 ? 2 : 3;
    cases.set(['@receipt', prior, event, same, verdict].join('\t'), String(next));
  }
}
cases.set('@receipt\t1\t2\t1', 'invalid');
cases.set('@receipt\t1\t2\t1\t5\t1', 'invalid');
cases.set('@receipt\t1\t2\tx\t5', 'invalid');

for (const missing of [0, 1, 2, 3, 99]) for (const supplied of [0, 1, 2, 3, 99]) {
  for (const choices of [0, 1, 2, 3]) {
    const allowed = choices === 1 && ((missing === 1 && supplied === 1) || (missing === 2 && supplied === 2));
    cases.set(['@preview', missing, supplied, choices].join('\t'), allowed ? 'allow' : 'deny');
  }
}
for (const bad of ['1\t1', '1\t1\t1\t1', 'x\t1\t1', '1\t1\t-1']) cases.set('@preview\t' + bad, 'deny');

for (const count of [0, 1, 2, 17]) for (const sourced of [0, 1]) {
  for (const lower of [0, 2]) for (const upper of [1, 2, 4]) for (const line of [0, 1, 2, 3, 4, 5]) {
    const displayed = line - 1;
    const allowed = count === 1 && sourced === 1 && lower <= displayed && displayed < upper;
    cases.set(['@occurrence', count, sourced, line, lower, upper].join('\t'), allowed ? 'allow' : 'deny');
  }
}
for (const bad of ['1\t1\t1\t0', '1\t2\t1\t0\t1', '1\t1\t-1\t0\t1', '1\t1\t1\t0\t1\t0'])
  cases.set('@occurrence\t' + bad, 'deny');

// Rows index the count (0, 1, 2+) and columns say whether any evidence is uncertain.
for (const [count, row] of [[0, '03'], [1, '13'], [2, '22'], [7, '22'], [65536, '22']] as const)
  for (const flag of [0, 1]) cases.set(['@argument', count, flag].join('\t'), row[flag]);
for (const bad of ['1', '1\t1\t0', '1\t2', 'x\t1', '-1\t0', '1\t'])
  cases.set('@argument\t' + bad, 'invalid');

// Attached, passed, error at the candidate. Only 110 and 101 are decisive.
for (let row = 0; row < 8; row++) {
  const flags = row.toString(2).padStart(3, '0');
  cases.set(['@outcome', ...flags].join('\t'), flags === '110' ? '1' : flags === '101' ? '2' : '0');
  cases.set(['@review', ...flags].join('\t'), row === 7 ? 'allow' : 'deny');
  cases.set(['@rank', ...flags].join('\t'), '01234545'[row]);
}
for (const flags of ['1\t1', '1\t0\t1\t0', '1\t1\t', '1\t2\t1', '1\t1\tfalse', '01\t1\t0'])
  for (const name of ['@outcome', '@rank', '@review']) cases.set(name + '\t' + flags, 'invalid');

for (const expected of [0, 1, 64, 65]) for (const received of [expected, expected + 1]) {
  for (const count of [0, 1, 8, 9]) for (const positions of [0, 1, 2]) for (const source of [0, 1, 2]) {
    const ok = expected >= 1 && expected <= 64 && received === expected &&
      count >= 1 && count <= 8 && positions === 1 && source === 1;
    cases.set(['@trial', expected, received, count, positions, source].join('\t'), ok ? 'allow' : 'deny');
  }
}
cases.set('@trial\t2\t1\t1\t1\t1', 'deny');
cases.set('@trial\t1\t1\t1\t1', 'deny');
cases.set('@trial\t1\t1\t1\t1\t1\t0', 'deny');
cases.set('@trial\t1\tx\t1\t1\t1', 'deny');

// All combinations of matching ticket fields and three independent flags.
const ticket = [3, 9, 2, 7];
for (let mask = 0; mask < 16; mask++) {
  const live = ticket.map((n, i) => n + ((mask >> i) & 1));
  for (const attached of [0, 1, 2]) for (const passed of [0, 1, 2]) for (const apply of [0, 1, 2]) {
    const allowed = mask === 0 && attached === 1 && passed === 1 && apply === 1;
    cases.set(['@candidate', ...live, ...ticket, attached, passed, apply].join('\t'), allowed ? 'allow' : 'deny');
  }
}
for (const index of [0, 2, 3]) {
  const absent = ticket.with(index, 0);
  cases.set(['@candidate', ...absent, ...absent, 1, 1, 1].join('\t'), 'deny');
}
const last = [1, 0, 0xffffffff, 0xffffffff];
const row = ['@candidate', ...last, ...last, 1, 1, 1];
cases.set(row.join('\t'), 'allow');
cases.set(row.with(4, 'invalid').join('\t'), 'deny');
cases.set(row.slice(0, -1).join('\t'), 'deny');
cases.set([...row, 1].join('\t'), 'deny');

// Exhaust overlapping intervals against an independent all-pairs oracle.
for (const point of [0, 1, 2, 3]) {
  const hits: number[][] = [];
  for (let left = 0; left <= point; ++left)
    for (let right = point + 1; right <= 4; ++right) hits.push([left, right]);
  for (const a of hits) for (const b of hits) for (const c of hits) {
    const spans = [a, b, c];
    const winners = spans.filter(([l, r]) => spans.every(([x, y]) => l >= x && r <= y));
    const id = winners.length === 1 ? spans.indexOf(winners[0]) + 1 : 0;
    cases.set(['@cursor', point, ...a, 1, ...b, 2, ...c, 3].join('\t'), String(id));
  }
}
cases.set('@cursor\t3\t0\t9\t1\t3\t4\t0', '0');
cases.set('@cursor\t4294967297\t0\t4294967298\t2', '2');
cases.set('@cursor\t4\t3\t4\t1', 'invalid');
cases.set('@cursor\t0\t1\t2\t1', 'invalid');
cases.set('@cursor\t3\t1\t6', 'invalid');

for (const point of [0, 1, 2, 3, 4]) {
  for (let left = 0; left < 4; ++left) for (let right = left + 1; right <= 4; ++right) {
    const targets = [[0, 0]];
    for (let first = left; first < right; ++first)
      for (let last = first + 1; last <= right; ++last) targets.push([first, last]);
    for (const [first, last] of targets) for (const [lo, hi] of [[left, right], [1, 3], [2, 3]]) {
      const hit = left <= point && point < right;
      const focused = first <= point && point < last;
      const rank = !hit ? 0 : focused ? 2 : lo === left && hi === right ? 1 : 0;
      cases.set(['@origin', point, lo, hi, left, right, first, last].join('\t'), String(rank));
    }
  }
}
cases.set('@origin\t0\t1', 'invalid');
cases.set('@origin\t0\t0\t4\t0\t4\t0\t0\t0', 'invalid');

const input = [...cases.keys()].join('\n') + '\n';
const expected = [...cases.values()].join('\n') + '\n';
const actual = load(process.argv[2])(input);
assert.equal(actual, expected);
if (process.argv[3])
  assert.equal(execFileSync(process.argv[3], [], { input, encoding: 'utf8' }), actual);
console.log(cases.size, 'resolver cases passed', process.argv[3] ? '(native + Wasm)' : '(Wasm)');

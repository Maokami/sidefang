import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureEnvironment } from '../analysis';
import { reviewProofs } from '../proofReview';

type Review = Awaited<ReturnType<typeof reviewProofs>>;
type Inputs = { base: string; head: string; crate: string };
const oid = /^[0-9a-f]{40}$/;
const safePath = (name: string) => name.length <= 512 &&
  name.split('/').every(part => /^[\w.-]+$/.test(part) && !['.', '..', '.git'].includes(part.toLowerCase()));

function git(...args: string[]) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    maxBuffer: 4 * 1024 * 1024, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// Read raw objects to avoid checkout filters, export attributes, links and executable modes.
function materialize(sha: string, dir: string) {
  if (git('rev-parse', '--verify', sha + '^{commit}').toString().trim() !== sha) throw Error('Missing commit');
  const tree = new TextDecoder('utf-8', { fatal: true }).decode(git('ls-tree', '-rzl', '--full-tree', sha));
  const builds = new Map<string, string>();
  let count = 0, remaining = 16 * 1024 * 1024;
  for (const row of tree.split('\0')) {
    if (!row) continue;
    const match = /^100(?:644|755) blob ([0-9a-f]{40}) +([0-9]+)\t(.+)$/u.exec(row);
    if (!match) throw Error('Unsupported tree entry');
    const [, hash, bytes, name] = match;
    const build = /(^|\/)BUILD(?:\.bazel)?$/.test(name);
    if (!build && !/\.(?:rt|antt|rs)$|(^|\/)antt-project\.json$/.test(name)) continue;
    if (!safePath(name) || ++count > 600 || +bytes > 1024 * 1024 || (remaining -= +bytes) < 0)
      throw Error('Unsupported input');
    const blob = git('cat-file', 'blob', hash);
    const target = path.join(dir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, blob, { flag: 'wx', mode: 0o600 });
    if (build) builds.set(name, hash);
  }
  return builds;
}

function changedBuilds(before: Map<string, string>, after: Map<string, string>) {
  return [...new Set([...before.keys(), ...after.keys()])].sort()
    .filter(file => before.get(file) !== after.get(file))
    .map(file => ({ file, base: before.get(file) ?? null, head: after.get(file) ?? null }));
}

export function projectReview(inputs: Inputs, review: Review, requested: boolean,
  builds: ReturnType<typeof changedBuilds> = [], changedPaths: string[] = []) {
  const view = 'base' in review ? review : undefined;
  const check = view?.verification;
  const mapped = new Set(builds.map(row => row.file));
  for (const { file } of view?.files ?? []) {
    if (file.startsWith('app/')) mapped.add(inputs.crate + file.slice(3));
  }
  const other = changedPaths.filter(name => !mapped.has(name));
  const unknowns = [...review.unknowns];
  if (view?.contracts.some(c => [...c.base, ...c.head].some(row => row.clipped)))
    unknowns.push('clipped-contract-text');
  const attached = check?.scope === 'crate' && check.dependencies === 'contracts' &&
    view?.head.revision && view.toolchain;
  const verification = {
    status: !requested ? 'not-run' : !attached ? 'unavailable'
      : check.status === 'verified' && check.verified === true && check.proofState === 'crate' ? 'verified'
      : check.status === 'failed' ? 'failed' : 'unknown',
    commit: inputs.head, revision: view?.head.revision ?? null, scope: 'crate', dependencies: 'contracts',
  };
  return {
    schema: 'sidefang.pr-review.v1', ...inputs, status: review.status,
    comparison: unknowns.length ? 'unknown' : review.comparison, unknowns, verification,
    baseRevision: view?.base.revision ?? null, toolchain: view?.toolchain ?? null,
    otherPaths: { total: other.length, sample: other.slice(0, 30).map(name => name.slice(0, 512)) },
    coverage: view?.coverage ?? null, builds, files: view?.files ?? [], contracts: view?.contracts ?? [],
    answers: view?.answers.filter(a => a.change !== 'text-identical') ?? [],
  };
}

type Report = ReturnType<typeof projectReview>;

// Source strings stay on one line inside a single fenced block. Escape its delimiter and bidi controls.
function literal(s: string) {
  return s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\x60]/gu, c => '\\u{' + c.codePointAt(0)!.toString(16) + '}');
}

// Match unchanged clauses in source order, including repeats. Each inventory has at most 500 rows.
function contractLines({ file, base, head }: Report['contracts'][number]) {
  const common = Array.from({ length: base.length + 1 }, () => new Uint16Array(head.length + 1));
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = head.length - 1; j >= 0; j--) {
      common[i][j] = base[i].sha256 === head[j].sha256
        ? 1 + common[i + 1][j + 1] : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0, j = 0;
  while (i < base.length || j < head.length) {
    if (base[i]?.sha256 === head[j]?.sha256) {
      i++; j++;
      continue;
    }
    const remove = j === head.length || (i < base.length && common[i + 1][j] >= common[i][j + 1]);
    const row = remove ? base[i++] : head[j++];
    lines.push((remove ? '- ' : '+ ') + file + ':' + (row.range.start.line + 1) +
      '  ' + row.text + (row.clipped ? ' …' : ''));
  }
  return lines;
}

export function summary(report: Report) {
  const { crate, base, head, verification, unknowns } = report;
  const lines = [
    'Crate path  ' + crate, 'Base        ' + base, 'Head        ' + head,
    'Comparison  ' + (report.status === 'stale' ? 'stale' : report.comparison),
    'Head check  ' + verification.status + ' (crate, assuming dependency contracts)',
    'Unknowns    ' + (unknowns.join(', ') || 'none reported'),
    'Generated obligations unknown · assumptions not compared', '',
    ...(report.coverage ? [] : ['No usable source comparison. Empty lists give no evidence.']),
    'Changed BUILD files in the repository (' + report.builds.length + ')',
    ...report.builds.map(b => '  ' + b.file),
    'Changed saved inputs (' + report.files.length + ')',
    ...report.files.map(f => '  ' + f.kind + '  ' + f.file),
    'Changed written answers (' + report.answers.length + ')',
    ...report.answers.map(a => {
      const label = a.change === 'head-only' ? 'added' : a.change === 'base-only' ? 'removed' : a.change;
      return '  ' + label + '  ' + a.key;
    }),
    'Contract text changes (' + report.contracts.length + ' files)',
    ...report.contracts.flatMap(contractLines),
    'Other changed paths including outside the crate (' + report.otherPaths.total + ', first 30)',
    ...report.otherPaths.sample.map(file => '  ' + file),
  ];
  const rendered = lines.map(literal).join('\n');
  return '## Sidefang · saved source review\n\n```text\n' + rendered.slice(0, 32000) +
    (rendered.length > 32000 ? '\nDisplay clipped. See JSON.' : '') +
    '\n```\n\nSource matches are approximate. Review both commits before relying on the saved head.\n';
}

async function compare(inputs: Inputs, verify: boolean) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-pr-'));
  try {
    const base = path.join(temp, 'base'), head = path.join(temp, 'head');
    const builds = changedBuilds(materialize(inputs.base, base), materialize(inputs.head, head));
    configureEnvironment();
    process.env.SIDEFANG_BASE_WORKSPACE = base;
    process.env.PROOFLINE_WORKSPACE = head;
    if (!verify) delete process.env.PROOFLINE_TOOLCHAIN;
    const review = await reviewProofs(path.join(base, inputs.crate), path.join(head, inputs.crate), verify);
    const paths = git('diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--name-only', inputs.base, inputs.head);
    const result = projectReview(inputs, review, verify, builds, paths.toString().split('\0').filter(Boolean));
    if (Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024) return result;
    return unknown(inputs, verify, 'report-too-large');
  } catch {
    return unknown(inputs, verify, 'unreadable-or-unsupported-commit-inputs');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function unknown(inputs: Inputs, requested: boolean, reason: string) {
  return projectReview(inputs, {
    status: 'review', comparison: 'unknown', scope: 'saved-source', unknowns: [reason],
  }, requested);
}

async function main() {
  const [base, head, crate, policy] = process.argv.slice(2);
  if (process.argv.length > 6 || !oid.test(base) || !oid.test(head) || !crate || !safePath(crate) ||
      (policy !== undefined && policy !== '--verify' && policy !== '--require-verified'))
    throw Error('Expected BASE_SHA HEAD_SHA CRATE [--verify | --require-verified]');
  const report = await compare({ base, head, crate }, !!policy);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(report));
  process.stdout.write(JSON.stringify(report) + '\n');
  if (policy === '--require-verified' && report.verification.status !== 'verified') process.exitCode = 1;
}

if (require.main === module) main().catch(() => {
  console.error('Could not run Sidefang PR review. Expected BASE_SHA HEAD_SHA CRATE [--verify | --require-verified].');
  process.exitCode = 2;
});

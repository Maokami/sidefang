import test from 'node:test';
import assert from 'node:assert/strict';
import { isRejection, trialIssues } from '../trialIssues';

test('hole diagnostics match the actual excerpt and convert scalar positions to UTF-16', () => {
  const report = [
    'error: `f` has goals that proofs/ does not answer',
    '  --> /input/app/proofs/Lib.antt:2:4',
    '  |', '2 | 𝓁λ ?x', '  |    ^^', '',
    'error: this hole needs `ℕ`',
    '  --> /input/app/proofs/Lib.antt:2:4',
    '  |', '2 | 𝓁λ ?x', '  |    ^^', '    x : ℕ', '',
    'found 2 errors',
  ].join('\n');
  const data = new Map([['app/proofs/Lib.antt', '\n𝓁λ ?x']]);
  const issues = trialIssues(report, data);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].diagnostic.code, 'hole');
  assert.equal(issues[0].diagnostic.message, 'this hole needs `ℕ`\nx : ℕ');
  assert.deepEqual(issues[0].diagnostic.range, {
    start: {line: 1, character: 4}, end: {line: 1, character: 6},
  });
  assert.deepEqual(trialIssues(report.replaceAll('𝓁λ', 'ab'), data), []);
  assert.deepEqual(trialIssues(report.replaceAll('app/', 'deps/x/'), data), []);
});

test('only a compiler report with its count is a rejection', () => {
  const report = 'error: type mismatch\n  --> /input/app/proofs/Lib.antt:1:1\n\nfound 1 error\n';
  assert.equal(isRejection(report), true);
  assert.equal(isRejection('note: building\n' + report), true);
  const block = 'error: type mismatch\n  --> /input/app/proofs/Lib.antt:12:3\n   |\n12 | f = x;\n   |   ^^^\n';
  const rest = 'x'.repeat(262144);
  assert.equal(isRejection('note: building\n' + block + rest), true);
  assert.equal(isRejection(block), false, 'neither cut nor counted');
  for (const part of ['', 'error: ', 'error: type mismatch\n', block.slice(0, -5)])
    assert.equal(isRejection(part + rest), false, part);
  for (const other of ['', 'docker: Cannot connect to the Docker daemon', 'error: killed', 'mktemp: No space left'])
    assert.equal(isRejection(other), false, other);
});

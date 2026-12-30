// Opt-in end-to-end check. All writes, including Neovim's :write, stay in a fresh export.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixtures } from '../tools/bench-incremental';

const upstream = process.env.RATTLE_ROOT!;
assert(upstream);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sidefang-review-')));
const name = 'tests/programs/vec/app';
try {
  const workspace = fixtures(dir, upstream);
  const app = path.join(workspace, name);
  const base = path.join(dir, 'base');
  fs.cpSync(workspace, base, { recursive: true });
  const proof = path.join(app, 'proofs/Nodes.antt');
  const original = fs.readFileSync(proof, 'utf8');
  const answer = original.split('\n')[69].match(/λ known\. (.*);$/)![1];
  const term = answer.replace(', ', ',\n      ');
  const hole = original.replace('λ known. ' + answer + ';', 'λ known. ?target;');
  assert.equal(hole.split('\n')[69].indexOf('?target'), 32);
  fs.writeFileSync(proof, hole);
  const env = { ...process.env, SIDEFANG_WORKSPACE: workspace, SIDEFANG_BASE_WORKSPACE: base,
    PROOFLINE_VEC: app, REVIEW_DIR: dir };
  const save = (file: string, value: string) => fs.writeFileSync(path.join(dir, file), value);
  const run = (file: string, ...args: string[]) => save(file, execFileSync(process.execPath,
    [path.resolve('bin/sidefang'), ...args, '--crate', app], { env, encoding: 'utf8' }));
  save('proposals.json', JSON.stringify([{ id: 'first', term: 'known.requires' }, { id: 'second', term }]));
  const task = path.join(dir, 'task.json');
  run('task.json', 'task', 'proofs/Nodes.antt:70:33', '--agent', 'demo');
  run('submission.json', 'submit', task, '--from', path.join(dir, 'proposals.json'));
  run('review.json', 'proposals', task, '--from', path.join(dir, 'submission.json'), '--raw');
  assert.equal(fs.readFileSync(proof, 'utf8'), hole);
  execFileSync('nvim', ['--headless', '-n', '-i', 'NONE', '-u', 'nvim.lua', '-c', 'luafile test/review_saved.lua'],
    { env, stdio: 'inherit' });
  assert.equal(fs.readFileSync(proof, 'utf8'), hole.replace('?target', term));
  assert.equal(fs.readFileSync(path.join(base, name, 'proofs/Nodes.antt'), 'utf8'), original);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

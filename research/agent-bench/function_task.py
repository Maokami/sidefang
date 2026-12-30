"""Rehearse a known engine repair across two checkouts using the caller's built CLI."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

repo = Path(__file__).resolve().parents[2]
pin = '1fb0f512091712d3a5cefc24e4fd551d9da30dc2'
entry = 'engine/src/main.rt'
repair = b'\n    if !attached || passed == diagnostic { return 0; }\n    if passed { 1 } else { 2 }\n'
clean_env = {k: v for k, v in os.environ.items() if not k.startswith(('GIT_', 'SIDEFANG_', 'PROOFLINE_'))}


def git(work, *args, patch=None):
    env = dict(clean_env, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1',
               GIT_AUTHOR_DATE='2026-12-30T00:00:00Z', GIT_COMMITTER_DATE='2026-12-30T00:00:00Z')
    return subprocess.check_output(['git', '-c', 'core.hooksPath=/dev/null', *args],
                                   cwd=work, input=patch, env=env)


def fixture(tmp, path, change, message):
    author, reviewer = tmp / 'author', tmp / 'reviewer'
    git(tmp, 'clone', '-q', '--local', '--no-hardlinks', '--no-checkout', repo, author)
    git(author, 'checkout', '-q', '--detach', pin)
    source = author / path
    original = source.read_bytes()
    source.write_bytes(change(original))
    git(author, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit', '-qm', message, '--', path)
    git(tmp, '-c', 'advice.detachedHead=false', 'clone', '-q', '--local', '--no-hardlinks', author, reviewer)
    assert git(author, 'rev-parse', 'HEAD') == git(reviewer, 'rev-parse', 'HEAD')
    assert not git(author, 'status', '--porcelain') and not git(reviewer, 'status', '--porcelain')
    return author, reviewer, original


def cli(work, *args, code=0):
    env = clean_env.copy()
    if args[0] != 'submit':
        env['SIDEFANG_WORKSPACE'] = str(work)
        args = (*args, '--crate', 'engine')
    if args[0] == 'grade' and os.environ.get('SIDEFANG_TOOLCHAIN'):
        env['SIDEFANG_TOOLCHAIN'] = os.environ['SIDEFANG_TOOLCHAIN']
    result = subprocess.run(['node', repo / 'bin/sidefang', *args], cwd=work, env=env,
                            stdout=subprocess.PIPE, timeout=600)
    if result.returncode != code:
        raise RuntimeError(f'{args[0]} exited {result.returncode}, expected {code}: {result.stdout[:400]!r}')
    return result.stdout


def run(tmp, checks):
    start = time.monotonic()
    def change(original):
        assert original.count(repair) == 1
        return original.replace(repair, repair.replace(b'return 0;', b'return 1;'))
    author, reviewer, original = fixture(tmp, entry, change, 'test: seed an incorrect candidate verdict')
    task, body, reply = tmp / 'task.json', tmp / 'body.rt', tmp / 'reply.json'
    task.write_bytes(cli(author, 'task', 'candidate_outcome', '--kind', 'function', '--agent', 'alpha'))
    source = reviewer / entry
    seed = source.read_bytes()
    report = {'fixture': pin, 'seed': git(author, 'rev-parse', 'HEAD').decode().strip(),
              'scriptedProposals': 2, 'humanInterventions': 0, 'checks': checks}
    for label, proposal in [('wrong', repair.replace(b'return 0;', b'return 2;')), ('repair', repair)]:
        body.write_bytes(proposal)
        reply.write_bytes(cli(tmp, 'submit', task, '--from', body))
        pair = (task, '--from', reply)
        if label == 'wrong':
            source.write_bytes(seed + b'\n')
            stale = json.loads(cli(reviewer, 'proposals', *pair, code=2))
            assert stale['status'] == 'stale'
            report['outsideBody'] = stale['status']
            source.write_bytes(seed)

        preview = json.loads(cli(reviewer, 'proposals', *pair))
        patch = cli(reviewer, 'proposals', *pair, '--raw')
        assert preview['status'] == 'function-review' and preview['patch'].encode() == patch
        assert not git(reviewer, 'status', '--porcelain')
        git(reviewer, 'apply', '--check', '-', patch=patch)
        git(reviewer, 'apply', '-', patch=patch)
        assert source.read_bytes() == original.replace(repair, proposal)
        assert git(reviewer, 'status', '--porcelain') == f' M {entry}\n'.encode()
        if checks:
            before = time.monotonic()
            grade = json.loads(cli(reviewer, 'grade', *pair, code=1 if label == 'wrong' else 0))
            if label == 'wrong':
                assert grade['status'] == 'failed' and not grade.get('verified') and not grade.get('receipt')
            else:
                assert grade['status'] == 'verified' and grade['verified'] and grade['replayed']
                report.update(replayed=grade['replayed'], sources=grade['receipt']['sources'])
            report[label] = {'status': grade['status'], 'elapsedSeconds': round(time.monotonic() - before, 3)}
        if label == 'wrong':
            git(reviewer, 'apply', '-R', '-', patch=patch)
    assert source.read_bytes() == original and not git(author, 'status', '--porcelain')
    report['elapsedSeconds'] = round(time.monotonic() - start, 3)
    print(json.dumps(report))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checks', action='store_true', help='Run the local checker and replay using SIDEFANG_TOOLCHAIN')
    args = parser.parse_args()
    if args.checks and not os.environ.get('SIDEFANG_TOOLCHAIN'):
        parser.error('Set SIDEFANG_TOOLCHAIN to the pinned local toolchain')
    if not __debug__:
        parser.error('Run without Python optimization so the checks remain enabled')
    with tempfile.TemporaryDirectory(prefix='sidefang-function-') as directory:
        run(Path(directory).resolve(), args.checks)

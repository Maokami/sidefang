"""Exercise a single AnTT proof with a fixed signature and a deliberately false control."""
import argparse
import json
import os
from pathlib import Path
import tempfile
import time

from function_task import cli, fixture, git, pin

entry = 'engine/specs/Lib.antt'
target = 'specs/Lib.antt:trial-no-replay'
claim = b'old < next'
false_claim = 'old ≤ next'.encode()
rhs = b'omega accepted.2'


def exercise(tmp, checks, false=False):
    def mask(original):
        assert original.count(claim) == original.count(rhs) == 1
        return original.replace(rhs, b'?goal').replace(claim, false_claim if false else claim)

    started = time.monotonic()
    builder, reviewer, original = fixture(tmp, entry, mask, 'test: mask the trial admission proof')
    task, term, reply = tmp / 'task.json', tmp / 'term.antt', tmp / 'reply.json'
    task.write_bytes(cli(reviewer, 'task', target, '--kind', 'declaration', '--agent', 'alpha'))
    saved = reviewer / entry
    seed = saved.read_bytes()
    stats = {'seed': git(builder, 'rev-parse', 'HEAD').decode().strip(), 'humanCorrections': 0}
    assert (false_claim if false else claim).decode() in json.loads(task.read_bytes())['task']['target']['statement']
    for proposal in ([rhs] if false else [b'refl', rhs]):
        term.write_bytes(proposal + b'\n')
        reply.write_bytes(cli(builder, 'submit', task, '--from', term))
        pair = task, '--from', reply
        preview = json.loads(cli(reviewer, 'proposals', *pair))
        patch = cli(reviewer, 'proposals', *pair, '--raw')
        assert preview['status'] == 'declaration-review' and preview['patch'].encode() == patch
        assert not git(reviewer, 'status', '--porcelain')
        if not false and proposal == rhs:
            saved.write_bytes(seed.replace(claim, false_claim))
            assert json.loads(cli(reviewer, 'proposals', *pair, code=2))['status'] == 'stale'
            saved.write_bytes(seed)
            stats['changedStatement'] = 'stale'
        git(reviewer, 'apply', '--check', '-', patch=patch)
        git(reviewer, 'apply', '-', patch=patch)
        expected = seed.replace(b'?goal', proposal)
        assert saved.read_bytes() == expected
        reject = false or proposal != rhs
        if not reject:
            assert expected == original
            saved.write_bytes(expected + b'\n')
            assert json.loads(cli(reviewer, 'grade', *pair, code=2))['status'] == 'stale'
            saved.write_bytes(expected)
            stats['competingSave'] = 'stale'
        if checks:
            before = time.monotonic()
            result = json.loads(cli(reviewer, 'grade', *pair, code=1 if reject else 0))
            if reject:
                assert result['status'] == 'failed' and not result.get('verified') and not result.get('receipt')
            else:
                assert result['status'] == 'verified' and result['verified'] and result['replayed']
                stats.update(replayed=True, sources=result['receipt']['sources'])
            stats[proposal.decode()] = {'status': result['status'], 'seconds': round(time.monotonic() - before, 3)}
        assert saved.read_bytes() == expected
        git(reviewer, 'apply', '-R', '-', patch=patch)
    assert not git(builder, 'status', '--porcelain') and not git(reviewer, 'status', '--porcelain')
    stats['elapsedSeconds'] = round(time.monotonic() - started, 3)
    return stats


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checks', action='store_true', help='Run the actual theorem and replay checks')
    args = parser.parse_args()
    if not __debug__ or (args.checks and not os.environ.get('SIDEFANG_TOOLCHAIN')):
        parser.error('Enable Python assertions and configure SIDEFANG_TOOLCHAIN for --checks')
    with tempfile.TemporaryDirectory(prefix='sidefang-declaration-') as directory:
        root = Path(directory).resolve()
        report = {'fixture': pin, 'checks': args.checks}
        for case in ['original', 'false']:
            (root / case).mkdir()
            report[case] = exercise(root / case, args.checks, case == 'false')
        print(json.dumps(report))

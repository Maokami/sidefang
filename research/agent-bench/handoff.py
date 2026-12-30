"""Offline Python/CLI interoperability and transport cost on a disposable public fixture."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import tempfile
import time

repo = Path(__file__).resolve().parents[2]
pin = '3237c1496bb7566637d2bacf51c67d8c984d4e56'


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def submit(packet, terms):
    """Independent offline producer for these known inputs. Dispatches no tools."""
    task = packet['task']
    target, budget = task['target'], task['budget']
    inputs = [task['schema'], task['id'], task['agent'], target['directory'], target['crate'],
              target['revision'], target['cursor'], target['hole'], budget['attempts'], budget['jobs'],
              budget['timeoutMs']]
    assert task['schema'] == 'sidefang.task.v1' and digest(encode(inputs)) == packet['inputDigest']
    assert len(terms) <= budget['attempts']
    return {'schema': 'sidefang.cli.v1', 'status': 'submitted', 'submission': {
        'schema': 'sidefang.result.v1', 'taskId': task['id'], 'agent': task['agent'],
        'inputDigest': packet['inputDigest'], 'provenance': {'kind': 'proposed'},
        'attempts': [dict(row, termDigest=digest(row['term'].encode()), outcome='unchecked') for row in terms],
    }}


def run(work, checks):
    app = work / 'proved'
    for name in ['src/main.rt', 'BUILD.bazel', 'proofs/Lib.antt']:
        file = app / name
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_bytes(subprocess.check_output([
            'git', '--no-replace-objects', '-C', os.environ['RATTLE_ROOT'], 'cat-file', 'blob',
            pin + ':rattle/tests/language/proved/' + name,
        ]))

    def cli(*args, code=0):
        p = subprocess.run(['node', repo / 'bin/sidefang', *args, '--crate', app], cwd=work,
                           env=dict(os.environ, SIDEFANG_WORKSPACE=str(work)), stdout=subprocess.PIPE, timeout=300)
        if p.returncode != code:
            raise RuntimeError(p.stdout[:400])
        return json.loads(p.stdout)

    proof = app / 'proofs/Lib.antt'
    original = proof.read_text()
    line = original.splitlines()[13]
    prefix = '  index-requires = λ it. '
    assert line.startswith(prefix) and line.endswith(';')
    term = line[len(prefix):-1]
    masked = original.replace(line, prefix + '?restore_target;')
    proof.write_text(masked)
    choices = [{'id': 'direct', 'term': term.replace('it.requires.', 'it.')}, {'id': 'nested', 'term': term}]
    raw, task, reply = work / 'terms.json', work / 'task.json', work / 'submission.json'
    raw.write_bytes(encode(choices))
    cursor = 'proofs/Lib.antt:14:' + str(len(prefix) + 1)
    export = ('proposals', task, '--from', reply, '--raw')
    elapsed = []
    for _ in range(9):
        start = time.perf_counter()
        terms = json.loads(raw.read_bytes())
        middle = time.perf_counter()
        packet = cli('task', cursor, '--agent', 'demo')
        task.write_bytes(encode(packet))
        response = cli('submit', task, '--from', raw)
        reply.write_bytes(encode(response))
        reviewed = cli(*export)
        elapsed.append([(middle - start) * 1000, (time.perf_counter() - middle) * 1000])
        assert reviewed == terms and submit(packet, terms) == response
    print('Median ms, nine observations (raw file read, three CLI processes):',
          [round(statistics.median(samples), 3) for samples in zip(*elapsed)])
    print('Compact JSON bytes (raw, task, unchecked result):', [f.stat().st_size for f in (raw, task, reply)])
    reply.write_bytes(encode(submit(packet, terms)))
    assert cli(*export) == choices
    if checks:
        checked = cli('submit', task, '--from', raw, '--checks')
        assert [r['outcome'] for r in checked['submission']['attempts']] == ['rejected', 'passed']
        reply.write_bytes(encode(checked))
        assert cli(*export) == choices and proof.read_text() == masked
        print('Temporary checks (ms):', checked['submission']['provenance']['elapsedMs'])
        proof.write_text(original)
        saved = cli('verify', '--receipt')
        assert saved['status'] == 'verified'
        (work / 'check.json').write_bytes(encode(saved))
        proof.write_text(masked)
        assert cli('replay', 'check.json', code=2)['status'] == 'stale'
        print('Original verified, changed receipt rejected')
    with (app / 'src/main.rt').open('a') as src:
        src.write('\n')
    assert json.loads(raw.read_bytes()) == terms and cli(*export, code=2)['status'] == 'stale'
    print('Plain terms still readable after edit, bound handoff rejected')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checks', action='store_true', help='Also run the trusted local compiler')
    args = parser.parse_args()
    if not __debug__:
        parser.error('Run without Python optimization so the checks remain enabled')
    with tempfile.TemporaryDirectory(prefix='sidefang-handoff-') as tmp:
        run(Path(tmp).resolve(), args.checks)

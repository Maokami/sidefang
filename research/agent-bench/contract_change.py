"""Exercise a stronger postcondition and an independently replayed, proof-only repair."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

repo = Path(__file__).resolve().parents[2]
fixture = Path(__file__).with_name('contract')
source, proof = 'src/lib.rt', 'proofs/Lib.antt'
before = 'ensures { result < 32 }'
after = 'ensures { (result < 32) × (result ≡ x) }'
pins = {
    'base': 'b6bf4123709b98478bed0df58213c6de68913f9ddca32557f13229ae7b81e9d5',
    'head': 'f39f240eb263765e18a5ab17091fb7637c2e453239ce924020b0d4fd55149977',
}


def snapshot(root, files):
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    return root


def cli(root, *args, code=0, checks=False):
    env = {k: v for k, v in os.environ.items() if not k.startswith(('SIDEFANG_', 'PROOFLINE_'))}
    env['SIDEFANG_WORKSPACE'] = str(root.parent)
    if checks:
        env['SIDEFANG_TOOLCHAIN'] = os.environ['SIDEFANG_TOOLCHAIN']
    p = subprocess.run(['node', repo / 'bin/sidefang', *args, '--crate', root], cwd=root.parent,
                       env=env, stdout=subprocess.PIPE, timeout=360)
    if p.returncode != code:
        raise RuntimeError(f'{args[0]} exited {p.returncode}, expected {code}: {p.stdout[:500]}')
    return json.loads(p.stdout)


def example(review, target, files):
    row, = [r for r in review['answers'] if r['key'] == target]
    location, = row['head']
    assert row['change'] == 'text-identical' and location['file'] == proof
    line = files[proof].splitlines()[location['line'] - 1]
    prefix = '  returns = λ known. '
    assert line.startswith(prefix) and line.endswith(';')
    return line[len(prefix):-1]


def goal(root, cursor):
    data = cli(root, 'context', cursor, checks=True)
    assert data['owner'] == 'slot' and data['focus'] == ['returns'] and data['proofState'] == 'generated'
    item, = data['goals']
    assert item['name'] == 'returns'
    return item


def run(tmp, checks):
    start = time.monotonic()

    def seconds():
        return round(time.monotonic() - start, 3)

    original = {file: (fixture / file).read_text() for file in ('BUILD.bazel', source, proof)}
    changed = {**original, source: original[source].replace(before, after)}
    base = snapshot(tmp / 'base', original)
    head = snapshot(tmp / 'head', changed)
    report = {'checks': checks, 'setupSeconds': seconds(), 'humanInterventions': 0}
    if checks:
        passed = cli(base, 'verify', '--receipt', checks=True)
        assert passed['verified'] and passed['receipt']['sources'] == pins['base']

    diff = cli(head, 'review', '--base', base, *(['--verify'] if checks else []), checks=checks)
    assert {key: diff[key]['revision'] for key in pins} == pins
    assert [row['file'] for row in diff['files']] == ['app/' + source]
    assert diff['unknowns'] == ([] if checks else ['unavailable-toolchain'])
    contract, = diff['contracts']
    changes = [(a['text'], b['text']) for a, b in zip(contract['base'], contract['head']) if a != b]
    assert changes == [(before, after)]
    report.update(revisions=pins, contracts=changes, inferred='slot/returns', coverage=diff['coverage'])
    # Label substitution must decline a semantic change, even when an answer is easy to find.
    decline = cli(head, 'repair', '--base', base, code=2)
    assert decline['status'] == 'unresolved' and 'edits' not in decline
    hints = decline['guidance']
    assert hints['evidence'] == 'source' and {k: hints[k] for k in pins} == pins
    assert (hints['before'], hints['after']) == (before, after)
    owner = hints['owner'] + '/' + hints['field']
    assert owner == 'slot/returns'
    old = example(diff, owner, changed)
    related, = hints['examples']
    sibling = related['term']
    assert related['owner'] == 'lane' and sibling == example(diff, 'lane/returns', changed)
    report['example'] = related
    assert changed[proof].count(old + ';') == 1
    masked = changed[proof].replace(old + ';', '?repair;')
    work = snapshot(tmp / 'work', {**changed, proof: masked})
    hole, = [r for r in cli(work, 'dashboard')['rows'] if r['kind'] == 'source']
    cursor = hole['cursor']
    if checks:
        failure = diff['verification']
        assert failure['status'] == 'failed' and not failure['verified'] and 'receipt' not in failure
        assert cursor in failure['message'] and diff['toolchain'] == passed['receipt']['toolchain']
        prior, new = goal(base, cursor), goal(head, cursor)
        assert prior['claim'] != new['claim'] and prior['facts'] == new['facts'] and prior['given'] == new['given']
        report.update(oldProof=failure['status'], compilerClaims=[prior['claim'], new['claim']],
                      unchangedFacts=new['facts'], unchangedGiven=new['given'])

    task, proposals, reply = (tmp / name for name in ['task.json', 'choices.json', 'reply.json'])
    task.write_text(json.dumps(cli(work, 'task', cursor, '--agent', 'fixture', '--attempts', '2')))
    terms = [{'id': 'prior', 'term': old}, {'id': related['owner'], 'term': sibling}]
    proposals.write_text(json.dumps(terms))
    submission = cli(work, 'submit', task, '--from', proposals, *(['--checks'] if checks else []), checks=checks)
    reply.write_text(json.dumps(submission))
    outcomes = [a['outcome'] for a in submission['submission']['attempts']]
    assert outcomes == (['rejected', 'passed'] if checks else ['unchecked', 'unchecked'])
    report['temporary'] = outcomes
    if checks:
        provenance = submission['submission']['provenance']
        assert provenance['kind'] == 'temporary' and provenance['toolchain'] == diff['toolchain']
        report['candidateSeconds'] = provenance['elapsedMs'] / 1000
    export = ('proposals', task, '--from', reply, '--raw')
    reviewed = cli(work, *export)
    assert reviewed == terms and (work / proof).read_text() == masked

    # A competing edit to another answer, rollback or weakened guarantee invalidates the task.
    for name, file, text in [
        ('rollback', source, original[source]),
        ('weakened', source, changed[source].replace('result ≡ x', 'result ≤ x')),
        ('unrelated', proof, masked.replace('pub lane', '-- other edit\npub lane')),
    ]:
        path = work / file
        saved = path.read_bytes()
        path.write_text(text)
        report[name] = cli(work, *export, code=2)['status']
        assert report[name] == 'stale'
        path.write_bytes(saved)

    if checks:
        assert cli(work, *export) == reviewed
        repaired = {**changed, proof: masked.replace('?repair', reviewed[1]['term'])}
        (work / proof).write_text(repaired[proof])
        review = cli(work, 'review', '--base', head)
        assert review['base']['revision'] == pins['head'] and not review['contracts']
        file, = review['files']
        assert file['file'] == 'app/' + proof and file['outsideRecordBodies'] == 'same'
        assert [r['key'] for r in review['answers'] if r['change'] != 'text-identical'] == ['slot/returns']
        saved = cli(work, 'verify', '--receipt', checks=True)
        assert saved['verified'] and saved['receipt']['sources'] == review['head']['revision']
        assert saved['receipt']['toolchain'] == diff['toolchain']
        receipt = tmp / 'saved.json'
        receipt.write_text(json.dumps(saved))
        other = snapshot(tmp / 'independent' / 'copy', repaired)
        replay = cli(other, 'replay', receipt, checks=True)
        assert replay['replayed'] and replay['receipt'] == saved['receipt']
        report.update(repairSeconds=seconds(), replayed=True, sources=replay['receipt']['sources'])

        # For x = 0 the function returns 0, so this variant cannot promise x + 1.
        (other / source).write_text(changed[source].replace('result ≡ x', 'result ≡ x + 1'))
        assert cli(other, 'replay', receipt, code=2, checks=True)['status'] == 'stale'
        wrong = cli(other, 'verify', '--receipt', code=1, checks=True)
        assert wrong['status'] == 'failed' and not wrong['verified'] and 'receipt' not in wrong
        assert cursor.rsplit(':', 1)[0] + ':' in wrong['message']
        report['incompatible'] = wrong['status']

    report['elapsedSeconds'] = seconds()
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checks', action='store_true', help='Check and replay using the pinned local compiler')
    options = parser.parse_args()
    if not __debug__:
        parser.error('Run without Python optimization so assertions are enabled')
    if options.checks and not os.environ.get('SIDEFANG_TOOLCHAIN'):
        parser.error('Set SIDEFANG_TOOLCHAIN to the pinned local toolchain')
    with tempfile.TemporaryDirectory(prefix='sidefang-contract-') as folder:
        run(Path(folder).resolve(), options.checks)

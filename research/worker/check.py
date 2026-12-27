"""Compare a sequence of real, versioned trial edits with independent CLI invocations."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
TOOLS = HERE.parents[1] / "tools"
sys.path.insert(0, str(HERE.parent / "checker"))
from probe import EXAMPLES, fixture


def edits(text):
    # Same byte range with a different binder, changed UTF-8 offsets, and unique holes.
    yield text
    yield text.replace("λ known. ?target", "λ prior. ?target")
    yield text.replace("λ known. ?target", "λ π. ?wide")
    yield text.replace("?target", "?another_hole")


def frame(seq, data):
    return f"edit\t{seq}\t{len(data)}\n".encode() + data


def excerpt(file, text, start, end, message):
    pre = text[:start].decode()
    width = len(text[start:end].decode())
    line = pre.count("\n") + 1
    indent = len(pre.rsplit("\n", 1)[-1])
    margin = " " * len(str(line))
    row = text.decode().split("\n")[line - 1]
    header, *notes = message.decode().splitlines()
    return (f"error: {header}\n{margin}--> /input/app/{file}:{line}:{indent + 1}\n"
            f"{margin} |\n{line} | {row}\n{margin} | {' ' * indent}{'^' * width}\n"
            + "".join(f"    {note}\n" for note in notes) + "\nfound 1 error\n").encode()


def decode(data, seq, source, file):
    header, sep, body = data.partition(b"\n")
    if not sep or len(header) > 256:
        raise ValueError("missing or truncated worker frame")
    kind, number, digest, start, end, size, rss, peak = header.decode("ascii").split("\t")
    expected = sha256(len(source).to_bytes(8, "little") + source).hexdigest()
    if (kind != "hole" or number != str(seq) or digest != expected or
            any(not re.fullmatch("0|[1-9][0-9]*", i) for i in (start, end, size, rss, peak))):
        raise ValueError("wrong request or source")
    lo, hi, length = int(start), int(end), int(size)
    if not (0 <= lo < hi <= len(source) and re.fullmatch(r"\?\S*", source[lo:hi].decode())
            and body[:length].startswith(b"this hole needs `")
            and 0 < length <= min(len(body), 262144) and 0 < int(rss) <= int(peak)):
        raise ValueError("invalid range, size or memory sample")
    log = excerpt(file, source, lo, hi, body[:length])
    return log, body[length:], int(rss), int(peak)


def compare(build, release, folder, example):
    args = fixture(build, folder, example)
    file = "proofs/" + EXAMPLES[example][2]
    proof = folder / "app" / file
    texts = [s.encode() for s in edits(proof.read_text())]
    controls = []
    if len(set(texts)) != 4:
        raise ValueError("unexpected proof fixture")
    for data in texts:
        proof.write_bytes(data)
        result = subprocess.run([TOOLS / "run-proof-trial.sh", release, folder, *args],
                                capture_output=True, timeout=180)
        if result.returncode != 1 or result.stdout or b"this hole needs" not in result.stderr:
            raise ValueError(("unexpected control", result.stdout[:256], result.stderr[-1000:]))
        controls.append(result.stderr)
    proof.write_bytes(texts[0])
    # A change outside the selected line must retire the session without replying.
    inputs = texts + [b"-- another declaration\n" + texts[0]]
    request = b"".join(frame(i, text) for i, text in enumerate(inputs, 1))
    cmd = [TOOLS / "run-trial-worker.sh", build, release, folder, file, *args]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as worker:
        try:
            stream, errors = worker.communicate(request, timeout=240)
        except subprocess.TimeoutExpired:
            # Let the runner remove its container before the disposable snapshot goes away.
            worker.terminate()
            worker.communicate()
            raise
    if os.environ.get("SIDEFANG_TRIAL_DEBUG") == "1":
        while errors.startswith(b"trial: "):
            line, _, errors = errors.partition(b"\n")
            print(line.decode(errors="replace"), file=sys.stderr)
    if worker.returncode != 1 or errors != controls[0]:
        raise ValueError(("changed initial trial", worker.returncode, errors[-1800:]))
    for seq, (data, control) in enumerate(zip(texts, controls), 1):
        log, stream, rss, peak = decode(stream, seq, data, file)
        if log != control:
            raise ValueError(("mismatched diagnostics", log, control))
        print(json.dumps(dict(example=example, request=seq, digest=sha256(data).hexdigest(),
                              diagnostic=sha256(log).hexdigest(), rss=rss, peak=peak)))
    if stream:
        raise ValueError("worker did not decline an edit outside the answer")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--example", choices=EXAMPLES)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        for name in [args.example] if args.example else EXAMPLES:
            folder = Path(temp) / name
            folder.mkdir()
            compare(Path(os.environ["CHECKER_BUILD"]), Path(os.environ["PROOFLINE_TOOLCHAIN"]),
                    folder, name)

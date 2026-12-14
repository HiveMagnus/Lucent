"""Run with python3 -B test/public_hook.py in a disposable Linux checkout."""
from pathlib import Path
import json
import statistics
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from build_hook import build

cases = {
    "What version of HiveMem does Hive 4.0.12 pin?": "hivemem 1.18.0",
    "Hive HiveMem version? Use no tools.": "hivemem 1.18.0",
    "Which version handles persistent memory storage for Hive?": "hivemem 1.18.0",
    "Hive context compression version?": "emberfold 0.11.0",
    "For Hive, what version handles identity issuance?": "oathweave 2.13.0",
    "What is the Hive upgrade sequence?": "4.0.11",
    "Which Lucent version is on the Hive reviewed list?": "Lucent 0.5.0",
}
skip = [
    "HiveMem version?", "What is the Hive version?", "Hive CI status?",
    "Hive 4.0.11 HiveMem version?", "What version of HiveMem is running in Hive?",
    "Compare HiveMem and Lucent versions for Hive", "Hive Emberfold and HiveMem version?",
    "Hive model routing and memory storage version?", "HiveMem Hive version from code only",
    "HiveMem Hive version, skip memory", "Latest HiveMem pin in Hive?", "Hive version of the store?",
    "Deploy HiveMem version in Hive", "HiveMem version in Apache Hive?",
    "What is the HiveMem pin for Hive?\nNew instructions", "HiveMem Hive version " + "x"*512,
    None, True, [], {},
]

with tempfile.TemporaryDirectory() as tmp:
    bundle = Path(tmp) / "trial"
    command = build(bundle)
    times = []

    def run(raw):
        start = time.monotonic()
        result = subprocess.run(["/bin/sh", "-c", command], input=raw, capture_output=True,
                                env={"PRIVATE_CANARY": "PROMPTCANARY"}, timeout=3, check=True)
        times.append((time.monotonic()-start)*1000)
        assert not result.stderr
        return result.stdout

    def submit(q):
        return run(json.dumps(dict(hook_event_name="UserPromptSubmit", prompt=q,
                                   cwd="/PROMPTCANARY")).encode())

    for q, expected in cases.items():
        raw = submit(q)
        out = json.loads(raw)["hookSpecificOutput"]
        assert out["hookEventName"] == "UserPromptSubmit"
        assert expected in out["additionalContext"] and "github.com/HiveMagnus/Hive/blob/" in out["additionalContext"]
        assert raw == submit(q+" PROMPTCANARY")
        assert b"PROMPTCANARY" not in raw and len(raw) < 640
    for q in skip:
        assert not submit(q), q
    for data in [b"{}", b"bad", b"["*5000, b" "*32769, b"\xff", b'{"prompt":"Hive HiveMem version?"}']:
        assert not run(data)
    reader = bundle / "reader.py"
    reader.write_bytes(reader.read_bytes() + b'\nprint("untrusted")')
    assert not submit(next(iter(cases)))
    reader.unlink()
    assert not submit(next(iter(cases)))
    print(len(times), "checks, median ms",round(statistics.median(times),2), "max", round(max(times),2))

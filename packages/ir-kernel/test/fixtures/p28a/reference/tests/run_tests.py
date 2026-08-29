from __future__ import annotations

import io
import json
import platform
import sys
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from importlib import metadata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "raw"
RAW.mkdir(parents=True, exist_ok=True)


class PersistingResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.records = []
        self._started = {}

    def startTest(self, test):
        self._started[str(test)] = time.perf_counter()
        super().startTest(test)

    def _record(self, test, status, detail=None):
        started = self._started.pop(str(test), time.perf_counter())
        self.records.append(
            {
                "test": str(test),
                "status": status,
                "durationSeconds": round(time.perf_counter() - started, 6),
                "detail": detail,
            }
        )

    def addSuccess(self, test):
        self._record(test, "PASS")
        super().addSuccess(test)

    def addFailure(self, test, err):
        self._record(test, "FAIL", self._exc_info_to_string(err, test))
        super().addFailure(test, err)

    def addError(self, test, err):
        self._record(test, "ERROR", self._exc_info_to_string(err, test))
        super().addError(test, err)

    def addSkip(self, test, reason):
        self._record(test, "SKIP", reason)
        super().addSkip(test, reason)


class PersistingRunner(unittest.TextTestRunner):
    resultclass = PersistingResult


def main() -> int:
    loader = unittest.TestLoader()
    suite = loader.discover(str(ROOT / "tests"), pattern="test_*.py")
    stream = io.StringIO()
    started = time.perf_counter()
    with redirect_stdout(stream), redirect_stderr(stream):
        runner = PersistingRunner(stream=stream, verbosity=2)
        result = runner.run(suite)
    elapsed = time.perf_counter() - started
    text = stream.getvalue()
    (RAW / "test_output.txt").write_text(text, encoding="utf-8")
    payload = {
        "command": "PYTHONPATH=src python tests/run_tests.py",
        "python": sys.version,
        "platform": platform.platform(),
        "startedUtc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "elapsedSeconds": round(elapsed, 6),
        "testsRun": result.testsRun,
        "passed": len([r for r in result.records if r["status"] == "PASS"]),
        "failed": len(result.failures),
        "errors": len(result.errors),
        "skipped": len(result.skipped),
        "successful": result.wasSuccessful(),
        "records": result.records,
    }
    (RAW / "test_results.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    versions = {
        "python": platform.python_version(),
        "implementation": platform.python_implementation(),
        "platform": platform.platform(),
        "PyYAML": metadata.version("PyYAML"),
        "jsonschema": metadata.version("jsonschema"),
    }
    (RAW / "runtime_versions.json").write_text(
        json.dumps(versions, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(text, end="")
    print(json.dumps({k: payload[k] for k in ["testsRun", "passed", "failed", "errors", "skipped", "successful", "elapsedSeconds"]}, indent=2))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())

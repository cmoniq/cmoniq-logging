"""Cross-language tests (SRQ-CLG-007): Python <-> Bash and Python <-> TypeScript."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import unittest
from pathlib import Path

from cmon_logging import create_logger

from .helpers import AT, find_bash_family, find_ts_dist_index, make_dir, pythonpath_env, test_env


class TestCrossLanguage(unittest.TestCase):
    def test_clg_007_bash_child_joins_python_parent_run(self) -> None:
        parent_dir = make_dir(self)
        parent = create_logger(
            name="parent",
            dir=parent_dir,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        parent.info("from the python parent")

        script_dir = make_dir(self)
        script = Path(script_dir, "crosslang.sh")
        script.write_text(
            "\n".join(
                [
                    "#!/usr/bin/env bash",
                    "set -euo pipefail",
                    f'source "{find_bash_family()}"',
                    'init_clog "crosslang"',
                    'clog_warn "warning from the bash child"',
                    "",
                ]
            ),
            encoding="utf-8",
        )

        result = subprocess.run(
            ["bash", str(script)],
            env={**os.environ, **parent.child_env(), "USER": "tester"},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, f"bash child failed: {result.stderr}")

        archive = Path(parent.archive_path).read_text(encoding="utf-8")
        bash_lines = [l for l in archive.splitlines() if "warning from the bash child" in l]
        self.assertEqual(len(bash_lines), 1)
        self.assertRegex(
            bash_lines[0],
            rf"^\d{{4}}-\d{{2}}-\d{{2}} \d{{2}}:\d{{2}}:\d{{2}}\.\d{{3}}[+-]\d{{2}}:\d{{2}} \| WARN     \| .* \| cmon_trace={re.escape(parent.trace_id)}$",
        )
        self.assertIn("from the python parent", archive)

        child_clog = Path(script_dir, "_clog")
        if child_clog.exists():
            child_archives = [f for f in os.listdir(child_clog) if f.endswith(".log")]
            self.assertEqual(child_archives, [])

        parent.close()
        self.assertEqual(
            os.path.basename(parent.archive_path), "20261205_083000_000_parent_WARN.log"
        )

    def test_clg_007_typescript_child_joins_python_parent_run(self) -> None:
        ts_index = find_ts_dist_index()
        if ts_index is None:
            self.skipTest("TypeScript dist/src/index.js not built")

        parent_dir = make_dir(self)
        parent = create_logger(
            name="py-parent",
            dir=parent_dir,
            now=lambda: AT,
            env=test_env(),
            console=False,
            auto_finalize=False,
        )
        parent.info("from python parent")

        ts_script = Path(make_dir(self), "ts_child.mjs")
        ts_script.write_text(
            "\n".join(
                [
                    f"import {{ createLogger }} from {json.dumps(ts_index)}",
                    'const log = createLogger({ name: "ts-child", console: false, autoFinalize: false })',
                    'log.error("from typescript child", { lang: "ts" })',
                    "log.close()",
                ]
            ),
            encoding="utf-8",
        )

        res = subprocess.run(
            ["node", str(ts_script)],
            env={**os.environ, **parent.child_env(), "USER": "tester"},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, f"node child failed: {res.stderr}")

        parent.info("after ts child")
        parent.close()

        self.assertEqual(
            os.path.basename(parent.archive_path), "20261205_083000_000_py-parent_ERROR.log"
        )
        lines = Path(parent.archive_path).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 4)  # three logged lines and the end line of the run (SRQ-CLG-016)
        self.assertIn("from python parent", lines[0])
        self.assertIn("from typescript child | lang=ts | cmon_trace=", lines[1])
        self.assertIn("after ts child", lines[2])
        for line in lines:
            self.assertTrue(line.endswith(f"cmon_trace={parent.trace_id}"), line)

    def test_clg_007_python_child_joins_typescript_parent_run(self) -> None:
        ts_index = find_ts_dist_index()
        if ts_index is None:
            self.skipTest("TypeScript dist/src/index.js not built")

        work_dir = make_dir(self)
        py_child = Path(work_dir, "py_child.py")
        py_child.write_text(
            "\n".join(
                [
                    "from cmon_logging import create_logger",
                    'with create_logger(name="py-child", console=False, auto_finalize=False) as log:',
                    '    log.error("from python child", {"lang": "py"})',
                ]
            ),
            encoding="utf-8",
        )

        ts_parent = Path(work_dir, "ts_parent.mjs")
        ts_parent.write_text(
            "\n".join(
                [
                    'import { execFileSync } from "node:child_process"',
                    f"import {{ createLogger }} from {json.dumps(ts_index)}",
                    f"const parent = createLogger({{ name: 'ts-parent', dir: {json.dumps(work_dir)}, console: false, autoFinalize: false }})",
                    'parent.info("from typescript parent")',
                    f"execFileSync({json.dumps(sys.executable)}, [{json.dumps(str(py_child))}], {{ env: parent.childEnv() }})",
                    "parent.close()",
                    "process.stdout.write(JSON.stringify({ archivePath: parent.archivePath, traceId: parent.traceId }))",
                ]
            ),
            encoding="utf-8",
        )

        res = subprocess.run(
            ["node", str(ts_parent)],
            env=pythonpath_env(),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(res.returncode, 0, f"ts parent failed: {res.stderr}")
        meta = json.loads(res.stdout)
        self.assertTrue(meta["archivePath"].endswith("_ts-parent_ERROR.log"), meta["archivePath"])
        lines = Path(meta["archivePath"]).read_text(encoding="utf-8").strip().splitlines()
        self.assertEqual(len(lines), 3)  # two logged lines and the end line of the run (SRQ-CLG-016)
        self.assertIn("from typescript parent", lines[0])
        self.assertIn("from python child | lang=py | cmon_trace=", lines[1])
        for line in lines:
            self.assertTrue(line.endswith(f"cmon_trace={meta['traceId']}"), line)


if __name__ == "__main__":
    unittest.main()

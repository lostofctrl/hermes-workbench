"""Discover a repository's runnable tasks and run them with streamed output.

A request names a task by id; the command itself is always re-derived here from
the repository's own files (package.json scripts, Makefile targets,
.hermes/commands.yaml), so no request field ever becomes argv.
"""

from __future__ import annotations

import itertools
import json
import os
import re
import signal
import subprocess
import threading
import time
from pathlib import Path

from .core import CommandError, child_env, hermes_home, strip_ansi, yaml_load

MAX_RUNNING = 8
KEEP_FINISHED = 20
BUFFER_LIMIT = 512 * 1024
_MAKE_TARGET = re.compile(r"^([A-Za-z0-9][A-Za-z0-9_.\-/]*)\s*:(?![=:])", re.M)


def _package_manager(top: Path) -> str:
    for lock, pm in (("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("bun.lockb", "bun"), ("bun.lock", "bun")):
        if (top / lock).exists():
            return pm
    return "npm"


def _commands_file(top: Path) -> dict:
    for name in ("commands.yaml", "commands.yml", "commands.json"):
        path = top / ".hermes" / name
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        if name.endswith(".json"):
            data = json.loads(text)
        elif yaml_load is not None:
            data = yaml_load(text)
        else:
            continue
        if isinstance(data, dict):
            data = data.get("commands", data)
        return {str(k): str(v) for k, v in (data or {}).items() if isinstance(v, (str, int, float))}
    return {}


def discover(top: str) -> list[dict]:
    root = Path(top)
    tasks: list[dict] = []
    for name, command in _commands_file(root).items():
        tasks.append({"id": f"custom:{name}", "kind": "custom", "name": name, "argv": ["bash", "-lc", command],
                      "display": command})
    pkg = root / "package.json"
    if pkg.is_file():
        try:
            scripts = (json.loads(pkg.read_text(encoding="utf-8")) or {}).get("scripts") or {}
        except (json.JSONDecodeError, OSError):
            scripts = {}
        pm = _package_manager(root)
        for name, body in scripts.items():
            tasks.append({"id": f"script:{name}", "kind": "script", "name": name, "argv": [pm, "run", name],
                          "display": f"{pm} run {name}", "detail": str(body)})
    for mk in ("Makefile", "makefile", "GNUmakefile"):
        path = root / mk
        if path.is_file():
            seen = set()
            for target in _MAKE_TARGET.findall(path.read_text(encoding="utf-8", errors="replace")):
                if target.startswith(".") or target in seen or "%" in target:
                    continue
                seen.add(target)
                tasks.append({"id": f"make:{target}", "kind": "make", "name": target, "argv": ["make", target],
                              "display": f"make {target}"})
            break
    return tasks


def public(task: dict) -> dict:
    return {k: v for k, v in task.items() if k != "argv"}


def resolve(top: str, task_id: str) -> dict:
    for task in discover(top):
        if task["id"] == task_id:
            return task
    raise CommandError(f"unknown task {task_id!r} for this repository")


# ───────────────────────── runner ─────────────────────────

class Run:
    def __init__(self, run_id: str, task: dict, top: str, home: str):
        self.id, self.task, self.repo, self.home = run_id, task, top, home
        self.started = time.time()
        self.ended: float | None = None
        self.exit_code: int | None = None
        self.buf = bytearray()
        self.base = 0  # absolute offset of buf[0]
        self.lock = threading.Lock()
        self.proc: subprocess.Popen | None = None
        self.stopping = False

    def append(self, chunk: bytes):
        with self.lock:
            self.buf.extend(chunk)
            if len(self.buf) > BUFFER_LIMIT:
                drop = len(self.buf) - BUFFER_LIMIT
                del self.buf[:drop]
                self.base += drop

    def read(self, since: int) -> dict:
        with self.lock:
            end = self.base + len(self.buf)
            truncated = since < self.base
            start = max(since, self.base) - self.base
            data = bytes(self.buf[start:])
        return {"text": strip_ansi(data.decode("utf-8", errors="replace")), "next": end,
                "truncated": truncated, **self.summary()}

    def summary(self) -> dict:
        return {"id": self.id, "task": public(self.task), "repo": self.repo, "started": self.started,
                "ended": self.ended, "exit_code": self.exit_code, "running": self.ended is None,
                "stopped": self.stopping}


class Runner:
    def __init__(self):
        self.runs: dict[str, Run] = {}
        self.lock = threading.Lock()
        self.ids = itertools.count(1)

    def _prune(self):
        done = sorted((r for r in self.runs.values() if r.ended), key=lambda r: r.ended or 0)
        for r in done[:-KEEP_FINISHED] if len(done) > KEEP_FINISHED else []:
            self.runs.pop(r.id, None)

    def start(self, top: str, task: dict) -> Run:
        home = str(hermes_home())
        with self.lock:
            if sum(1 for r in self.runs.values() if r.ended is None) >= MAX_RUNNING:
                raise CommandError(f"{MAX_RUNNING} tasks are already running; stop one first")
            run = Run(f"r{next(self.ids)}", task, top, home)
            self.runs[run.id] = run
            self._prune()
        env = child_env()
        env.pop("NO_COLOR", None)
        env["FORCE_COLOR"] = "0"
        try:
            run.proc = subprocess.Popen(task["argv"], cwd=top, env=env, stdin=subprocess.DEVNULL,
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
        except OSError as exc:
            run.append(f"failed to start: {exc}\n".encode())
            run.exit_code, run.ended = 127, time.time()
            return run
        run.append(f"$ {task['display']}\n".encode())
        threading.Thread(target=self._pump, args=(run,), daemon=True, name=f"workbench-{run.id}").start()
        return run

    @staticmethod
    def _pump(run: Run):
        assert run.proc and run.proc.stdout
        for chunk in iter(lambda: run.proc.stdout.read1(65536), b""):  # type: ignore[union-attr]
            run.append(chunk)
        run.exit_code = run.proc.wait()
        run.append(f"\n[exit {run.exit_code}]\n".encode())
        run.ended = time.time()

    def get(self, run_id: str) -> Run:
        run = self.runs.get(run_id)
        if not run or run.home != str(hermes_home()):
            raise KeyError(run_id)
        return run

    def list(self, top: str | None = None) -> list[dict]:
        home = str(hermes_home())
        rows = [r for r in self.runs.values() if r.home == home and (top is None or r.repo == top)]
        return [r.summary() for r in sorted(rows, key=lambda r: r.started, reverse=True)]

    def stop(self, run_id: str) -> dict:
        run = self.get(run_id)
        if run.ended is None and run.proc:
            run.stopping = True
            try:
                os.killpg(run.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

            def escalate():
                time.sleep(3)
                if run.ended is None and run.proc:
                    try:
                        os.killpg(run.proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
            threading.Thread(target=escalate, daemon=True).start()
        return run.summary()


RUNNER = Runner()

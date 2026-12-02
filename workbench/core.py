"""Shared plumbing: settings, repository authorization, subprocess runner, cache.

Clients name a repository by path; the backend only acts on paths it can derive
from trusted state (the profile's workspace, recent session cwds, configured
repos, and the worktrees of those). A request can never grant itself access.
"""

from __future__ import annotations

import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
from pathlib import Path
from typing import Any

try:  # core ships hermes_yaml; standalone tests fall back to PyYAML or JSON-only
    from hermes_yaml import safe_load as yaml_load
except ImportError:  # pragma: no cover - depends on environment
    try:
        from yaml import safe_load as yaml_load
    except ImportError:
        yaml_load = None

PLUGIN_ID = "workbench"
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07")
# Variables that must never leak into a child: pairing/proxy state from Orca or
# pm2 makes `orca`/`node` children misbehave (see NODE_CHANNEL_FD abort).
_STRIP_ENV = ("NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE", "ORCA_PAIRING_CODE", "ORCA_ENVIRONMENT")


class CommandError(Exception):
    """A git/gh call failed; the message is safe to show the user."""


def hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes").expanduser()


def _config() -> dict:
    if yaml_load is None:
        return {}
    try:
        data = yaml_load((hermes_home() / "config.yaml").read_text(encoding="utf-8")) or {}
        return data if isinstance(data, dict) else {}
    except Exception:  # unreadable config: defaults
        return {}


def settings() -> dict:
    """This plugin's own settings block (plugins.entries.workbench.settings)."""
    entry = ((_config().get("plugins") or {}).get("entries") or {}).get(PLUGIN_ID) or {}
    value = entry.get("settings", entry.get("config", {})) if isinstance(entry, dict) else {}
    return value if isinstance(value, dict) else {}


def read_only() -> bool:
    return bool(settings().get("read_only", False))


def child_env() -> dict:
    env = {k: v for k, v in os.environ.items() if k not in _STRIP_ENV}
    env.setdefault("GH_PROMPT_DISABLED", "1")
    env["GIT_TERMINAL_PROMPT"] = "0"
    env.setdefault("NO_COLOR", "1")
    return env


def run(argv: list[str], cwd: str | Path, timeout: float = 30.0) -> str:
    """Run a fixed argv (never a shell) and return stdout, or raise CommandError."""
    exe = shutil.which(argv[0], path=child_env().get("PATH"))
    if not exe:
        raise CommandError(f"`{argv[0]}` is not installed on the backend host")
    try:
        proc = subprocess.run(
            [exe, *argv[1:]], cwd=str(cwd), env=child_env(), stdin=subprocess.DEVNULL,
            capture_output=True, text=True, timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        raise CommandError(f"`{' '.join(argv[:3])}` timed out after {int(timeout)}s") from exc
    except OSError as exc:
        raise CommandError(str(exc)) from exc
    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout or "").strip().splitlines()
        raise CommandError(msg[-1] if msg else f"`{argv[0]}` exited {proc.returncode}")
    return proc.stdout


# ───────────────────────── repository authorization ─────────────────────────

def toplevel(path: str | Path) -> str | None:
    p = Path(path).expanduser()
    if not p.is_absolute() or not p.is_dir():
        return None
    try:
        return run(["git", "rev-parse", "--show-toplevel"], p, timeout=5).strip() or None
    except CommandError:
        return None


def worktree_paths(top: str) -> list[str]:
    try:
        out = run(["git", "worktree", "list", "--porcelain"], top, timeout=5)
    except CommandError:
        return []
    return [line[len("worktree "):] for line in out.splitlines() if line.startswith("worktree ")]


def _session_cwds(limit: int = 30) -> list[str]:
    db = hermes_home() / "state.db"
    if not db.exists():
        return []
    try:
        conn = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
        try:
            rows = conn.execute(
                "SELECT cwd FROM sessions WHERE cwd IS NOT NULL AND cwd != '' "
                "GROUP BY cwd ORDER BY MAX(rowid) DESC LIMIT ?", (limit,),
            ).fetchall()
        finally:
            conn.close()
    except Exception:  # schema drift or locked db: no session anchors
        return []
    return [str(r[0]) for r in rows]


def _anchors() -> list[str]:
    out: list[str] = []
    cwd = (_config().get("terminal") or {}).get("cwd")
    if cwd and str(cwd).strip() not in ("", "."):
        out.append(str(cwd).strip())
    out.extend(_session_cwds())
    out.extend(line.strip() for line in str(settings().get("repos") or "").splitlines() if line.strip())
    return out


_ALLOWED_TTL = 20.0
_allowed_lock = threading.Lock()
_allowed_cache: dict[str, tuple[float, frozenset[str]]] = {}


def allowed_repos(refresh: bool = False) -> frozenset[str]:
    key = str(hermes_home())
    now = time.monotonic()
    with _allowed_lock:
        hit = _allowed_cache.get(key)
        if hit and not refresh and now - hit[0] < _ALLOWED_TTL:
            return hit[1]
    found: set[str] = set()
    for anchor in _anchors()[:64]:
        top = toplevel(anchor)
        if top and Path(top).parent != Path(top):
            found.add(top)
    for top in list(found):  # sibling worktrees (incl. ones this plugin created)
        found.update(worktree_paths(top))
    result = frozenset(found)
    with _allowed_lock:
        _allowed_cache[key] = (time.monotonic(), result)
    return result


def authorize(repo: str) -> str:
    """Normalize `repo` to its work-tree root and refuse anything untrusted."""
    if not repo or "\x00" in repo or not Path(repo).expanduser().is_absolute():
        raise PermissionError("repository path must be absolute")
    top = toplevel(repo)
    if not top:
        raise PermissionError("not a git work tree")
    if top not in allowed_repos() and top not in allowed_repos(refresh=True):
        raise PermissionError("repository is not a Hermes workspace, a recent session folder or a configured repo")
    return top


# ───────────────────────── small TTL cache ─────────────────────────

class TTLCache:
    def __init__(self, ttl: float):
        self.ttl = ttl
        self._data: dict[tuple, tuple[float, object]] = {}
        self._lock = threading.Lock()

    def get(self, key: tuple, compute, refresh: bool = False) -> Any:
        now = time.monotonic()
        with self._lock:
            hit = self._data.get(key)
            if hit and not refresh and now - hit[0] < self.ttl:
                return hit[1]
        value = compute()
        with self._lock:
            if len(self._data) > 256:
                self._data.clear()
            self._data[key] = (time.monotonic(), value)
        return value

    def clear(self):
        with self._lock:
            self._data.clear()


def strip_ansi(text: str) -> str:
    return ANSI.sub("", text)

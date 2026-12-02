"""Project → worktree tree for the sidebar, plus pins shared by every desktop.

A project is a main worktree; its linked worktrees hang under it. Built only
from trusted repos (core.allowed_repos), one `git worktree list` and one
`git log --no-walk` per project, so the whole tree stays cheap enough to poll.

Pins live on the backend (`$HERMES_HOME/workbench/prefs.json`), not in the
renderer, so a MacBook and a Windows desktop attached to the same gateway see
the same pinned projects.
"""

from __future__ import annotations

import json
import os
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .core import CommandError, TTLCache, allowed_repos, hermes_home, run, worktree_paths
from .worktrees import list_worktrees

_cache = TTLCache(ttl=15.0)
_prefs_lock = threading.Lock()
PIN_KINDS = ("projects", "worktrees", "sessions")


def _commit_info(main: str, heads: list[str]) -> dict[str, tuple[str, str]]:
    """Full sha → (ISO date, subject) for many commits in one git call.

    Full hashes in and out: a short prefix can be ambiguous (failing the whole call),
    and `%h` grows past 7 chars in big repos."""
    heads = [h for h in dict.fromkeys(heads) if h]
    if not heads:
        return {}
    try:
        out = run(["git", "log", "--no-walk=unsorted", "--format=%H%x00%cI%x00%s", *heads], main, timeout=15)
    except CommandError:
        return {}
    info = {}
    for line in out.splitlines():
        parts = line.split("\0")
        if len(parts) == 3:
            info[parts[0]] = (parts[1], parts[2])
    return info


def _project(main: str) -> dict:
    try:
        rows = list_worktrees(main)
    except CommandError as exc:
        return {"path": main, "name": Path(main).name, "error": str(exc), "worktrees": [], "updatedAt": ""}
    info = _commit_info(main, [r["sha"] for r in rows])
    worktrees = []
    for i, r in enumerate(rows):
        date, subject = info.get(r["sha"], ("", ""))
        worktrees.append({
            "path": r["path"], "name": Path(r["path"]).name, "branch": r["branch"],
            "head": r["head"], "detached": r["detached"], "main": i == 0,
            "missing": not Path(r["path"]).is_dir(), "updatedAt": date, "subject": subject,
        })
    return {"path": main, "name": Path(main).name, "worktrees": worktrees,
            "updatedAt": max((w["updatedAt"] for w in worktrees), default="")}


def tree(refresh: bool = False) -> list[dict]:
    def compute():
        tops = sorted(allowed_repos(refresh=refresh))
        with ThreadPoolExecutor(max_workers=8) as pool:
            mains = sorted({(paths or [t])[0] for t, paths in zip(tops, pool.map(worktree_paths, tops))})
            return list(pool.map(_project, mains))
    return _cache.get((str(hermes_home()),), compute, refresh=refresh)


def clear_cache():
    _cache.clear()


# ───────────────────────── pins ─────────────────────────

def _prefs_path() -> Path:
    return hermes_home() / "workbench" / "prefs.json"


def load_prefs() -> dict:
    try:
        data = json.loads(_prefs_path().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        data = {}
    pins = data.get("pins") if isinstance(data, dict) else None
    pins = pins if isinstance(pins, dict) else {}
    return {"pins": {k: [p for p in pins.get(k, []) if isinstance(p, str)] for k in PIN_KINDS}}


def _known_paths(session_ids: list[str] | None = None) -> dict[str, set[str]]:
    from .sessions import by_ids
    projects = tree()
    return {"projects": {p["path"] for p in projects},
            "worktrees": {w["path"] for p in projects for w in p["worktrees"]},
            "sessions": {s["id"] for s in by_ids(projects, session_ids or [])}}


def set_pin(kind: str, path: str, pinned: bool) -> dict:
    if kind not in PIN_KINDS:  # the route's pattern already enforces this
        raise ValueError(f"kind must be one of {', '.join(PIN_KINDS)}")
    if pinned and path not in _known_paths([path] if kind == "sessions" else None)[kind]:
        raise LookupError("not a known project/worktree")  # not PermissionError: that is an OSError
    with _prefs_lock:
        prefs = load_prefs()
        items = [p for p in prefs["pins"][kind] if p != path]
        if pinned:
            items.insert(0, path)  # newest pin first
        prefs["pins"][kind] = items[:200]
        target = _prefs_path()
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".prefs-")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(prefs, fh, indent=2)
            os.replace(tmp, target)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
    return prefs


def visible_prefs() -> dict:
    """Pins minus paths that no longer exist in the tree (stale entries stay on disk until re-pinned)."""
    prefs = load_prefs()
    known = _known_paths(prefs["pins"]["sessions"])
    return {"pins": {k: [p for p in prefs["pins"][k] if p in known[k]] for k in PIN_KINDS}}

"""Chat sessions mapped onto the project → worktree tree (read-only, from state.db).

The gateway's `session.list` RPC carries no cwd, so the plugin reads the
profile's own state.db read-only, the same way core.allowed_repos already does.
A session belongs to the worktree whose path is the longest prefix of its cwd.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

from .core import hermes_home

# Machinery, not conversations a person opens from a sidebar.
HIDDEN_SOURCES = ("subagent", "cron", "tool", "kanban", "oneshot")
_BASE = (
    "FROM sessions WHERE COALESCE(archived, 0) = 0 AND COALESCE(hidden, 0) = 0 "
    f"AND COALESCE(source, '') NOT IN ({', '.join('?' * len(HIDDEN_SOURCES))}) "
    "AND cwd IS NOT NULL AND cwd != ''"
)


def _connect() -> sqlite3.Connection | None:
    db = hermes_home() / "state.db"
    if not db.exists():
        return None
    try:
        return sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=2)
    except sqlite3.Error:
        return None


def _owner(cwd: str, worktrees: dict[str, dict]) -> tuple[str, dict] | None:
    """Longest worktree path that is `cwd` or one of its parents."""
    best = None
    for path, meta in worktrees.items():
        if cwd == path or cwd.startswith(path.rstrip("/") + "/"):
            if best is None or len(path) > len(best[0]):
                best = (path, meta)
    return best


def index(tree: list[dict]) -> dict[str, dict]:
    """worktree path → {project path, project name, branch} for every worktree in the tree."""
    return {w["path"]: {"project": p["path"], "projectName": p["name"], "branch": w["branch"]}
            for p in tree for w in p["worktrees"]}


def counts(tree: list[dict]) -> dict[str, int]:
    """Visible session count per worktree path, from one GROUP BY over cwd."""
    conn = _connect()
    if conn is None:
        return {}
    try:
        rows = conn.execute(f"SELECT cwd, COUNT(*) {_BASE} GROUP BY cwd", HIDDEN_SOURCES).fetchall()
    except sqlite3.Error:
        return {}
    finally:
        conn.close()
    wts, out = index(tree), {}
    for cwd, n in rows:
        hit = _owner(str(cwd), wts)
        if hit:
            out[hit[0]] = out.get(hit[0], 0) + int(n)
    return out


def recent(tree: list[dict], worktree: str = "", limit: int = 30) -> list[dict]:
    """Newest-activity-first sessions, each tagged with its project/worktree (or none).

    With `worktree`, only sessions owned by that worktree (a nested worktree's
    sessions belong to it, not to the checkout that contains it)."""
    conn = _connect()
    if conn is None:
        return []
    wts = index(tree)
    sql = (f"SELECT id, title, cwd, source, started_at, COALESCE(last_activity_at, ended_at, started_at) AS active, "
           f"message_count, git_branch {_BASE}")
    params: list = list(HIDDEN_SOURCES)
    if worktree:
        sql += " AND (cwd = ? OR cwd LIKE ? ESCAPE '\\')"
        esc = worktree.rstrip("/").replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        params += [worktree, esc + "/%"]
    sql += " ORDER BY active DESC LIMIT ?"
    params.append(max(1, min(int(limit), 200)) * (4 if worktree else 1))  # nested worktrees are filtered below
    try:
        rows = conn.execute(sql, params).fetchall()
    except sqlite3.Error:
        return []
    finally:
        conn.close()
    out = []
    for sid, title, cwd, source, started, active, count, branch in rows:
        hit = _owner(str(cwd), wts)
        if worktree and (hit is None or hit[0] != worktree):
            continue
        meta = hit[1] if hit else None
        out.append({
            "id": sid, "title": title or "Untitled", "cwd": cwd, "source": source or "",
            "startedAt": started or 0, "activeAt": active or 0, "messages": count or 0,
            "worktree": hit[0] if hit else None,
            "project": meta["project"] if meta else None,
            "projectName": meta["projectName"] if meta else Path(str(cwd)).name,
            "branch": (meta["branch"] if meta else "") or (branch or ""),
        })
        if len(out) >= limit:
            break
    return out

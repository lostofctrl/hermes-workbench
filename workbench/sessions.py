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


def _row(r, wts) -> dict:
    sid, title, cwd, source, started, active, count, branch = r
    hit = _owner(str(cwd), wts)
    meta = hit[1] if hit else None
    return {
        "id": sid, "title": title or "Untitled", "cwd": cwd, "source": source or "",
        "startedAt": started or 0, "activeAt": active or 0, "messages": count or 0,
        "worktree": hit[0] if hit else None,
        "project": meta["project"] if meta else None,
        "projectName": meta["projectName"] if meta else Path(str(cwd)).name,
        "branch": (meta["branch"] if meta else "") or (branch or ""),
    }


_COLS = ("SELECT id, title, cwd, source, started_at, COALESCE(last_activity_at, ended_at, started_at) AS active, "
         "message_count, git_branch ")


def by_ids(tree: list[dict], ids: list[str]) -> list[dict]:
    """Visible sessions for `ids`, in the order given (pins); unknown or hidden ids drop out."""
    ids = [i for i in dict.fromkeys(ids) if isinstance(i, str)][:200]
    conn = _connect()
    if conn is None or not ids:
        return []
    try:
        rows = conn.execute(_COLS + _BASE + f" AND id IN ({', '.join('?' * len(ids))})", [*HIDDEN_SOURCES, *ids]).fetchall()
    except sqlite3.Error:
        return []
    finally:
        conn.close()
    wts = index(tree)
    found = {r[0]: _row(r, wts) for r in rows}
    return [found[i] for i in ids if i in found]


def recent(tree: list[dict], worktree: str = "", limit: int = 30) -> list[dict]:
    """Newest-activity-first sessions, each tagged with its project/worktree (or none).

    With `worktree`, only sessions owned by that worktree (a nested worktree's
    sessions belong to it, not to the checkout that contains it)."""
    conn = _connect()
    if conn is None:
        return []
    wts = index(tree)
    sql = _COLS + _BASE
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
    for r in rows:
        row = _row(r, wts)
        if worktree and row["worktree"] != worktree:
            continue
        out.append(row)
        if len(out) >= limit:
            break
    return out

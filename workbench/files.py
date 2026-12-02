"""Fuzzy file finder and read-only preview over a repository's tracked + untracked files."""

from __future__ import annotations

import os
from pathlib import Path

from .core import CommandError, TTLCache, run

MAX_FILES = 60000
PREVIEW_BYTES = 64 * 1024
_cache = TTLCache(ttl=15.0)


def list_files(top: str, refresh: bool = False) -> list[str]:
    def compute():
        out = run(["git", "ls-files", "-co", "--exclude-standard", "-z"], top, timeout=20)
        return sorted({p for p in out.split("\0") if p})[:MAX_FILES]
    return _cache.get((top,), compute, refresh=refresh)


def score(query: str, path: str) -> int | None:
    """Subsequence match; higher is better, None when `query` is not a subsequence.

    Rewards matches in the basename, at word starts, and in contiguous runs, and
    prefers shorter paths, so `apits` finds `api/tasks.py` before deep noise.
    """
    q = query.lower().replace(" ", "")
    if not q:
        return 0
    p = path.lower()
    starts = [i for i, c in enumerate(p) if c == q[0]][:24]
    best = None
    for start in starts:  # greedy from every place the first char occurs; keep the best
        s = _greedy(q, p, start)
        if s is not None and (best is None or s > best):
            best = s
    return None if best is None else best * 100 - len(path)


def _greedy(q: str, p: str, start: int) -> int | None:
    base_start = p.rfind("/") + 1
    pos, total, run_len, prev = start, 0, 0, -2
    for ch in q:
        i = p.find(ch, pos)
        if i < 0:
            return None
        bonus = 1
        if i == prev + 1:
            run_len += 1
            bonus += 2 * run_len
        else:
            run_len = 0
            if prev >= 0:
                bonus -= min(i - prev - 1, 12) // 3  # spread-out matches read as noise
        if i == 0 or p[i - 1] in "/._-":
            bonus += 3
        if i >= base_start:
            bonus += 4
        total += bonus
        prev, pos = i, i + 1
    if q in p[base_start:]:
        total += 10
    return total


def search(top: str, query: str, limit: int = 50) -> list[dict]:
    files = list_files(top)
    if not query.strip():
        picks = [(0, f) for f in files[:limit]]
    else:
        scored = ((score(query, f), f) for f in files)
        picks = sorted(((s, f) for s, f in scored if s is not None), key=lambda x: (-x[0], x[1]))[:limit]
    return [{"path": f, "name": f.rsplit("/", 1)[-1], "dir": f.rsplit("/", 1)[0] if "/" in f else ""} for _, f in picks]


def preview(top: str, rel: str) -> dict:
    if not rel or "\x00" in rel or os.path.isabs(rel):
        raise CommandError("path must be relative to the repository")
    root = Path(top).resolve()
    target = (root / rel).resolve()
    if root not in target.parents or not target.is_file():
        raise CommandError("not a file inside this repository")
    if rel not in set(list_files(top)):
        raise CommandError("file is ignored or not part of this repository")
    size = target.stat().st_size
    with open(target, "rb") as fh:
        data = fh.read(PREVIEW_BYTES)
    if b"\x00" in data[:8192]:
        return {"path": rel, "abs": str(target), "size": size, "binary": True, "text": "", "truncated": size > PREVIEW_BYTES}
    return {"path": rel, "abs": str(target), "size": size, "binary": False,
            "text": data.decode("utf-8", errors="replace"), "truncated": size > PREVIEW_BYTES}


def clear_cache():
    _cache.clear()

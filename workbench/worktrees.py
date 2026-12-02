"""Create task worktrees for an issue or a PR (the only git writes this plugin makes).

Hooks are disabled for these calls (`core.hooksPath=/dev/null`): a repository's
own post-checkout hook is a program the user never approved from this pane.
"""

from __future__ import annotations

import re
from pathlib import Path

from .core import CommandError, allowed_repos, run, settings, worktree_paths

NO_HOOKS = ["-c", "core.hooksPath=/dev/null"]


def _slug(text: str, limit: int = 40) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:limit].rstrip("-") or "task"


def main_worktree(top: str) -> str:
    paths = worktree_paths(top)
    return paths[0] if paths else top


def worktree_root(top: str) -> Path:
    configured = str(settings().get("worktree_root") or "").strip()
    main = Path(main_worktree(top))
    if configured and Path(configured).expanduser().is_absolute():
        return Path(configured).expanduser() / main.name
    return main.parent / f"{main.name}.worktrees"


def list_worktrees(top: str) -> list[dict]:
    out = run(["git", "worktree", "list", "--porcelain"], top, timeout=10)
    rows, cur = [], {}
    for line in out.splitlines() + [""]:
        if not line:
            if cur:
                rows.append(cur)
            cur = {}
        elif line.startswith("worktree "):
            cur = {"path": line[9:], "branch": "", "head": "", "sha": "", "detached": False}
        elif line.startswith("HEAD "):
            cur["sha"], cur["head"] = line[5:], line[5:12]  # full for git, short for display
        elif line.startswith("branch "):
            cur["branch"] = line[7:].removeprefix("refs/heads/")
        elif line == "detached":
            cur["detached"] = True
    return rows


def _has_remote(top: str, name: str = "origin") -> bool:
    try:
        return name in run(["git", "remote"], top, timeout=5).split()
    except CommandError:
        return False


def _default_base(top: str) -> str:
    try:
        ref = run(["git", "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], top, timeout=5).strip()
        return ref.removeprefix("refs/remotes/origin/")
    except CommandError:
        return run(["git", "rev-parse", "--abbrev-ref", "HEAD"], top, timeout=5).strip()


def _existing(top: str, path: Path) -> dict | None:
    for wt in list_worktrees(top):
        if Path(wt["path"]) == path:
            return {**wt, "created": False}
    if path.exists():
        raise CommandError(f"{path} already exists and is not a worktree of this repo")
    return None


def _invalidate():
    allowed_repos(refresh=True)
    from .projects import clear_cache
    clear_cache()


def _finish(top: str, path: Path) -> dict:
    _invalidate()  # the new worktree becomes addressable immediately
    for wt in list_worktrees(top):
        if Path(wt["path"]) == path:
            return {**wt, "created": True}
    raise CommandError("worktree was not created")


def for_issue(top: str, number: int, title: str = "") -> dict:
    number = int(number)
    path = worktree_root(top) / f"issue-{number}"
    found = _existing(top, path)
    if found:
        return found
    base = _default_base(top)
    start = base
    if _has_remote(top):
        try:
            run(["git", *NO_HOOKS, "fetch", "--quiet", "origin", base], top, timeout=90)
            start = f"origin/{base}"
        except CommandError:
            start = base  # offline: branch from the local copy
    branch = f"issue-{number}-{_slug(title)}"
    path.parent.mkdir(parents=True, exist_ok=True)
    run(["git", *NO_HOOKS, "worktree", "add", "--no-track", "-b", branch, str(path), start], top, timeout=120)
    return _finish(top, path)


def _status_one(wt: dict, base: str) -> dict:
    path = wt["path"]
    out = {**wt, "dirty": 0, "ahead": 0, "behind": 0, "against": "", "subject": "", "date": "", "missing": False}
    if not Path(path).is_dir():
        return {**out, "missing": True}
    try:
        porcelain = run(["git", "status", "--porcelain=v1", "-z"], path, timeout=15)
        out["dirty"] = sum(1 for e in porcelain.split("\0") if len(e) > 3 and e[2] == " ")
        log = run(["git", "log", "-1", "--format=%s%x00%cI"], path, timeout=5).rstrip("\n").split("\0")
        out["subject"], out["date"] = (log + ["", ""])[:2]
    except CommandError:
        return out
    for against in ("@{upstream}", base):
        if not against:
            continue
        try:
            counts = run(["git", "rev-list", "--left-right", "--count", f"{against}...HEAD"], path, timeout=10).split()
            out["behind"], out["ahead"], out["against"] = int(counts[0]), int(counts[1]), against
            break
        except (CommandError, IndexError, ValueError):
            continue
    return out


def status(top: str) -> list[dict]:
    """Every worktree with dirty-file count, ahead/behind (upstream, else origin/<default>) and last commit."""
    from concurrent.futures import ThreadPoolExecutor

    rows = list_worktrees(top)
    main = rows[0]["path"] if rows else top
    try:
        base = "origin/" + _default_base(main) if _has_remote(main) else _default_base(main)
    except CommandError:
        base = ""
    with ThreadPoolExecutor(max_workers=8) as pool:
        result = list(pool.map(lambda wt: _status_one(wt, base), rows))
    for i, row in enumerate(result):
        row["main"] = i == 0
    return result


def remove(top: str, path: str, delete_branch: bool = False) -> dict:
    """Remove a linked (non-main) worktree. Never forces: a dirty tree is refused by git.
    `delete_branch` uses `git branch -d`, so an unmerged branch is kept and reported."""
    rows = list_worktrees(top)
    target = next((w for i, w in enumerate(rows) if i > 0 and Path(w["path"]) == Path(path)), None)
    if target is None:
        if rows and Path(rows[0]["path"]) == Path(path):
            raise CommandError("the main worktree cannot be removed")
        raise CommandError("not a linked worktree of this repository")
    main = rows[0]["path"]
    run(["git", *NO_HOOKS, "worktree", "remove", target["path"]], main, timeout=60)
    note = ""
    if delete_branch and target.get("branch"):
        try:
            run(["git", *NO_HOOKS, "branch", "-d", target["branch"]], main, timeout=15)
            note = f"deleted branch {target['branch']}"
        except CommandError as exc:
            note = f"kept branch {target['branch']}: {exc}"
    _invalidate()
    return {"removed": target["path"], "branch": target.get("branch", ""), "note": note}


def for_pr(top: str, number: int) -> dict:
    number = int(number)
    path = worktree_root(top) / f"pr-{number}"
    found = _existing(top, path)
    if found:
        return found
    if not _has_remote(top):
        raise CommandError("this repository has no `origin` remote to fetch the PR from")
    branch = f"pr-{number}"
    run(["git", *NO_HOOKS, "fetch", "--quiet", "origin", f"+refs/pull/{number}/head:refs/heads/{branch}"], top, timeout=120)
    path.parent.mkdir(parents=True, exist_ok=True)
    run(["git", *NO_HOOKS, "worktree", "add", str(path), branch], top, timeout=120)
    return _finish(top, path)

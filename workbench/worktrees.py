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
            cur = {"path": line[9:], "branch": "", "head": "", "detached": False}
        elif line.startswith("HEAD "):
            cur["head"] = line[5:12]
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


def _finish(top: str, path: Path) -> dict:
    allowed_repos(refresh=True)  # the new worktree becomes addressable immediately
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

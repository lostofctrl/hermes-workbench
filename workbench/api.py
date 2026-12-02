"""HTTP routes mounted at /api/plugins/workbench/.

Reads are GET. Writes (create a worktree, run/stop a task) are POST, require
`confirm: true` (the pane's confirm dialog), and are refused when the plugin's
`read_only` setting is on. Every route authorizes the repository first.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from . import about, files, fsops, gh, projects, sessions, tasks, worktrees
from .core import CommandError, allowed_repos, authorize, read_only, run, toplevel

router = APIRouter()
VERSION = "0.8.0"
RepoQ = Query(min_length=2, max_length=1024)


def _repo(repo: str) -> str:
    try:
        return authorize(repo)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc


def _guard(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except CommandError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _write_gate(confirm: bool):
    if read_only():
        raise HTTPException(status_code=403, detail="workbench is in read-only mode (plugins.entries.workbench.settings.read_only)")
    if confirm is not True:
        raise HTTPException(status_code=400, detail="confirmation required")


def _branch(top: str) -> str:
    try:
        name = run(["git", "rev-parse", "--abbrev-ref", "HEAD"], top, timeout=5).strip()
        if name == "HEAD":  # detached: show where, not the literal ref name
            return "detached@" + run(["git", "rev-parse", "--short", "HEAD"], top, timeout=5).strip()
        return name
    except CommandError:
        return ""


# ───────────────────────── about / update facts ─────────────────────────

@router.get("/about")
def about_route(check: bool = False):
    """Running vs on-disk vs GitHub version. `check` fetches origin (network); reads only."""
    return about.facts(VERSION, check)


# ───────────────────────── repos ─────────────────────────

@router.get("/repos")
def repos(cwd: str = Query(default="", max_length=1024), refresh: bool = False):
    """Addressable repositories; `current` is the one containing `cwd` when it is trusted."""
    allowed = allowed_repos(refresh=refresh)
    current = None
    if cwd:
        top = toplevel(cwd)
        if top and top in allowed:
            current = top
    rows = [{"path": p, "name": Path(p).name} for p in sorted(allowed)[:128]]
    return {"version": VERSION, "current": current, "repos": rows, "readOnly": read_only()}


# ───────────────────────── GitHub (read-only) ─────────────────────────

@router.get("/gh/overview")
def gh_overview(repo: str = RepoQ, refresh: bool = False):
    top = _repo(repo)
    info = _guard(gh.repo_info, top, refresh)
    return {"repo": top, "name": Path(top).name, "branch": _branch(top), **info,
            "pr": gh.current_pr(top, refresh)}


@router.get("/gh/prs")
def gh_prs(repo: str = RepoQ, mine: bool = False, refresh: bool = False):
    top = _repo(repo)
    return {"repo": top, "items": _guard(gh.list_prs, top, mine, refresh)}


@router.get("/gh/issues")
def gh_issues(repo: str = RepoQ, mine: bool = False, refresh: bool = False):
    top = _repo(repo)
    return {"repo": top, "items": _guard(gh.list_issues, top, mine, refresh)}


@router.get("/gh/pr")
def gh_pr(repo: str = RepoQ, number: int = Query(ge=1), refresh: bool = False):
    return _guard(gh.view_pr, _repo(repo), number, refresh)


@router.get("/gh/issue")
def gh_issue(repo: str = RepoQ, number: int = Query(ge=1), refresh: bool = False):
    return _guard(gh.view_issue, _repo(repo), number, refresh)


# ───────────────────────── worktrees ─────────────────────────

class WorktreeBody(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    number: int = Field(ge=1)
    title: str = Field(default="", max_length=300)
    confirm: bool = False


@router.get("/worktrees")
def worktree_list(repo: str = RepoQ):
    top = _repo(repo)
    return {"repo": top, "root": str(worktrees.worktree_root(top)), "items": _guard(worktrees.list_worktrees, top)}


@router.get("/worktrees/status")
def worktree_status(repo: str = RepoQ):
    """Worktrees with dirty/ahead/behind/last commit. Git only (fast); the page joins
    open PRs from /gh/prs by branch name so a cold `gh` never delays the list."""
    top = _repo(repo)
    return {"repo": top, "root": str(worktrees.worktree_root(top)), "items": _guard(worktrees.status, top)}


class RemoveBody(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    path: str = Field(min_length=2, max_length=1024)
    delete_branch: bool = False
    confirm: bool = False


@router.post("/worktrees/remove")
def worktree_remove(body: RemoveBody):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _guard(worktrees.remove, top, body.path, body.delete_branch)


@router.post("/worktrees/issue")
def worktree_issue(body: WorktreeBody):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _guard(worktrees.for_issue, top, body.number, body.title)


@router.post("/worktrees/pr")
def worktree_pr(body: WorktreeBody):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _guard(worktrees.for_pr, top, body.number)


# ───────────────────────── project tree + pins ─────────────────────────

@router.get("/projects")
def project_tree(refresh: bool = False):
    tree = projects.tree(refresh)
    n = sessions.counts(tree)
    items = [{**p, "worktrees": [{**w, "sessions": n.get(w["path"], 0)} for w in p["worktrees"]]} for p in tree]
    return {"items": items, "prefs": projects.visible_prefs()}


@router.get("/sessions")
def session_list(worktree: str = Query(default="", max_length=1024), limit: int = Query(default=30, ge=1, le=200),
                 pinned: bool = False):
    """Recent chats tagged with their project/worktree; `worktree` narrows to one known worktree;
    `pinned` returns the pinned sessions in pin order. Pinned rows are flagged and, inside a
    worktree, listed first."""
    tree = projects.tree()
    pins = projects.load_prefs()["pins"]["sessions"]
    if pinned:
        return {"items": [{**s, "pinned": True} for s in sessions.by_ids(tree, pins)]}
    if worktree and worktree not in sessions.index(tree):
        raise HTTPException(status_code=403, detail="not a known worktree")
    items = [{**s, "pinned": s["id"] in pins} for s in sessions.recent(tree, worktree, limit)]
    if worktree:
        own = [{**s, "pinned": True} for s in sessions.by_ids(tree, pins) if s["worktree"] == worktree]
        rest = [s for s in items if not s["pinned"]]
        items = (own + rest)[:max(limit, len(own))]
    return {"items": items}


class PinBody(BaseModel):
    kind: str = Field(pattern="^(projects|worktrees|sessions)$")
    path: str = Field(min_length=2, max_length=1024)
    pinned: bool


@router.post("/prefs/pin")
def pin(body: PinBody):
    """A presentation preference, not a repo write: allowed in read-only mode, no confirm."""
    try:
        return projects.set_pin(body.kind, body.path, body.pinned)
    except LookupError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"could not save pins: {exc.strerror or exc}") from exc


# ───────────────────────── files (read-only) ─────────────────────────

@router.get("/files/search")
def file_search(repo: str = RepoQ, q: str = Query(default="", max_length=200), limit: int = Query(default=50, ge=1, le=200)):
    top = _repo(repo)
    return {"repo": top, "items": _guard(files.search, top, q, limit)}


@router.get("/files/preview")
def file_preview(repo: str = RepoQ, path: str = Query(min_length=1, max_length=2048)):
    return _guard(files.preview, _repo(repo), path)


# ───────────────────────── explorer ─────────────────────────

@router.get("/fs/list")
def fs_list(repo: str = RepoQ, path: str = Query(default="", max_length=2048)):
    return _guard(fsops.list_dir, _repo(repo), path)


@router.get("/fs/vscode")
def fs_vscode(repo: str = RepoQ, path: str = Query(default="", max_length=2048)):
    return _guard(fsops.vscode_url, _repo(repo), path)


class FsCreate(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    parent: str = Field(default="", max_length=2048)
    name: str = Field(min_length=1, max_length=255)
    folder: bool = False
    confirm: bool = False


class FsRename(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    path: str = Field(min_length=1, max_length=2048)
    name: str = Field(min_length=1, max_length=255)
    confirm: bool = False


class FsTrash(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    path: str = Field(min_length=1, max_length=2048)
    confirm: bool = False


def _fs_write(fn, *args):
    try:
        out = _guard(fn, *args)
    except OSError as exc:
        raise HTTPException(status_code=400, detail=exc.strerror or str(exc)) from exc
    files.clear_cache()
    return out


@router.post("/fs/create")
def fs_create(body: FsCreate):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _fs_write(fsops.create, top, body.parent, body.name, body.folder)


@router.post("/fs/rename")
def fs_rename(body: FsRename):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _fs_write(fsops.rename, top, body.path, body.name)


@router.post("/fs/trash")
def fs_trash(body: FsTrash):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    return _fs_write(fsops.trash, top, body.path)


# ───────────────────────── tasks / runs ─────────────────────────

class RunBody(BaseModel):
    repo: str = Field(min_length=2, max_length=1024)
    task: str = Field(min_length=1, max_length=300)
    confirm: bool = False


class StopBody(BaseModel):
    confirm: bool = False


@router.get("/tasks")
def task_list(repo: str = RepoQ):
    top = _repo(repo)
    return {"repo": top, "items": [tasks.public(t) for t in _guard(tasks.discover, top)]}


@router.get("/runs")
def run_list(repo: str = Query(default="", max_length=1024)):
    top = _repo(repo) if repo else None
    return {"items": tasks.RUNNER.list(top)}


@router.post("/runs")
def run_start(body: RunBody):
    top = _repo(body.repo)
    _write_gate(body.confirm)
    task = _guard(tasks.resolve, top, body.task)
    return _guard(tasks.RUNNER.start, top, task).summary()


def _run(run_id: str):
    try:
        return tasks.RUNNER.get(run_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="no such run") from exc


@router.get("/runs/{run_id}/log")
def run_log(run_id: str, since: int = Query(default=0, ge=0)):
    return _run(run_id).read(since)


@router.post("/runs/{run_id}/stop")
def run_stop(run_id: str, body: StopBody | None = None):
    _run(run_id)  # 404 before the read-only gate leaks anything
    if read_only():
        raise HTTPException(status_code=403, detail="workbench is in read-only mode")
    return tasks.RUNNER.stop(run_id)

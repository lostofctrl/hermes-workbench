"""File-explorer operations inside one authorized repository.

Every path a client sends is relative to the repo root and resolved here; it
must stay inside the root after symlink resolution and never touch `.git`.
Delete moves to the freedesktop trash (~/.local/share/Trash), so it can be
undone from any file manager; nothing is removed outright.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import socket
import urllib.parse
from datetime import datetime
from pathlib import Path

from .core import CommandError, child_env, hermes_home, settings

MAX_ENTRIES = 5000
_NAME_BAD = re.compile(r"[\x00/]")
_natural = re.compile(r"(\d+)")


def _natural_key(name: str):
    return [int(p) if p.isdigit() else p.lower() for p in _natural.split(name)]


def resolve(top: str, rel: str, *, must_exist: bool = True) -> Path:
    """`rel` (POSIX, relative to the repo root; "" = root) → absolute path, or CommandError."""
    rel = (rel or "").strip().strip("/")
    if "\x00" in rel or rel.startswith("~") or os.path.isabs(rel):
        raise CommandError("path must be relative to the repository")
    root = Path(top).resolve()
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if ".." in parts:
        raise CommandError("path may not contain '..'")
    if parts and parts[0] == ".git":
        raise CommandError("the .git directory is off limits")
    if not parts:
        return root
    target = root.joinpath(*parts)
    # Resolve the parent (the leaf may not exist yet, or be a symlink we act on itself).
    if not _inside(root, target.parent.resolve()):
        raise CommandError("path escapes the repository")
    if must_exist and not (target.exists() or target.is_symlink()):
        raise CommandError("no such file or folder")
    return target


def _inside(root: Path, p: Path) -> bool:
    return p == root or root in p.parents


def _folder(top: str, rel: str) -> Path:
    """A folder whose CONTENTS we read or write: also its own symlink target must stay inside."""
    d = resolve(top, rel)
    if not _inside(Path(top).resolve(), d.resolve()):
        raise CommandError("path escapes the repository")
    if not d.is_dir():
        raise CommandError("not a folder")
    return d


def _rel(top: str, path: Path) -> str:
    return path.relative_to(Path(top).resolve()).as_posix() if path != Path(top).resolve() else ""


def _ignored(top: str, rels: list[str]) -> set[str]:
    if not rels:
        return set()
    # check-ignore exits 1 when nothing matches, which is not an error here.
    proc = subprocess.run(["git", "check-ignore", "--no-index", "--stdin", "-z"], cwd=top, env=child_env(),
                          input="\0".join(rels) + "\0", capture_output=True, text=True, timeout=10)
    if proc.returncode not in (0, 1):
        return set()
    return {p for p in proc.stdout.split("\0") if p}


def list_dir(top: str, rel: str = "") -> dict:
    d = _folder(top, rel)
    entries = []
    with os.scandir(d) as it:
        for e in it:
            if e.name == ".git" and not rel:
                continue
            try:
                is_dir = e.is_dir()
                st = e.stat(follow_symlinks=False)
            except OSError:
                continue
            entries.append({"name": e.name, "path": f"{rel.strip('/')}/{e.name}".lstrip("/"), "dir": is_dir,
                            "symlink": e.is_symlink(), "size": 0 if is_dir else st.st_size, "mtime": st.st_mtime})
            if len(entries) >= MAX_ENTRIES:
                break
    ignored = _ignored(top, [x["path"] + ("/" if x["dir"] else "") for x in entries])
    for x in entries:
        x["ignored"] = (x["path"] + ("/" if x["dir"] else "")) in ignored or x["path"] in ignored
    entries.sort(key=lambda x: (not x["dir"], _natural_key(x["name"])))
    return {"path": rel.strip("/"), "entries": entries, "truncated": len(entries) >= MAX_ENTRIES}


def _check_name(name: str) -> str:
    name = (name or "").strip()
    if not name or name in (".", "..") or _NAME_BAD.search(name) or len(name) > 255:
        raise CommandError("invalid name")
    if name == ".git":
        raise CommandError("the .git directory is off limits")
    return name


def create(top: str, parent: str, name: str, folder: bool) -> dict:
    _folder(top, parent)
    target = resolve(top, f"{parent.strip('/')}/{_check_name(name)}".lstrip("/"), must_exist=False)
    if target.exists() or target.is_symlink():
        raise CommandError(f"{target.name} already exists")
    if folder:
        target.mkdir()
    else:
        target.touch(exist_ok=False)
    return {"path": _rel(top, target), "dir": folder}


def rename(top: str, rel: str, new_name: str) -> dict:
    src = resolve(top, rel)
    if src == Path(top).resolve():
        raise CommandError("the repository root cannot be renamed here")
    dst = resolve(top, f"{_rel(top, src.parent)}/{_check_name(new_name)}".lstrip("/"), must_exist=False)
    if dst.exists() or dst.is_symlink():
        raise CommandError(f"{dst.name} already exists")
    src.rename(dst)
    return {"path": _rel(top, dst)}


def _trash_dir() -> Path:
    base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    return base / "Trash"


def trash(top: str, rel: str) -> dict:
    """Move to the freedesktop trash (files/ + info/<name>.trashinfo)."""
    src = resolve(top, rel)
    if src == Path(top).resolve():
        raise CommandError("the repository root cannot be deleted here")
    tdir = _trash_dir()
    (tdir / "files").mkdir(parents=True, exist_ok=True)
    (tdir / "info").mkdir(parents=True, exist_ok=True)
    name, n = src.name, 1
    while (tdir / "files" / name).exists() or (tdir / "info" / f"{name}.trashinfo").exists():
        n += 1
        name = f"{src.stem}.{n}{src.suffix}" if src.suffix and not src.is_dir() else f"{src.name}.{n}"
    info = (f"[Trash Info]\nPath={urllib.parse.quote(str(src.absolute()))}\n"
            f"DeletionDate={datetime.now().strftime('%Y-%m-%dT%H:%M:%S')}\n")
    (tdir / "info" / f"{name}.trashinfo").write_text(info, encoding="utf-8")
    try:
        shutil.move(str(src), str(tdir / "files" / name))  # a rename on the same filesystem, else copy + remove
    except Exception:
        (tdir / "info" / f"{name}.trashinfo").unlink(missing_ok=True)
        raise
    return {"path": rel, "trashed": str(tdir / "files" / name)}


# ───────────────────────── VS Code link ─────────────────────────

def _authority() -> str:
    """Which VS Code remote the desktop should open: setting → /code's serverName → WSL distro → ssh user@host."""
    configured = str(settings().get("vscode_remote") or "").strip()
    if configured:
        return configured
    try:
        import json
        name = json.loads((hermes_home() / "code-settings.json").read_text()).get("serverName")
        if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9._@-]+", name):
            return f"ssh-remote+{name}"
    except (OSError, ValueError):
        pass
    user = os.environ.get("USER") or "user"
    return f"ssh-remote+{user}@{socket.gethostname()}"


def vscode_url(top: str, rel: str) -> dict:
    target = resolve(top, rel)
    path = "/".join(urllib.parse.quote(seg) for seg in str(target).split("/"))
    link = f"vscode://vscode-remote/{_authority()}{path}"
    # The desktop opens only http(s)/mailto externally; vscode.dev forwards to the vscode:// handler.
    return {"link": link, "url": "https://vscode.dev/redirect?url=" + urllib.parse.quote(link, safe=""), "path": str(target)}

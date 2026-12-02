"""Version facts for the Settings page: what runs, what is on disk, what GitHub has.

`running` is the version this process imported (api.VERSION). `installed` is
plugin.yaml on disk now. They differ after `hermes plugins update` until the
gateway restarts, which is when new routes appear.
"""

from __future__ import annotations

import re
from pathlib import Path

from .core import CommandError, run

PLUGIN_DIR = Path(__file__).resolve().parents[1]
_VERSION = re.compile(r"^version:\s*(\S+)", re.M)


def _yaml_version(text: str) -> str:
    m = _VERSION.search(text or "")
    return m.group(1) if m else ""


def _git(args: list[str], timeout: float = 10) -> str:
    return run(["git", *args], PLUGIN_DIR, timeout=timeout).strip()


def facts(running: str, check: bool = False) -> dict:
    out = {"running": running, "installed": "", "dir": str(PLUGIN_DIR), "head": "", "remote": "",
           "latest": "", "latestSha": "", "checked": False, "error": ""}
    try:
        out["installed"] = _yaml_version((PLUGIN_DIR / "plugin.yaml").read_text(encoding="utf-8"))
    except OSError as exc:
        out["error"] = str(exc)
    try:
        out["head"] = _git(["rev-parse", "--short", "HEAD"])
        out["remote"] = _git(["remote", "get-url", "origin"])
    except CommandError:
        return out  # not a git install (a copied folder): nothing to compare against
    if not check:
        return out
    try:
        branch = _git(["rev-parse", "--abbrev-ref", "origin/HEAD"]).removeprefix("origin/") or "main"
    except CommandError:
        branch = "main"
    try:
        _git(["fetch", "--quiet", "origin", branch], timeout=45)
        out["latestSha"] = _git(["rev-parse", "--short", f"origin/{branch}"])
        out["latest"] = _yaml_version(_git(["show", f"origin/{branch}:plugin.yaml"]))
        out["checked"] = True
    except CommandError as exc:
        out["error"] = f"could not reach {out['remote'] or 'origin'}: {exc}"
    return out

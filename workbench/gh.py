"""Read-only GitHub views through the `gh` CLI (`--json` only, fixed argv)."""

from __future__ import annotations

import json
import re

from .core import CommandError, TTLCache, run

_cache = TTLCache(ttl=20.0)

PR_LIST_FIELDS = "number,title,author,headRefName,baseRefName,isDraft,url,updatedAt,reviewDecision,statusCheckRollup,labels"
PR_VIEW_FIELDS = (
    "number,title,body,url,author,state,headRefName,baseRefName,isDraft,mergeable,reviewDecision,"
    "statusCheckRollup,additions,deletions,changedFiles"
)
ISSUE_LIST_FIELDS = "number,title,author,labels,url,updatedAt,assignees"
ISSUE_VIEW_FIELDS = "number,title,body,url,author,labels,state,assignees"
BODY_LIMIT = 8000
LIST_LIMIT = 30
_SERVER_ERROR = re.compile(r"HTTP 5\d\d|timed out|Gateway Timeout|Bad Gateway", re.I)


def _gh(top: str, args: list[str], refresh: bool = False, timeout: float = 30.0):
    def compute():
        out = run(["gh", *args], top, timeout=timeout)
        try:
            return json.loads(out or "null")
        except json.JSONDecodeError as exc:
            raise CommandError("gh returned non-JSON output") from exc
    return _cache.get((top, tuple(args)), compute, refresh=refresh)


def _check_state(item: dict) -> str:
    """One check → pass | fail | pending | skip (CheckRun or legacy StatusContext)."""
    if item.get("__typename") == "StatusContext" or "context" in item:
        return {"SUCCESS": "pass", "FAILURE": "fail", "ERROR": "fail", "PENDING": "pending", "EXPECTED": "pending"}.get(
            str(item.get("state", "")).upper(), "pending")
    if str(item.get("status", "")).upper() != "COMPLETED":
        return "pending"
    conclusion = str(item.get("conclusion", "")).upper()
    if conclusion in ("SUCCESS", "NEUTRAL"):
        return "pass"
    if conclusion in ("SKIPPED", "STALE"):
        return "skip"
    return "fail"


def summarize_checks(rollup) -> dict:
    items = rollup if isinstance(rollup, list) else []
    checks = [{"name": i.get("name") or i.get("context") or "check", "state": _check_state(i),
               "url": i.get("detailsUrl") or i.get("targetUrl") or ""} for i in items if isinstance(i, dict)]
    counts = {s: sum(1 for c in checks if c["state"] == s) for s in ("pass", "fail", "pending", "skip")}
    if not checks:
        state = "none"
    elif counts["fail"]:
        state = "fail"
    elif counts["pending"]:
        state = "pending"
    else:
        state = "pass"
    return {"state": state, "counts": counts, "checks": checks}


def _login(user) -> str:
    return (user or {}).get("login", "") if isinstance(user, dict) else ""


def _labels(items) -> list[str]:
    return [l.get("name", "") for l in items or [] if isinstance(l, dict)]


def _pr_row(pr: dict) -> dict:
    checks = summarize_checks(pr.get("statusCheckRollup"))
    return {
        "number": pr.get("number"), "title": pr.get("title", ""), "author": _login(pr.get("author")),
        "head": pr.get("headRefName", ""), "base": pr.get("baseRefName", ""), "draft": bool(pr.get("isDraft")),
        "url": pr.get("url", ""), "updatedAt": pr.get("updatedAt", ""), "review": pr.get("reviewDecision") or "",
        "labels": _labels(pr.get("labels")), "checks": {"state": checks["state"], "counts": checks["counts"]},
    }


def repo_info(top: str, refresh: bool = False) -> dict:
    data = _gh(top, ["repo", "view", "--json", "nameWithOwner,url,defaultBranchRef"], refresh, timeout=20)
    return {"slug": data.get("nameWithOwner", ""), "url": data.get("url", ""),
            "defaultBranch": (data.get("defaultBranchRef") or {}).get("name", "")}


def list_prs(top: str, mine: bool = False, refresh: bool = False) -> list[dict]:
    """Open PRs. GitHub's GraphQL 502s on big repos when check rollups ride along,
    so a server error retries once without them (rows then say checks "unknown")."""
    who = ["--author", "@me"] if mine else []
    base = ["pr", "list", "--state", "open", "--limit", str(LIST_LIMIT), *who, "--json"]
    try:
        rows = _gh(top, [*base, PR_LIST_FIELDS], refresh)
    except CommandError as exc:
        if not _SERVER_ERROR.search(str(exc)):
            raise
        rows = _gh(top, [*base, PR_LIST_FIELDS.replace(",statusCheckRollup", "")], refresh)
        return [{**_pr_row(p), "checks": {"state": "unknown", "counts": {}}} for p in rows or []]
    return [_pr_row(p) for p in rows or []]


def list_issues(top: str, mine: bool = False, refresh: bool = False) -> list[dict]:
    args = ["issue", "list", "--state", "open", "--limit", str(LIST_LIMIT), "--json", ISSUE_LIST_FIELDS]
    if mine:
        args += ["--assignee", "@me"]
    return [{"number": i.get("number"), "title": i.get("title", ""), "author": _login(i.get("author")),
             "labels": _labels(i.get("labels")), "url": i.get("url", ""), "updatedAt": i.get("updatedAt", ""),
             "assignees": [_login(a) for a in i.get("assignees") or []]} for i in _gh(top, args, refresh) or []]


def view_pr(top: str, number: int, refresh: bool = False) -> dict:
    pr = _gh(top, ["pr", "view", str(int(number)), "--json", PR_VIEW_FIELDS], refresh)
    row = _pr_row(pr)
    row.update({"body": (pr.get("body") or "")[:BODY_LIMIT], "state": pr.get("state", ""),
                "mergeable": pr.get("mergeable", ""), "additions": pr.get("additions", 0),
                "deletions": pr.get("deletions", 0), "changedFiles": pr.get("changedFiles", 0),
                "checks": summarize_checks(pr.get("statusCheckRollup"))})
    return row


def view_issue(top: str, number: int, refresh: bool = False) -> dict:
    i = _gh(top, ["issue", "view", str(int(number)), "--json", ISSUE_VIEW_FIELDS], refresh)
    return {"number": i.get("number"), "title": i.get("title", ""), "body": (i.get("body") or "")[:BODY_LIMIT],
            "url": i.get("url", ""), "author": _login(i.get("author")), "labels": _labels(i.get("labels")),
            "state": i.get("state", ""), "assignees": [_login(a) for a in i.get("assignees") or []]}


def current_pr(top: str, refresh: bool = False) -> dict | None:
    """The PR for the checked-out branch, or None when there is none."""
    try:
        pr = _gh(top, ["pr", "view", "--json", "number,title,url,state,statusCheckRollup"], refresh, timeout=20)
    except CommandError:
        return None
    if not isinstance(pr, dict) or not pr.get("number"):
        return None
    return {"number": pr["number"], "title": pr.get("title", ""), "url": pr.get("url", ""),
            "state": pr.get("state", ""), "checks": summarize_checks(pr.get("statusCheckRollup"))}


def clear_cache():
    _cache.clear()

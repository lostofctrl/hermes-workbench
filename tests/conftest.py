"""Fixtures: a temp HERMES_HOME, a real git repo with an `origin`, and a fake `gh` on PATH."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

FIXTURES = {
    "repo": {"nameWithOwner": "acme/widget", "url": "https://github.com/acme/widget",
             "defaultBranchRef": {"name": "main"}},
    "prs": [
        {"number": 7, "title": "Add login", "author": {"login": "ann"}, "headRefName": "login",
         "baseRefName": "main", "isDraft": False, "url": "https://github.com/acme/widget/pull/7",
         "updatedAt": "2026-12-01T10:00:00Z", "reviewDecision": "APPROVED", "labels": [{"name": "feat"}],
         "statusCheckRollup": [
             {"__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": "SUCCESS"},
             {"__typename": "CheckRun", "name": "lint", "status": "COMPLETED", "conclusion": "FAILURE"},
         ]},
        {"number": 8, "title": "WIP docs", "author": {"login": "bob"}, "headRefName": "docs",
         "baseRefName": "main", "isDraft": True, "url": "https://github.com/acme/widget/pull/8",
         "updatedAt": "2026-12-01T11:00:00Z", "reviewDecision": "", "labels": [],
         "statusCheckRollup": [
             {"__typename": "CheckRun", "name": "test", "status": "IN_PROGRESS", "conclusion": ""},
             {"__typename": "StatusContext", "context": "ci/legacy", "state": "SUCCESS"},
         ]},
    ],
    "issues": [
        {"number": 12, "title": "Crash on empty input!", "author": {"login": "cat"}, "labels": [{"name": "bug"}],
         "url": "https://github.com/acme/widget/issues/12", "updatedAt": "2026-12-01T09:00:00Z",
         "assignees": [{"login": "ann"}]},
    ],
}

FAKE_GH = textwrap.dedent('''\
    #!/usr/bin/env python3
    import json, os, sys
    fx = json.load(open(os.environ["FAKE_GH_FIXTURES"]))
    with open(os.environ["FAKE_GH_LOG"], "a") as log:
        log.write(json.dumps(sys.argv[1:]) + "\\n")
    a = sys.argv[1:]
    def out(v):
        print(json.dumps(v)); sys.exit(0)
    if a[:2] == ["repo", "view"]: out(fx["repo"])
    if a[:2] == ["pr", "list"] and os.environ.get("FAKE_GH_502") and "statusCheckRollup" in a[-1]:
        print("HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)", file=sys.stderr); sys.exit(1)
    if a[:2] == ["pr", "list"]: out(fx["prs"][:1] if "--author" in a else fx["prs"])
    if a[:2] == ["issue", "list"]: out(fx["issues"])
    if a[:2] == ["pr", "view"]:
        if a[2].startswith("--"):
            if os.environ.get("FAKE_GH_CURRENT"): out(fx["prs"][0])
            print("no pull requests found for branch", file=sys.stderr); sys.exit(1)
        pr = next(p for p in fx["prs"] if p["number"] == int(a[2]))
        out({**pr, "body": "Body of " + pr["title"], "state": "OPEN", "mergeable": "MERGEABLE",
             "additions": 3, "deletions": 1, "changedFiles": 2})
    if a[:2] == ["issue", "view"]:
        i = next(i for i in fx["issues"] if i["number"] == int(a[2]))
        out({**i, "body": "Steps to reproduce", "state": "OPEN"})
    print("unknown command " + " ".join(a), file=sys.stderr); sys.exit(2)
''')


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def env(tmp_path, monkeypatch):
    home = tmp_path / "hermes"
    home.mkdir()
    # origin: a bare repo with one commit on main and a PR ref
    seed = tmp_path / "seed"
    seed.mkdir()
    git(seed, "init", "-q", "-b", "main")
    git(seed, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init")
    (seed / "package.json").write_text(json.dumps({"scripts": {"hello": "echo hi-from-script", "sleepy": "sleep 30"}}))
    (seed / "Makefile").write_text(".PHONY: build\nbuild:\n\techo building\nVAR := 1\n%.o: %.c\n\tcc\ntest: build\n\techo t\n")
    (seed / ".hermes").mkdir()
    (seed / ".hermes" / "commands.json").write_text(json.dumps({"greet": "echo custom $((1+1))"}))
    git(seed, "add", "-A")
    git(seed, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "files")
    git(seed, "checkout", "-q", "-b", "feature")
    git(seed, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "pr work")
    git(seed, "checkout", "-q", "main")
    origin = tmp_path / "origin.git"
    git(tmp_path, "clone", "-q", "--bare", str(seed), str(origin))
    git(origin, "update-ref", "refs/pull/7/head", git(origin, "rev-parse", "feature").strip())
    repo = tmp_path / "work" / "widget"
    repo.parent.mkdir()
    git(tmp_path, "clone", "-q", str(origin), str(repo))
    other = tmp_path / "other"
    other.mkdir()
    git(other, "init", "-q", "-b", "main")

    (home / "config.yaml").write_text(
        "plugins:\n  entries:\n    workbench:\n      settings:\n        repos: |\n          " + str(repo) + "\n")
    bindir = tmp_path / "bin"
    bindir.mkdir()
    (bindir / "gh").write_text(FAKE_GH)
    (bindir / "gh").chmod(0o755)
    fixtures = tmp_path / "fixtures.json"
    fixtures.write_text(json.dumps(FIXTURES))
    log = tmp_path / "gh.log"
    log.write_text("")
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("PATH", f"{bindir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_GH_FIXTURES", str(fixtures))
    monkeypatch.setenv("FAKE_GH_LOG", str(log))
    monkeypatch.setenv("NODE_CHANNEL_FD", "3")  # must never reach a child

    from workbench import core, gh
    core._allowed_cache.clear()
    gh.clear_cache()
    return {"home": home, "repo": str(repo.resolve()), "other": str(other.resolve()), "origin": origin,
            "log": log, "tmp": tmp_path}


@pytest.fixture
def client(env):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    import importlib.util
    for key in [k for k in sys.modules if k.startswith("_workbench_http")]:
        del sys.modules[key]  # fresh caches per test, exactly as a gateway boot loads it
    spec = importlib.util.spec_from_file_location("wb_plugin_api", ROOT / "dashboard" / "plugin_api.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    app = FastAPI()
    app.include_router(mod.router, prefix="/api/plugins/workbench")
    return TestClient(app, base_url="http://test/api/plugins/workbench")

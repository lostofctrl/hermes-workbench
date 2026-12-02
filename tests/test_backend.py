"""Behaviour contracts for the workbench routes, against a real git repo and a fake `gh`."""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path


def _wait_done(client, run_id, timeout=15):
    deadline = time.time() + timeout
    text, since = "", 0
    while time.time() < deadline:
        r = client.get(f"/runs/{run_id}/log", params={"since": since}).json()
        text += r["text"]
        since = r["next"]
        if not r["running"]:
            return text, r
        time.sleep(0.1)
    raise AssertionError(f"run {run_id} did not finish: {text!r}")


# ── authorization ──

def test_repos_lists_configured_repo_and_resolves_current_from_subdir(client, env):
    sub = Path(env["repo"]) / ".hermes"
    r = client.get("/repos", params={"cwd": str(sub)}).json()
    assert r["current"] == env["repo"]
    assert env["repo"] in [x["path"] for x in r["repos"]]
    assert r["readOnly"] is False


def test_untrusted_repo_is_refused_and_cwd_cannot_grant_access(client, env):
    assert client.get("/repos", params={"cwd": env["other"]}).json()["current"] is None
    for path in ("/gh/prs", "/tasks", "/worktrees"):
        r = client.get(path, params={"repo": env["other"]})
        assert r.status_code == 403, path
    assert client.get("/gh/prs", params={"repo": "relative/path"}).status_code == 403


def test_session_cwd_from_state_db_is_trusted(client, env):
    import sqlite3
    db = sqlite3.connect(env["home"] / "state.db")
    db.execute("CREATE TABLE sessions (id TEXT, cwd TEXT)")
    db.execute("INSERT INTO sessions VALUES ('s1', ?)", (env["other"],))
    db.commit()
    db.close()
    assert client.get("/tasks", params={"repo": env["other"]}).status_code == 200


# ── GitHub reads ──

def test_pr_list_summarizes_checks_and_mine_filters(client, env):
    items = client.get("/gh/prs", params={"repo": env["repo"]}).json()["items"]
    by = {p["number"]: p for p in items}
    assert by[7]["checks"]["state"] == "fail" and by[7]["checks"]["counts"]["pass"] == 1
    assert by[8]["checks"]["state"] == "pending" and by[8]["draft"] is True
    assert by[7]["author"] == "ann" and by[7]["labels"] == ["feat"]
    mine = client.get("/gh/prs", params={"repo": env["repo"], "mine": True}).json()["items"]
    assert [p["number"] for p in mine] == [7]
    calls = [json.loads(l) for l in env["log"].read_text().splitlines()]
    assert calls[-1][calls[-1].index("--author") + 1] == "@me"


def test_pr_list_falls_back_without_checks_on_github_5xx(client, env, monkeypatch):
    monkeypatch.setenv("FAKE_GH_502", "1")
    r = client.get("/gh/prs", params={"repo": env["repo"]})
    assert r.status_code == 200, r.text
    assert {p["checks"]["state"] for p in r.json()["items"]} == {"unknown"}


def test_detached_head_reports_short_sha(client, env):
    import subprocess as sp
    sp.run(["git", "checkout", "-q", "--detach"], cwd=env["repo"], check=True)
    assert client.get("/gh/overview", params={"repo": env["repo"]}).json()["branch"].startswith("detached@")


def test_reads_are_cached_until_refresh(client, env):
    for _ in range(3):
        client.get("/gh/issues", params={"repo": env["repo"]})
    assert env["log"].read_text().count('"issue", "list"') == 1
    client.get("/gh/issues", params={"repo": env["repo"], "refresh": True})
    assert env["log"].read_text().count('"issue", "list"') == 2


def test_pr_and_issue_detail(client, env):
    pr = client.get("/gh/pr", params={"repo": env["repo"], "number": 7}).json()
    assert pr["body"] == "Body of Add login"
    assert {c["name"]: c["state"] for c in pr["checks"]["checks"]} == {"test": "pass", "lint": "fail"}
    issue = client.get("/gh/issue", params={"repo": env["repo"], "number": 12}).json()
    assert issue["body"] == "Steps to reproduce" and issue["labels"] == ["bug"]


def test_overview_has_branch_and_current_pr_or_none(client, env, monkeypatch):
    r = client.get("/gh/overview", params={"repo": env["repo"]}).json()
    assert r["slug"] == "acme/widget" and r["branch"] == "main" and r["pr"] is None
    monkeypatch.setenv("FAKE_GH_CURRENT", "1")
    r = client.get("/gh/overview", params={"repo": env["repo"], "refresh": True}).json()
    assert r["pr"]["number"] == 7 and r["pr"]["checks"]["state"] == "fail"


def test_gh_failure_is_a_400_with_the_message(client, env, monkeypatch):
    monkeypatch.setenv("FAKE_GH_FIXTURES", "/nonexistent.json")
    r = client.get("/gh/prs", params={"repo": env["repo"]})
    assert r.status_code == 400 and r.json()["detail"]


# ── worktrees (writes) ──

def test_worktree_write_needs_confirm(client, env):
    r = client.post("/worktrees/issue", json={"repo": env["repo"], "number": 12, "title": "x"})
    assert r.status_code == 400
    assert not (Path(env["repo"]).parent / "widget.worktrees").exists()


def test_issue_worktree_is_created_idempotent_and_becomes_addressable(client, env):
    body = {"repo": env["repo"], "number": 12, "title": "Crash on empty input!", "confirm": True}
    r = client.post("/worktrees/issue", json=body)
    assert r.status_code == 200, r.text
    wt = r.json()
    assert wt["created"] is True and wt["branch"] == "issue-12-crash-on-empty-input"
    assert Path(wt["path"]) == Path(env["repo"]).parent / "widget.worktrees" / "issue-12"
    again = client.post("/worktrees/issue", json=body).json()
    assert again["created"] is False and again["path"] == wt["path"]
    assert client.get("/tasks", params={"repo": wt["path"]}).status_code == 200
    listed = client.get("/worktrees", params={"repo": env["repo"]}).json()["items"]
    assert wt["path"] in [w["path"] for w in listed]


def test_pr_worktree_checks_out_the_pull_ref(client, env):
    r = client.post("/worktrees/pr", json={"repo": env["repo"], "number": 7, "confirm": True})
    assert r.status_code == 200, r.text
    wt = r.json()
    head = subprocess.run(["git", "log", "-1", "--format=%s"], cwd=wt["path"], capture_output=True, text=True).stdout
    assert wt["branch"] == "pr-7" and head.strip() == "pr work"


def test_read_only_refuses_writes(client, env):
    cfg = env["home"] / "config.yaml"
    cfg.write_text(cfg.read_text() + "        read_only: true\n")
    r = client.post("/worktrees/issue", json={"repo": env["repo"], "number": 12, "confirm": True})
    assert r.status_code == 403
    r = client.post("/runs", json={"repo": env["repo"], "task": "script:hello", "confirm": True})
    assert r.status_code == 403
    assert client.get("/repos").json()["readOnly"] is True


# ── tasks / runs ──

def test_task_discovery_covers_scripts_make_and_custom(client, env):
    ids = {t["id"]: t for t in client.get("/tasks", params={"repo": env["repo"]}).json()["items"]}
    assert {"script:hello", "script:sleepy", "make:build", "make:test", "custom:greet"} <= set(ids)
    assert not any(i.startswith("make:.") or "%" in i or i == "make:VAR" for i in ids)
    assert ids["script:hello"]["display"] == "npm run hello"
    assert "argv" not in ids["script:hello"]


def test_run_streams_output_and_exit_code(client, env):
    r = client.post("/runs", json={"repo": env["repo"], "task": "custom:greet", "confirm": True})
    assert r.status_code == 200, r.text
    text, final = _wait_done(client, r.json()["id"])
    assert "custom 2" in text and final["exit_code"] == 0
    assert any(x["id"] == final["id"] for x in client.get("/runs", params={"repo": env["repo"]}).json()["items"])


def test_child_env_drops_node_channel_fd(client, env):
    (Path(env["repo"]) / ".hermes" / "commands.json").write_text(json.dumps({"envcheck": "echo fd=${NODE_CHANNEL_FD:-unset}"}))
    rid = client.post("/runs", json={"repo": env["repo"], "task": "custom:envcheck", "confirm": True}).json()["id"]
    text, _ = _wait_done(client, rid)
    assert "fd=unset" in text


def test_unknown_task_and_arbitrary_command_are_refused(client, env):
    r = client.post("/runs", json={"repo": env["repo"], "task": "rm -rf /", "confirm": True})
    assert r.status_code == 400
    r = client.post("/runs", json={"repo": env["repo"], "task": "custom:greet"})
    assert r.status_code == 400  # no confirm


def test_stop_kills_the_process_group(client, env):
    (Path(env["repo"]) / ".hermes" / "commands.json").write_text(json.dumps({"long": "sleep 30; echo never"}))
    rid = client.post("/runs", json={"repo": env["repo"], "task": "custom:long", "confirm": True}).json()["id"]
    time.sleep(0.3)
    assert client.post(f"/runs/{rid}/stop", json={}).json()["stopped"] is True
    text, final = _wait_done(client, rid, timeout=10)
    assert "never" not in text.splitlines() and final["exit_code"] != 0


def test_log_offsets_resume_without_repeats(client, env):
    (Path(env["repo"]) / ".hermes" / "commands.json").write_text(json.dumps({"lines": "for i in 1 2 3; do echo L$i; sleep 0.2; done"}))
    rid = client.post("/runs", json={"repo": env["repo"], "task": "custom:lines", "confirm": True}).json()["id"]
    text, _ = _wait_done(client, rid)
    assert [l for l in text.splitlines() if l.startswith("L")] == ["L1", "L2", "L3"]
    assert client.get("/runs/nope/log").status_code == 404


# ── worktree status / remove ──

def _make_issue_wt(client, env, n=12):
    r = client.post("/worktrees/issue", json={"repo": env["repo"], "number": n, "title": "t", "confirm": True})
    assert r.status_code == 200, r.text
    return r.json()


def test_worktree_status_reports_dirty_ahead_and_pr(client, env):
    wt = _make_issue_wt(client, env)
    Path(wt["path"], "new.txt").write_text("x")
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "ahead one"],
                   cwd=wt["path"], check=True)
    pr_wt = client.post("/worktrees/pr", json={"repo": env["repo"], "number": 7, "confirm": True}).json()
    items = {Path(i["path"]): i for i in client.get("/worktrees/status", params={"repo": env["repo"]}).json()["items"]}
    main, issue = items[Path(env["repo"])], items[Path(wt["path"])]
    assert main["main"] is True and issue["main"] is False
    assert issue["dirty"] == 1 and issue["ahead"] == 1 and issue["subject"] == "ahead one"
    assert issue["against"] == "origin/main"
    assert items[Path(pr_wt["path"])]["branch"] == "pr-7"
    assert env["log"].read_text() == ""  # status never calls gh


def test_remove_refuses_main_dirty_and_unknown_then_removes_clean(client, env):
    wt = _make_issue_wt(client, env)
    body = {"repo": env["repo"], "confirm": True}
    assert client.post("/worktrees/remove", json={**body, "path": env["repo"]}).status_code == 400
    assert client.post("/worktrees/remove", json={**body, "path": "/tmp/nope"}).status_code == 400
    assert client.post("/worktrees/remove", json={"repo": env["repo"], "path": wt["path"]}).status_code == 400  # no confirm
    Path(wt["path"], "dirty.txt").write_text("x")
    r = client.post("/worktrees/remove", json={**body, "path": wt["path"]})
    assert r.status_code == 400 and Path(wt["path"]).exists()
    Path(wt["path"], "dirty.txt").unlink()
    r = client.post("/worktrees/remove", json={**body, "path": wt["path"], "delete_branch": True})
    assert r.status_code == 200, r.text
    assert not Path(wt["path"]).exists()
    assert r.json()["note"] == f"deleted branch {wt['branch']}"


def test_remove_keeps_unmerged_branch(client, env):
    wt = _make_issue_wt(client, env, 13)
    subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "unmerged"],
                   cwd=wt["path"], check=True)
    r = client.post("/worktrees/remove", json={"repo": env["repo"], "path": wt["path"], "delete_branch": True, "confirm": True})
    assert r.status_code == 200 and r.json()["note"].startswith(f"kept branch {wt['branch']}")
    branches = subprocess.run(["git", "branch", "--list", wt["branch"]], cwd=env["repo"], capture_output=True, text=True).stdout
    assert wt["branch"] in branches


# ── files ──

def test_file_search_ranks_basename_and_includes_untracked(client, env):
    Path(env["repo"], "src").mkdir()
    Path(env["repo"], "src", "task_runner.py").write_text("print(1)\n")
    Path(env["repo"], "ignored.log").write_text("x")
    Path(env["repo"], ".gitignore").write_text("*.log\n")
    items = client.get("/files/search", params={"repo": env["repo"], "q": "taskrun", "refresh": True}).json()["items"]
    assert items[0]["path"] == "src/task_runner.py" and items[0]["dir"] == "src"
    all_paths = [i["path"] for i in client.get("/files/search", params={"repo": env["repo"], "limit": 200}).json()["items"]]
    assert "ignored.log" not in all_paths and "package.json" in all_paths
    assert client.get("/files/search", params={"repo": env["repo"], "q": "zzzq"}).json()["items"] == []


def test_file_preview_reads_text_and_refuses_escape_ignored_and_binary(client, env):
    Path(env["repo"], "blob.bin").write_bytes(b"\x00\x01\x02")
    r = client.get("/files/preview", params={"repo": env["repo"], "path": "package.json"}).json()
    assert '"hello"' in r["text"] and r["binary"] is False and r["abs"] == str(Path(env["repo"], "package.json"))
    for bad in ("../origin.git/HEAD", "/etc/passwd", ".git/config"):
        assert client.get("/files/preview", params={"repo": env["repo"], "path": bad}).status_code == 400, bad
    r = client.get("/files/preview", params={"repo": env["repo"], "path": "blob.bin"}).json()
    assert r["binary"] is True and r["text"] == ""


def test_fuzzy_score_prefers_compact_basename_matches():
    from workbench.files import score
    cands = ["tests/hermes_cli/test_xai_oauth_refresh.py", "agent/context_references.py"]
    assert max(cands, key=lambda c: score("ctxref", c)) == "agent/context_references.py"
    assert score("taskrun", "src/task_runner.py") > score("taskrun", "tasks/run.py")
    assert score("zq", "src/a.py") is None and score("", "x") == 0


# ── project tree + pins ──

def test_project_tree_groups_worktrees_under_their_main(client, env):
    wt = _make_issue_wt(client, env)
    items = client.get("/projects", params={"refresh": True}).json()["items"]
    proj = next(p for p in items if p["path"] == env["repo"])
    assert [w["path"] for w in proj["worktrees"]] == [env["repo"], wt["path"]]
    assert proj["worktrees"][0]["main"] is True and proj["worktrees"][1]["branch"] == wt["branch"]
    assert proj["worktrees"][0]["updatedAt"] and proj["worktrees"][0]["subject"] == "files"
    assert proj["updatedAt"] == max(w["updatedAt"] for w in proj["worktrees"])
    # the worktree is not listed again as its own project
    assert wt["path"] not in [p["path"] for p in items]


def test_new_worktree_shows_in_tree_without_refresh(client, env):
    client.get("/projects")  # warm the cache
    wt = _make_issue_wt(client, env, 21)
    proj = next(p for p in client.get("/projects").json()["items"] if p["path"] == env["repo"])
    assert wt["path"] in [w["path"] for w in proj["worktrees"]]


def test_pins_persist_order_newest_first_and_refuse_unknown(client, env):
    wt = _make_issue_wt(client, env)
    assert client.post("/prefs/pin", json={"kind": "projects", "path": env["repo"], "pinned": True}).status_code == 200
    client.post("/prefs/pin", json={"kind": "worktrees", "path": env["repo"], "pinned": True})
    prefs = client.post("/prefs/pin", json={"kind": "worktrees", "path": wt["path"], "pinned": True}).json()
    assert prefs["pins"]["worktrees"] == [wt["path"], env["repo"]]
    assert client.get("/projects").json()["prefs"]["pins"]["projects"] == [env["repo"]]
    stored = json.loads((env["home"] / "workbench" / "prefs.json").read_text())
    assert stored["pins"]["projects"] == [env["repo"]]
    client.post("/prefs/pin", json={"kind": "projects", "path": env["repo"], "pinned": False})
    assert client.get("/projects").json()["prefs"]["pins"]["projects"] == []
    assert client.post("/prefs/pin", json={"kind": "projects", "path": env["other"], "pinned": True}).status_code == 403
    assert client.post("/prefs/pin", json={"kind": "bogus", "path": env["repo"], "pinned": True}).status_code == 422


def test_pins_work_in_read_only_mode(client, env):
    cfg = env["home"] / "config.yaml"
    cfg.write_text(cfg.read_text() + "        read_only: true\n")
    assert client.post("/prefs/pin", json={"kind": "projects", "path": env["repo"], "pinned": True}).status_code == 200


def test_tree_uses_full_shas_and_survives_ambiguous_short_prefixes(client, env, monkeypatch):
    from workbench import projects
    seen = []
    real = projects.run
    def spy(argv, cwd, timeout=30.0):
        if argv[:2] == ["git", "log"]:
            seen.extend(a for a in argv if len(a) == 40)
        return real(argv, cwd, timeout)
    monkeypatch.setattr(projects, "run", spy)
    projects.clear_cache()
    proj = next(p for p in projects.tree(refresh=True) if p["path"] == env["repo"])
    assert seen and proj["worktrees"][0]["updatedAt"]


def test_stale_pins_are_hidden_and_write_failure_is_clean(client, env, monkeypatch):
    wt = _make_issue_wt(client, env)
    client.post("/prefs/pin", json={"kind": "worktrees", "path": wt["path"], "pinned": True})
    client.post("/worktrees/remove", json={"repo": env["repo"], "path": wt["path"], "confirm": True})
    assert client.get("/projects").json()["prefs"]["pins"]["worktrees"] == []
    import sys
    def boom(*a, **k):
        raise PermissionError(13, "Permission denied")
    monkeypatch.setattr(sys.modules["_workbench_http.projects"].os, "replace", boom)
    r = client.post("/prefs/pin", json={"kind": "projects", "path": env["repo"], "pinned": True})
    assert r.status_code == 500 and "Permission denied" in r.json()["detail"]
    assert not list((env["home"] / "workbench").glob(".prefs-*"))


# ── sessions on the tree ──

def _sessions_db(env, rows):
    import sqlite3
    db = sqlite3.connect(env["home"] / "state.db")
    db.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT, title TEXT, cwd TEXT, source TEXT, started_at REAL, "
               "ended_at REAL, last_activity_at REAL, message_count INT, git_branch TEXT, archived INT, hidden INT)")
    db.executemany("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)", rows)
    db.commit()
    db.close()


def test_sessions_map_to_worktrees_and_counts_land_on_the_tree(client, env):
    wt = _make_issue_wt(client, env)
    repo = env["repo"]
    _sessions_db(env, [
        ("s1", "Main chat", repo, "desktop", 10, None, 50, 4, "main", 0, 0),
        ("s2", "Sub dir chat", repo + "/src", "tui", 20, None, None, 2, "main", 0, 0),
        ("s3", "Issue chat", wt["path"], "desktop", 30, None, 90, 8, "x", 0, 0),
        ("s4", "Elsewhere", "/tmp/somewhere", "telegram", 40, None, 60, 1, "", 0, 0),
        ("s5", "Subagent", repo, "subagent", 50, None, 99, 1, "", 0, 0),
        ("s6", "Archived", repo, "desktop", 60, None, 98, 1, "", 1, 0),
        ("s7", "Hidden", repo, "desktop", 70, None, 97, 1, "", 0, 1),
    ])
    items = client.get("/sessions").json()["items"]
    assert [s["id"] for s in items] == ["s3", "s4", "s1", "s2"]  # by last activity, machinery excluded
    by = {s["id"]: s for s in items}
    assert by["s3"]["worktree"] == wt["path"] and by["s3"]["project"] == repo and by["s3"]["projectName"] == "widget"
    assert by["s3"]["branch"] == wt["branch"]
    assert by["s2"]["worktree"] == repo  # a subfolder belongs to its checkout
    assert by["s4"]["project"] is None and by["s4"]["projectName"] == "somewhere"
    # the main checkout does NOT claim the nested worktree's sessions (worktree root here is beside the repo,
    # but the longest-prefix rule is what decides either way)
    assert [s["id"] for s in client.get("/sessions", params={"worktree": repo}).json()["items"]] == ["s1", "s2"]
    assert [s["id"] for s in client.get("/sessions", params={"worktree": wt["path"]}).json()["items"]] == ["s3"]
    assert client.get("/sessions", params={"worktree": "/tmp/somewhere"}).status_code == 403
    proj = next(p for p in client.get("/projects").json()["items"] if p["path"] == repo)
    assert {w["path"]: w["sessions"] for w in proj["worktrees"]} == {repo: 2, wt["path"]: 1}


def test_nested_worktree_sessions_belong_to_the_nested_worktree(client, env):
    import subprocess as sp
    nested = Path(env["repo"]) / ".worktrees" / "feat"
    sp.run(["git", "worktree", "add", "-q", "-b", "feat", str(nested)], cwd=env["repo"], check=True)
    from workbench import core, projects
    core._allowed_cache.clear()
    projects.clear_cache()
    _sessions_db(env, [("n1", "Nested", str(nested), "desktop", 1, None, 5, 1, "feat", 0, 0),
                       ("m1", "Main", env["repo"], "desktop", 2, None, 6, 1, "main", 0, 0)])
    client.get("/projects", params={"refresh": True})
    assert [s["id"] for s in client.get("/sessions", params={"worktree": env["repo"]}).json()["items"]] == ["m1"]
    assert [s["id"] for s in client.get("/sessions", params={"worktree": str(nested)}).json()["items"]] == ["n1"]


def test_sessions_without_state_db_is_empty(client, env):
    assert client.get("/sessions").json()["items"] == []


def test_session_pins_list_first_and_refuse_unknown(client, env):
    wt = _make_issue_wt(client, env)
    repo = env["repo"]
    _sessions_db(env, [
        ("p1", "Old pinned", repo, "desktop", 1, None, 1, 1, "main", 0, 0),
        ("p2", "New", repo, "desktop", 2, None, 50, 1, "main", 0, 0),
        ("p3", "Issue", wt["path"], "desktop", 3, None, 40, 1, "x", 0, 0),
        ("p4", "Sub", repo, "subagent", 4, None, 60, 1, "", 0, 0),
    ])
    assert client.post("/prefs/pin", json={"kind": "sessions", "path": "p1", "pinned": True}).status_code == 200
    assert client.post("/prefs/pin", json={"kind": "sessions", "path": "p4", "pinned": True}).status_code == 403  # machinery
    assert client.post("/prefs/pin", json={"kind": "sessions", "path": "nope", "pinned": True}).status_code == 403
    pinned = client.get("/sessions", params={"pinned": True}).json()["items"]
    assert [s["id"] for s in pinned] == ["p1"] and pinned[0]["project"] == repo and pinned[0]["pinned"]
    in_main = client.get("/sessions", params={"worktree": repo, "limit": 1}).json()["items"]
    assert [s["id"] for s in in_main] == ["p1"]  # pinned first, even past the limit window
    assert [s["id"] for s in client.get("/sessions", params={"worktree": repo, "limit": 5}).json()["items"]] == ["p1", "p2"]
    recent = {s["id"]: s["pinned"] for s in client.get("/sessions").json()["items"]}
    assert recent == {"p2": False, "p3": False, "p1": True}
    assert client.get("/projects").json()["prefs"]["pins"]["sessions"] == ["p1"]


# ── explorer ──

def test_fs_list_dirs_first_natural_sort_marks_ignored_and_hides_git(client, env):
    repo = Path(env["repo"])
    (repo / "src").mkdir()
    for n in ("f10.txt", "f9.txt", "B.md"):
        (repo / "src" / n).write_text("x")
    (repo / ".gitignore").write_text("*.log\nbuild/\n")
    (repo / "build").mkdir()
    (repo / "debug.log").write_text("x")
    root = client.get("/fs/list", params={"repo": env["repo"]}).json()
    names = [e["name"] for e in root["entries"]]
    assert ".git" not in names
    dirs = [e["name"] for e in root["entries"] if e["dir"]]
    assert names[:len(dirs)] == dirs  # folders first
    ign = {e["name"]: e["ignored"] for e in root["entries"]}
    assert ign["debug.log"] and ign["build"] and not ign["package.json"]
    sub = client.get("/fs/list", params={"repo": env["repo"], "path": "src"}).json()
    assert [e["name"] for e in sub["entries"]] == ["B.md", "f9.txt", "f10.txt"]
    assert sub["entries"][0]["path"] == "src/B.md"


def test_fs_paths_cannot_escape_or_touch_git(client, env):
    for bad in ("..", "../origin.git", "/etc", ".git", ".git/hooks", "src/../../x"):
        assert client.get("/fs/list", params={"repo": env["repo"], "path": bad}).status_code == 400, bad
    outside = env["tmp"] / "outside"
    outside.mkdir()
    os_link = Path(env["repo"]) / "escape"
    os_link.symlink_to(outside)
    assert client.get("/fs/list", params={"repo": env["repo"], "path": "escape"}).status_code == 400
    r = client.post("/fs/create", json={"repo": env["repo"], "parent": "escape", "name": "x", "confirm": True})
    assert r.status_code == 400 and not (outside / "x").exists()
    assert client.post("/fs/create", json={"repo": env["repo"], "parent": "", "name": "../x", "confirm": True}).status_code == 400
    assert client.post("/fs/create", json={"repo": env["repo"], "parent": "", "name": ".git", "folder": True, "confirm": True}).status_code == 400


def test_fs_create_rename_trash_roundtrip(client, env, monkeypatch):
    monkeypatch.setenv("XDG_DATA_HOME", str(env["tmp"] / "xdg"))
    repo = Path(env["repo"])
    body = {"repo": env["repo"], "confirm": True}
    assert client.post("/fs/create", json={**body, "parent": "", "name": "docs", "folder": True}).json() == {"path": "docs", "dir": True}
    assert client.post("/fs/create", json={**body, "parent": "docs", "name": "a.md"}).json()["path"] == "docs/a.md"
    assert client.post("/fs/create", json={**body, "parent": "docs", "name": "a.md"}).status_code == 400  # exists
    assert client.post("/fs/create", json={"repo": env["repo"], "parent": "docs", "name": "b.md"}).status_code == 400  # no confirm
    assert client.post("/fs/rename", json={**body, "path": "docs/a.md", "name": "guide.md"}).json()["path"] == "docs/guide.md"
    assert (repo / "docs" / "guide.md").exists() and not (repo / "docs" / "a.md").exists()
    assert client.post("/fs/rename", json={**body, "path": "docs/guide.md", "name": "x/y.md"}).status_code == 400
    r = client.post("/fs/trash", json={**body, "path": "docs"})
    assert r.status_code == 200, r.text
    trashed = Path(r.json()["trashed"])
    assert not (repo / "docs").exists() and (trashed / "guide.md").exists()
    info = (env["tmp"] / "xdg" / "Trash" / "info" / f"{trashed.name}.trashinfo").read_text()
    assert "Path=" in info and "docs" in info and "DeletionDate=" in info
    (repo / "docs").mkdir()  # same name again → trash gets a unique name
    r2 = client.post("/fs/trash", json={**body, "path": "docs"}).json()
    assert r2["trashed"] != r.json()["trashed"]
    assert client.post("/fs/trash", json={**body, "path": ""}).status_code == 422  # the root is never a target


def test_fs_writes_refused_in_read_only(client, env):
    cfg = env["home"] / "config.yaml"
    cfg.write_text(cfg.read_text() + "        read_only: true\n")
    assert client.post("/fs/create", json={"repo": env["repo"], "parent": "", "name": "z", "confirm": True}).status_code == 403
    assert client.post("/fs/trash", json={"repo": env["repo"], "path": "package.json", "confirm": True}).status_code == 403


def test_fs_vscode_link_uses_setting_and_https_redirect(client, env):
    cfg = env["home"] / "config.yaml"
    cfg.write_text(cfg.read_text() + "        vscode_remote: ssh-remote+devbox\n")
    r = client.get("/fs/vscode", params={"repo": env["repo"], "path": "package.json"}).json()
    assert r["link"] == f"vscode://vscode-remote/ssh-remote+devbox{env['repo']}/package.json"
    assert r["url"].startswith("https://vscode.dev/redirect?url=vscode%3A%2F%2Fvscode-remote%2Fssh-remote%2Bdevbox")


# ── about ──

def test_about_reports_running_installed_and_latest(client, env, monkeypatch, tmp_path):
    import subprocess as sp
    import sys
    mod = sys.modules["_workbench_http.about"]
    r = client.get("/about").json()
    from workbench.api import VERSION
    assert r["running"] == VERSION and r["installed"] == VERSION and r["checked"] is False
    # a git install with an origin one version ahead
    plug = tmp_path / "plug"
    origin = tmp_path / "plug-origin.git"
    sp.run(["git", "init", "-q", "-b", "main", str(plug)], check=True)
    (plug / "plugin.yaml").write_text("name: workbench\nversion: 1.0.0\n")
    sp.run(["git", "-C", str(plug), "add", "-A"], check=True)
    sp.run(["git", "-C", str(plug), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "a"], check=True)
    sp.run(["git", "clone", "-q", "--bare", str(plug), str(origin)], check=True)
    sp.run(["git", "-C", str(plug), "remote", "add", "origin", str(origin)], check=True)
    work = tmp_path / "upstream"
    sp.run(["git", "clone", "-q", str(origin), str(work)], check=True)
    (work / "plugin.yaml").write_text("name: workbench\nversion: 1.1.0\n")
    sp.run(["git", "-C", str(work), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "b"], check=True)
    sp.run(["git", "-C", str(work), "push", "-q", "origin", "main"], check=True)
    monkeypatch.setattr(mod, "PLUGIN_DIR", plug)
    r = client.get("/about", params={"check": True}).json()
    assert r["installed"] == "1.0.0" and r["latest"] == "1.1.0" and r["checked"] is True and r["latestSha"]
    assert (plug / "plugin.yaml").read_text().endswith("1.0.0\n")  # a check never changes the install

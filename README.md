# Workbench for Hermes Desktop

[![CI](https://github.com/lostofctrl/hermes-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/lostofctrl/hermes-workbench/actions/workflows/ci.yml)

Orca-style panes for the Hermes desktop app, without touching Hermes core:

| Surface | What it does |
|---|---|
| **Projects tree** (left, tab beside Sessions, ⌘⌥O / Ctrl+Alt+O) | Orca-style sidebar: every project with its worktrees nested under it. Click a worktree to make it the repo every Workbench pane works on. **Pin** projects and worktrees (pinned projects float to the top, pinned worktrees also get a "Pinned" section); pins are stored on the backend (`$HERMES_HOME/workbench/prefs.json`), so every desktop on the same server shares them. **Sort**: Recent (last commit), Name, Most worktrees. Filter by project, branch or folder. A project lists 10 worktrees at a time (**Show more**; the current one always shows). Worktrees with chats show a 💬 count; clicking a worktree selects it and unfolds its sessions (pinned first, then the 5 newest, **Show more**; click one to open it as a tab). The bottom **Recent sessions** list shows your latest chats across everything, each tagged with its project · branch (or "no project"); it collapses. **Pin sessions** from any session row: pins sit in a Pinned group at the top of Recent sessions and first in their worktree, are stored on the backend with the project/worktree pins, and are also pinned in the app's own sidebar (one-way: the SDK cannot read sidebar pins back). Sessions come read-only from the profile's `state.db` (the gateway's `session.list` has no cwd); a chat belongs to the worktree whose path is the longest prefix of its folder, and subagent/cron/tool/kanban/one-shot sessions are left out. Hover a worktree for **New session here** / Move this chat here / Copy path, or a project for New session in project; open projects show changed-file counts. |
| **GitHub pane** (tab beside Files, ⌘⌥H / Ctrl+Alt+H) | Open PRs with check status, open issues, "Mine"/"Assigned to me" filter, detail with body + per-check list. Actions: **Ask agent** (drafts a prompt into the composer; never sends), **Start/Check out in worktree** (confirm dialog), **Open on GitHub**. After a worktree exists: **New session here** opens a new chat tab whose working folder is that worktree, with the issue/PR prompt drafted in it (not sent); **Move this chat here** re-homes the open chat into it (`session.workspace.move`). |
| **Worktrees page** (sidebar row "Worktrees", ⌘K "Open Worktrees") | Every worktree of the repo: branch, changed-file count, ↑ahead ↓behind (vs upstream, else `origin/<default>`), last commit, linked open PR with checks. Actions: New session here, Move this chat here, Copy path, Open PR, **Remove…** (confirm; never forced, refused when dirty; optional "also delete branch" uses `git branch -d`, so unmerged branches are kept). |
| **Explorer pane** (tab beside Files, ⌘⌥P / Ctrl+Alt+P) | Orca-style file tree of the current repo: folders first, natural sort, gitignored entries dimmed, folders load on expand and stay open per repo. Right-click a file/folder (or empty space): **New file… / New folder…** (inline name, Enter/Esc), **Rename…** (F2), **Move to trash** (Del; freedesktop trash on the server, restorable), Preview, Cite in chat (`@file:` / `@folder:`), **New session here**, **Open in VS Code** (via `https://vscode.dev/redirect` → `vscode://vscode-remote/<vscode_remote>`), **Open in terminal**, Copy path / relative path. Typing in the search box switches to the fuzzy finder. Paths are resolved server-side and may not leave the repo (symlinks included) or touch `.git`. |
| **Status bar "+ New session"** (left cluster, ⌘⌥N / Ctrl+Alt+N) | Click: a new session in the current worktree. Right-click: pick any project → worktree (projects with one checkout are direct items). |
| **Commands pane** (bottom dock, ⌘⌥J / Ctrl+Alt+J) | Tasks from `package.json` scripts, `Makefile` targets and `.hermes/commands.yaml`. ▶ runs one after a confirm dialog; output streams into a log; **Stop**, **Run again**, **Send to chat** (last 4 000 chars, fenced). |
| **Status chip** | `branch · ● #PR` for the current repo; tooltip says the check counts; click opens the GitHub pane. |
| **Settings → Plugins → Workbench** | Versions of this desktop's panes, the running server backend, what is installed on the server and (on **Check for updates**) the latest on GitHub. **Update server** runs the same `plugins.manage update` as the app's own Update button (asks before a re-pin that widens the plugin; shows the security-scan findings and offers *Update anyway* when the scan blocks). Then it shows the restart command for the server, and how to refresh this desktop's copy (Install → URL → Force reinstall), which a plugin cannot do to itself. |
| **⌘K** | "Open Projects tree", "Open GitHub pane", "Open Commands pane", "Open Worktrees", "Find file in repo". |

Diffs, staging, commit, push and PR creation are left to the built-in Review pane / the `git-review` plugin.

## How it works

`desktop/plugin.js` (UI, plain ESM) → `ctx.rest` → `dashboard/plugin_api.py` → `workbench/` on the **gateway host**, so `git`, `gh` and tasks run where the repos are, even when the app is on another machine.

- **Repo trust**: a request names a repo by path, but only paths derived from trusted state are served: `terminal.cwd`, the 30 most recent session folders in `state.db`, the `repos` setting, and the worktrees of those. `cwd` from the client only *selects* among them.
- **GitHub** is read-only, via `gh … --json` with fixed argv, cached 20 s (Refresh bypasses). On GitHub 5xx (big repos) the PR list retries without check rollups.
- **Writes** (worktree create/remove, task run/stop) are POST, require `confirm: true` from the dialog, and are refused when `read_only` is on. Worktree git calls run with `core.hooksPath=/dev/null`.
- **Tasks**: the request names a task id; the command is re-derived server-side from the repo's files, so no request field becomes argv. Children get a cleaned env (no `NODE_CHANNEL_FD`, Orca pairing vars). Max 8 running; last 20 finished kept, per profile.
- Worktrees land in `<repo>.worktrees/issue-<n>` (branch `issue-<n>-<slug>` from `origin/<default>`) or `…/pr-<n>` (branch `pr-<n>` from `refs/pull/<n>/head`); re-running reuses an existing one.

### `.hermes/commands.yaml`

```yaml
commands:
  dev: npm run dev -- --port 5173
  test-fast: pytest -x -q tests/unit
```
(`.hermes/commands.json` with the same shape also works.) Custom commands run through `bash -lc`.

## Settings

`plugins.entries.workbench.settings` in `config.yaml` (set with `hermes config set`):

| Key | Default | Meaning |
|---|---|---|
| `repos` | `""` | Extra repo paths, one per line |
| `worktree_root` | `""` | Put worktrees under `<root>/<repo>/` instead of beside the repo |
| `vscode_remote` | `""` | VS Code remote for "Open in VS Code", e.g. `ssh-remote+asustuf` (an ssh alias on the desktop machine) |
| `read_only` | `false` | Refuse all writes |

## Install

```sh
ln -s ~/projects/hermes-workbench ~/.hermes/plugins/workbench   # backend host
hermes plugins enable workbench
```
The first request hot-mounts `/api/plugins/workbench/`; if the panes answer 404, send `/restart` in chat.

**Desktop UI half** (each machine running the app, e.g. when it connects to this server over Tailscale):
`python3 scripts/build_desktop_zip.py` → `dist/workbench-desktop-<version>.zip`. Unzip it into the app's
desktop-plugins folder (Settings → Plugins → "Open Desktop plugins folder") so you get
`desktop-plugins/workbench/plugin.js`; it hot-loads. `INSTALL.txt` inside repeats the steps.

## Develop

```sh
npm install          # react + test stub for @hermes/plugin-sdk
npm test             # render tests of the real plugin.js + import allowlist
npm run test:py      # backend contracts against a real git repo + fake gh
```

## Known limits

- **Open in terminal**: plugins cannot start a terminal at a folder, so it opens the Terminal pane and copies `cd '<path>'` for you to paste (and on a URL/token connection that terminal runs on the desktop machine, not the server). A real "terminal here" needs the desktop to expose `createTerminal(cwd)` to plugins.
- The status-bar button lands after the core left items: plugins cannot slot an item directly beside the project-folder item.

- The SDK has no terminal API, so commands run as backend subprocesses with a log view, not in the Terminal pane.
- `host.newChat()` takes no cwd, so **New session here** creates the session itself: `session.create` with `cwd` plus one hidden user/assistant pair (a seeded session is stored immediately, so `host.openSession` can open it; the pair keeps role alternation and tells the model its folder). If the gateway refuses, it falls back to a new chat with the prompt drafted. **Move this chat here** re-homes an existing chat (it needs at least one message).
- After updating the backend code, the running gateway keeps the old routes until `/restart`.

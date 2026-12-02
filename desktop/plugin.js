// Workbench — Orca-style GitHub and Commands panes for Hermes Desktop.
// Plain ESM loaded uncompiled: jsx() calls, not JSX syntax. Imports restricted to
// the loader allowlist: @hermes/plugin-sdk, react, react/jsx-runtime.
// Every machine action goes through this plugin's own backend (ctx.rest →
// /api/plugins/workbench), which runs on the gateway host next to the repos.
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Button, Codicon, ConfirmDialog, EmptyState, LogView, SegmentedControl, StatusDot, Tip, atom, host, useValue,
} from "@hermes/plugin-sdk";
import * as sdk from "@hermes/plugin-sdk";

const ID = "workbench";
const GITHUB_PANE = `${ID}:github`;
const COMMANDS_PANE = `${ID}:commands`;
const STATUSBAR_RIGHT = (sdk.STATUSBAR_AREAS && sdk.STATUSBAR_AREAS.right) || "statusBar.right";
const PALETTE = sdk.PALETTE_AREA || "palette";
const KEYBINDS = sdk.KEYBINDS_AREA || "keybinds";

// A repo the user picked explicitly ("" = follow the focused chat's folder).
// Shared by both panes and the chip so they always talk about the same repo.
const $pick = atom("");

const CSS = `
.wb{display:flex;flex-direction:column;height:100%;min-height:0;font-size:12px;color:var(--ui-text-secondary)}
.wb-bar{display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--ui-stroke-tertiary);min-height:34px}
.wb-title{font-weight:600;color:var(--foreground);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-muted{color:var(--ui-text-tertiary)}
.wb-grow{flex:1;min-width:0}
.wb-scroll{flex:1;min-height:0;overflow:auto}
.wb-row{display:flex;align-items:flex-start;gap:8px;width:100%;text-align:left;padding:6px 8px;border:0;border-bottom:1px solid var(--ui-stroke-tertiary);background:transparent;color:inherit;cursor:pointer;font:inherit}
.wb-row:hover,.wb-row[data-active="true"]{background:var(--chrome-action-hover)}
.wb-row>.wb-dot{margin-top:5px;flex:none}
.wb-l1{color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-l2{font-size:11px;color:var(--ui-text-tertiary);display:flex;gap:6px;flex-wrap:wrap;margin-top:1px}
.wb-tag{font-size:10px;padding:0 5px;border:1px solid var(--ui-stroke-tertiary);border-radius:8px;color:var(--ui-text-tertiary)}
.wb-detail{border-top:1px solid var(--ui-stroke-secondary);padding:8px;display:flex;flex-direction:column;gap:8px;max-height:60%;overflow:auto}
.wb-body{white-space:pre-wrap;word-break:break-word;font-size:11.5px;max-height:180px;overflow:auto;color:var(--ui-text-secondary)}
.wb-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.wb-select{background:transparent;color:inherit;border:1px solid var(--ui-stroke-tertiary);border-radius:4px;font:inherit;font-size:11px;padding:1px 4px;max-width:170px}
.wb-err{padding:8px;color:var(--ui-text-secondary);border-left:2px solid var(--destructive);margin:8px;font-size:11.5px;white-space:pre-wrap}
.wb-checks{display:flex;flex-direction:column;gap:2px}
.wb-check{display:flex;gap:6px;align-items:center;font-size:11px}
.wb-split{display:flex;flex:1;min-height:0}
.wb-tasks{width:42%;min-width:180px;max-width:340px;border-right:1px solid var(--ui-stroke-tertiary);overflow:auto}
.wb-group{font-size:10px;text-transform:uppercase;letter-spacing:.04em;padding:6px 8px 2px;color:var(--ui-text-quaternary)}
.wb-task{display:flex;align-items:center;gap:6px;padding:3px 8px}
.wb-task:hover{background:var(--chrome-action-hover)}
.wb-task code{font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-runs{display:flex;gap:4px;padding:4px 8px;border-bottom:1px solid var(--ui-stroke-tertiary);overflow-x:auto}
.wb-runtab{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--ui-stroke-tertiary);border-radius:4px;padding:1px 6px;background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.wb-runtab[data-active="true"]{border-color:var(--ui-accent);color:var(--foreground)}
.wb-log{flex:1;min-height:0;margin:6px 8px 8px}
.wb-chip{display:inline-flex;height:100%;align-items:center;gap:5px;padding:0 6px;font-size:.6875rem;color:var(--ui-text-tertiary);background:transparent;border:0;cursor:pointer}
.wb-chip:hover{background:var(--chrome-action-hover);color:var(--foreground)}
`;

const enc = encodeURIComponent;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function errMsg(e) {
  if (!e) return "Unknown error";
  const m = e.message || String(e);
  try { const j = JSON.parse(m); return j.detail || m; } catch { return m; }
}

export function checksTone(state) {
  return { pass: "good", fail: "bad", pending: "warn" }[state] || "muted";
}

export function checksLabel(checks) {
  if (!checks || checks.state === "none") return "no checks";
  if (checks.state === "unknown") return "checks unavailable";
  const c = checks.counts || {};
  const parts = [];
  if (c.fail) parts.push(`${c.fail} failing`);
  if (c.pending) parts.push(`${c.pending} pending`);
  if (c.pass) parts.push(`${c.pass} passing`);
  return parts.join(", ") || checks.state;
}

export function relTime(iso, now = Date.now()) {
  const t = Date.parse(iso || "");
  if (!t) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function issuePrompt(slug, issue, worktree) {
  const lines = [
    `Work on GitHub issue #${issue.number} "${issue.title}" in ${slug || "this repo"}: ${issue.url}`,
    `Read it with \`gh issue view ${issue.number}\`, then propose a plan before editing.`,
  ];
  if (worktree) lines.push(`Work only in the worktree ${worktree.path} (branch ${worktree.branch}) — cd there first and do not edit the main checkout.`);
  return lines.join("\n");
}

export function prPrompt(slug, pr, worktree) {
  const lines = [
    `Review GitHub PR #${pr.number} "${pr.title}" in ${slug || "this repo"} (${pr.head} → ${pr.base}): ${pr.url}`,
    `Read it with \`gh pr view ${pr.number}\` and \`gh pr diff ${pr.number}\`. Checks: ${checksLabel(pr.checks)}.`,
    "Report blocking issues first, then smaller ones. Do not push, comment or approve on GitHub unless I ask.",
  ];
  if (worktree) lines.push(`The PR is checked out in ${worktree.path} (branch ${worktree.branch}) — run its tests there.`);
  return lines.join("\n");
}

export function outputPrompt(run, text, limit = 4000) {
  const body = text.length > limit ? "…" + text.slice(-limit) : text;
  const status = run.running ? "still running" : `exit ${run.exit_code}`;
  return `Output of \`${run.task.display}\` in ${run.repo} (${status}):\n\`\`\`\n${body.trimEnd()}\n\`\`\``;
}

// Put a prompt in a composer (never sends it). Falls back to the clipboard.
export async function draftToChat(ctx, text, fresh = false) {
  const composer = host.composer;
  if (composer && typeof composer.insertText === "function") {
    if (fresh && typeof host.newChat === "function") {
      host.newChat();
      for (let i = 0; i < 12; i++) {
        await sleep(150);
        if (await composer.insertText("new", text, { mode: "block" })) return "new";
      }
    } else if (await composer.insertText(null, text, { mode: "block" })) {
      return "active";
    }
  }
  if (ctx.os && typeof ctx.os.writeClipboard === "function" && (await ctx.os.writeClipboard(text))) {
    host.notify({ kind: "info", message: "No open composer — the prompt is on your clipboard." });
    return "clipboard";
  }
  host.notify({ kind: "error", message: "No composer to put the prompt in." });
  return null;
}

// ───────────────────────── data hooks ─────────────────────────

function useRest(ctx, path, interval = 0) {
  const [state, setState] = useState({ data: null, error: "", loading: false, path: "" });
  const [nonce, setNonce] = useState(0);
  const force = useRef(false);
  useEffect(() => {
    if (!path) { setState({ data: null, error: "", loading: false, path: "" }); return undefined; }
    let gone = false;
    const load = () => {
      const refresh = force.current;
      force.current = false;
      setState((s) => ({ ...(s.path === path ? s : { data: null, error: "" }), loading: true, path }));
      const url = refresh ? `${path}${path.includes("?") ? "&" : "?"}refresh=true` : path;
      ctx.rest(url, { timeoutMs: 45000 })
        .then((data) => { if (!gone) setState({ data, error: "", loading: false, path }); })
        .catch((e) => { if (!gone) setState((s) => ({ data: s.path === path ? s.data : null, error: errMsg(e), loading: false, path })); });
    };
    load();
    const timer = interval ? setInterval(load, interval) : null;
    return () => { gone = true; if (timer) clearInterval(timer); };
  }, [path, nonce, interval]);
  const reload = useCallback((refresh = true) => { force.current = refresh; setNonce((n) => n + 1); }, []);
  return { ...state, reload };
}

function useRepo(ctx) {
  const cwd = useValue(host.state.cwd) || "";
  const pick = useValue($pick) || "";
  const repos = useRest(ctx, `/repos?cwd=${enc(cwd)}`);
  const list = (repos.data && repos.data.repos) || [];
  const repo = pick && list.some((r) => r.path === pick) ? pick : (repos.data && repos.data.current) || "";
  const setPick = (value) => { $pick.set(value); ctx.storage.set("repo", value); };
  return { repo, list, pick, setPick, readOnly: !!(repos.data && repos.data.readOnly), error: repos.error,
    loading: repos.loading && !repos.data, reloadRepos: repos.reload };
}

// ───────────────────────── shared pieces ─────────────────────────

function Style() { return jsx("style", { children: CSS }); }

function RepoSelect({ r }) {
  return jsxs("select", {
    className: "wb-select", value: r.pick, title: r.repo || "Choose a repository",
    onChange: (e) => r.setPick(e.target.value),
    children: [
      jsx("option", { value: "", children: "Follow chat folder" }),
      ...r.list.map((x) => jsx("option", { value: x.path, children: x.name }, x.path)),
    ],
  });
}

function IconButton({ icon, label, onClick, disabled, spinning }) {
  return jsx(Button, {
    variant: "ghost", size: "icon-xs", "aria-label": label, title: label, disabled, onClick,
    children: jsx(Codicon, { name: icon, spinning }),
  });
}

function ErrorBox({ text }) { return text ? jsx("div", { className: "wb-err", role: "alert", children: text }) : null; }

function NoRepo({ r }) {
  if (r.loading) return jsx("div", { className: "wb-err", children: "Loading repositories…" });
  return jsx(EmptyState, {
    title: "No repository",
    description: "Open a chat in a git folder, or pick a repo above. Repos come from your workspace, recent chat folders and the plugin's `repos` setting.",
  });
}

// ───────────────────────── GitHub pane ─────────────────────────

function PrRow({ item, active, onSelect }) {
  return jsxs("button", {
    type: "button", className: "wb-row", "data-active": String(active), onClick: onSelect,
    children: [
      jsx(StatusDot, { className: "wb-dot", tone: checksTone(item.checks && item.checks.state), title: checksLabel(item.checks) }),
      jsxs("div", { className: "wb-grow", children: [
        jsxs("div", { className: "wb-l1", children: [jsx("span", { className: "wb-muted", children: `#${item.number} ` }), item.title] }),
        jsxs("div", { className: "wb-l2", children: [
          jsx("span", { children: item.author }),
          jsx("span", { children: `${item.head} → ${item.base}` }),
          item.draft ? jsx("span", { className: "wb-tag", children: "draft" }) : null,
          item.review ? jsx("span", { className: "wb-tag", children: item.review.toLowerCase().replace(/_/g, " ") }) : null,
          jsx("span", { children: relTime(item.updatedAt) }),
        ] }),
      ] }),
    ],
  });
}

function IssueRow({ item, active, onSelect }) {
  return jsxs("button", {
    type: "button", className: "wb-row", "data-active": String(active), onClick: onSelect,
    children: [
      jsx(Codicon, { className: "wb-dot", name: "issues" }),
      jsxs("div", { className: "wb-grow", children: [
        jsxs("div", { className: "wb-l1", children: [jsx("span", { className: "wb-muted", children: `#${item.number} ` }), item.title] }),
        jsxs("div", { className: "wb-l2", children: [
          jsx("span", { children: item.author }),
          ...(item.labels || []).slice(0, 4).map((l) => jsx("span", { className: "wb-tag", children: l }, l)),
          jsx("span", { children: relTime(item.updatedAt) }),
        ] }),
      ] }),
    ],
  });
}

function WorktreeResult({ ctx, wt, prompt }) {
  return jsxs("div", { className: "wb-actions", children: [
    jsx(Codicon, { name: "git-branch" }),
    jsx("span", { className: "wb-grow wb-l1", title: wt.path, children: `${wt.created ? "Created" : "Exists"}: ${wt.path}` }),
    jsx(Button, { size: "xs", variant: "outline", onClick: () => draftToChat(ctx, prompt, true), children: "New chat here" }),
    jsx(IconButton, { icon: "copy", label: "Copy path", onClick: () => ctx.os && ctx.os.writeClipboard(wt.path) }),
  ] });
}

function Detail({ ctx, kind, number, repo, slug, readOnly, onWorktree, worktree }) {
  const d = useRest(ctx, `/gh/${kind === "prs" ? "pr" : "issue"}?repo=${enc(repo)}&number=${number}`);
  const item = d.data;
  if (d.error) return jsx("div", { className: "wb-detail", children: jsx(ErrorBox, { text: d.error }) });
  if (!item) return jsx("div", { className: "wb-detail wb-muted", children: "Loading…" });
  const isPr = kind === "prs";
  const prompt = isPr ? prPrompt(slug, item, worktree) : issuePrompt(slug, item, worktree);
  return jsxs("div", { className: "wb-detail", children: [
    jsxs("div", { className: "wb-l1", style: { whiteSpace: "normal" }, children: [jsx("span", { className: "wb-muted", children: `#${item.number} ` }), item.title] }),
    isPr ? jsx("div", { className: "wb-l2", children: [
      jsx("span", { children: `+${item.additions} −${item.deletions} · ${item.changedFiles} files` }, "s"),
      item.mergeable ? jsx("span", { className: "wb-tag", children: String(item.mergeable).toLowerCase() }, "m") : null,
      jsx("span", { children: checksLabel(item.checks) }, "c"),
    ] }) : null,
    isPr && item.checks && item.checks.checks.length ? jsx("div", { className: "wb-checks", children: item.checks.checks.map((c, i) =>
      jsxs("div", { className: "wb-check", children: [jsx(StatusDot, { tone: checksTone(c.state) }), jsx("span", { children: c.name })] }, `${c.name}-${i}`)) }) : null,
    jsx("div", { className: "wb-body", children: item.body || jsx("span", { className: "wb-muted", children: "No description." }) }),
    jsxs("div", { className: "wb-actions", children: [
      jsx(Button, { size: "xs", onClick: () => draftToChat(ctx, prompt), children: isPr ? "Ask agent to review" : "Ask agent" }),
      readOnly ? null : jsx(Button, { size: "xs", variant: "outline", onClick: () => onWorktree(item), children: isPr ? "Check out in worktree" : "Start in worktree" }),
      jsx(IconButton, { icon: "link-external", label: "Open on GitHub", onClick: () => ctx.os && ctx.os.openExternal(item.url) }),
    ] }),
    worktree ? jsx(WorktreeResult, { ctx, wt: worktree, prompt }) : null,
  ] });
}

export function GitHubPane({ ctx }) {
  const r = useRepo(ctx);
  const [tab, setTab] = useState(() => ctx.storage.get("tab", "prs"));
  const [mine, setMine] = useState(() => !!ctx.storage.get("mine", false));
  const [sel, setSel] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [worktrees, setWorktrees] = useState({});
  const overview = useRest(ctx, r.repo ? `/gh/overview?repo=${enc(r.repo)}` : "");
  const list = useRest(ctx, r.repo ? `/gh/${tab}?repo=${enc(r.repo)}&mine=${mine}` : "", 120000);
  useEffect(() => { setSel(null); }, [r.repo, tab]);
  const slug = overview.data && overview.data.slug;
  const items = (list.data && list.data.items) || [];
  const wtKey = (kind, n) => `${r.repo}|${kind}|${n}`;

  const createWorktree = async () => {
    const { kind, item } = confirm;
    const wt = await ctx.rest(`/worktrees/${kind === "prs" ? "pr" : "issue"}`, {
      method: "POST", timeoutMs: 180000, body: { repo: r.repo, number: item.number, title: item.title || "", confirm: true },
    }).catch((e) => { throw new Error(errMsg(e)); });
    setWorktrees((m) => ({ ...m, [wtKey(kind, item.number)]: wt }));
    host.notify({ kind: "info", message: `${wt.created ? "Created" : "Using"} worktree ${wt.path}` });
  };

  return jsxs("div", { className: "wb", "data-testid": "wb-github", children: [
    jsx(Style, {}),
    jsxs("div", { className: "wb-bar", children: [
      jsx(Codicon, { name: "github" }),
      jsx("span", { className: "wb-title wb-grow", title: r.repo, children: slug || (r.repo ? r.repo.split("/").pop() : "GitHub") }),
      overview.data && overview.data.branch ? jsx("span", { className: "wb-muted wb-l1", title: "Current branch", children: overview.data.branch }) : null,
      jsx(RepoSelect, { r }),
      jsx(IconButton, { icon: "refresh", label: "Refresh", spinning: list.loading, onClick: () => { r.reloadRepos(); overview.reload(); list.reload(); } }),
    ] }),
    r.repo ? jsxs(Fragment, { children: [
      jsxs("div", { className: "wb-bar", children: [
        jsx(SegmentedControl, { options: [{ id: "prs", label: "Pull requests" }, { id: "issues", label: "Issues" }], value: tab, sizing: "content",
          onChange: (v) => { setTab(v); ctx.storage.set("tab", v); } }),
        jsx("span", { className: "wb-grow" }),
        jsx(Button, { size: "xs", variant: mine ? "secondary" : "ghost", "aria-pressed": mine, onClick: () => { setMine(!mine); ctx.storage.set("mine", !mine); },
          children: tab === "prs" ? "Mine" : "Assigned to me" }),
      ] }),
      jsx(ErrorBox, { text: list.error || overview.error }),
      jsxs("div", { className: "wb-scroll", children: [
        !list.data && list.loading ? jsx("div", { className: "wb-err", children: "Loading…" }) : null,
        list.data && !items.length ? jsx(EmptyState, { title: tab === "prs" ? "No open pull requests" : "No open issues" }) : null,
        ...items.map((item) => jsx(tab === "prs" ? PrRow : IssueRow, {
          item, active: !!sel && sel.number === item.number, onSelect: () => setSel(sel && sel.number === item.number ? null : item),
        }, item.number)),
      ] }),
      sel ? jsx(Detail, { ctx, kind: tab, number: sel.number, repo: r.repo, slug, readOnly: r.readOnly,
        worktree: worktrees[wtKey(tab, sel.number)], onWorktree: (item) => setConfirm({ kind: tab, item }) }, `${tab}-${sel.number}`) : null,
    ] }) : jsx(NoRepo, { r }),
    jsx(ConfirmDialog, {
      open: !!confirm, onClose: () => setConfirm(null), onConfirm: createWorktree, dismissOnConfirm: true,
      title: confirm ? (confirm.kind === "prs" ? `Check out PR #${confirm.item.number} in a worktree?` : `Start issue #${confirm.item.number} in a worktree?`) : "",
      description: confirm ? (confirm.kind === "prs"
        ? `Fetches the PR into branch pr-${confirm.item.number} and adds a worktree beside ${r.repo}. Repo hooks are skipped.`
        : `Creates branch issue-${confirm.item.number}-… from the default branch and adds a worktree beside ${r.repo}. Repo hooks are skipped.`) : "",
      confirmLabel: "Create worktree", busyLabel: "Creating…",
    }),
  ] });
}

// ───────────────────────── Commands pane ─────────────────────────

const KIND_LABEL = { custom: ".hermes/commands", script: "package.json", make: "Makefile" };

function useRunLog(ctx, run) {
  const [log, setLog] = useState({ id: "", text: "", info: null });
  useEffect(() => {
    if (!run) { setLog({ id: "", text: "", info: null }); return undefined; }
    let gone = false, since = 0, text = "";
    setLog({ id: run.id, text: "", info: run });
    const tick = async () => {
      while (!gone) {
        try {
          const r = await ctx.rest(`/runs/${enc(run.id)}/log?since=${since}`, { timeoutMs: 15000 });
          if (gone) return;
          if (r.truncated) text = "…(earlier output dropped)\n";
          text = (text + r.text).slice(-400000);
          since = r.next;
          setLog({ id: run.id, text, info: r });
          if (!r.running) return;
        } catch (e) {
          if (!gone) setLog((l) => ({ ...l, text: `${l.text}\n[workbench: ${errMsg(e)}]` }));
          return;
        }
        await sleep(1000);
      }
    };
    tick();
    return () => { gone = true; };
  }, [run && run.id]);
  return log;
}

export function CommandsPane({ ctx }) {
  const r = useRepo(ctx);
  const tasks = useRest(ctx, r.repo ? `/tasks?repo=${enc(r.repo)}` : "");
  const runs = useRest(ctx, r.repo ? `/runs?repo=${enc(r.repo)}` : "", 4000);
  const [selId, setSelId] = useState("");
  const [confirm, setConfirm] = useState(null);
  const [filter, setFilter] = useState("");
  const runList = (runs.data && runs.data.items) || [];
  const selected = runList.find((x) => x.id === selId) || runList[0] || null;
  const log = useRunLog(ctx, selected);
  const info = log.info || selected;
  const logRef = useRef(null);
  useEffect(() => { const el = logRef.current; if (el) el.scrollTop = el.scrollHeight; }, [log.text]);

  const items = ((tasks.data && tasks.data.items) || []).filter((t) => !filter || t.name.toLowerCase().includes(filter.toLowerCase()));
  const groups = ["custom", "script", "make"].map((k) => [k, items.filter((t) => t.kind === k)]).filter(([, v]) => v.length);

  const start = async () => {
    const task = confirm;
    const run = await ctx.rest("/runs", { method: "POST", timeoutMs: 20000, body: { repo: r.repo, task: task.id, confirm: true } })
      .catch((e) => { throw new Error(errMsg(e)); });
    setSelId(run.id);
    runs.reload(false);
  };
  const stop = async (id) => {
    try { await ctx.rest(`/runs/${enc(id)}/stop`, { method: "POST", body: {}, timeoutMs: 10000 }); runs.reload(false); }
    catch (e) { host.notify({ kind: "error", message: errMsg(e) }); }
  };

  return jsxs("div", { className: "wb", "data-testid": "wb-commands", children: [
    jsx(Style, {}),
    jsxs("div", { className: "wb-bar", children: [
      jsx(Codicon, { name: "terminal" }),
      jsx("span", { className: "wb-title", title: r.repo, children: r.repo ? r.repo.split("/").pop() : "Commands" }),
      jsx("input", { className: "wb-select wb-grow", placeholder: "Filter tasks", value: filter, onChange: (e) => setFilter(e.target.value), "aria-label": "Filter tasks" }),
      jsx(RepoSelect, { r }),
      jsx(IconButton, { icon: "refresh", label: "Refresh tasks", spinning: tasks.loading, onClick: () => { tasks.reload(); runs.reload(false); } }),
    ] }),
    r.repo ? jsxs("div", { className: "wb-split", children: [
      jsxs("div", { className: "wb-tasks", children: [
        jsx(ErrorBox, { text: tasks.error }),
        tasks.data && !items.length ? jsx("div", { className: "wb-err", children: "No tasks found: add package.json scripts, Makefile targets or .hermes/commands.yaml." }) : null,
        ...groups.map(([kind, list]) => jsxs("div", { children: [
          jsx("div", { className: "wb-group", children: KIND_LABEL[kind] }),
          ...list.map((t) => jsxs("div", { className: "wb-task", title: t.detail || t.display, children: [
            jsx(IconButton, { icon: "play", label: `Run ${t.display}`, disabled: r.readOnly, onClick: () => setConfirm(t) }),
            jsx("code", { className: "wb-grow", children: t.name }),
          ] }, t.id)),
        ] }, kind)),
      ] }),
      jsxs("div", { className: "wb", style: { flex: 1, minWidth: 0 }, children: [
        runList.length ? jsx("div", { className: "wb-runs", children: runList.map((x) => jsxs("button", {
          type: "button", className: "wb-runtab", "data-active": String(selected && selected.id === x.id), onClick: () => setSelId(x.id),
          children: [jsx(StatusDot, { tone: x.running ? "warn" : x.exit_code === 0 ? "good" : "bad" }), x.task.name],
        }, x.id)) }) : null,
        info ? jsxs("div", { className: "wb-bar", children: [
          jsx("code", { className: "wb-grow wb-l1", children: info.task.display }),
          jsx("span", { className: "wb-muted", children: info.running ? "running" : `exit ${info.exit_code}` }),
          info.running && !r.readOnly ? jsx(Button, { size: "xs", variant: "outline", onClick: () => stop(info.id), children: "Stop" }) : null,
          !info.running && !r.readOnly ? jsx(IconButton, { icon: "debug-restart", label: "Run again", onClick: () => setConfirm(info.task) }) : null,
          jsx(Button, { size: "xs", variant: "ghost", disabled: !log.text, onClick: () => draftToChat(ctx, outputPrompt(info, log.text)), children: "Send to chat" }),
        ] }) : null,
        info ? jsx(LogView, { className: "wb-log", ref: logRef, "data-testid": "wb-log", children: log.text || "…" })
          : jsx(EmptyState, { title: "Nothing run yet", description: "Press ▶ on a task. Output streams here; send it to the chat when it matters." }),
      ] }),
    ] }) : jsx(NoRepo, { r }),
    jsx(ConfirmDialog, {
      open: !!confirm, onClose: () => setConfirm(null), onConfirm: start, dismissOnConfirm: true,
      title: confirm ? `Run ${confirm.name}?` : "", confirmLabel: "Run", busyLabel: "Starting…",
      description: confirm ? `${confirm.display}\nin ${r.repo}` : "",
    }),
  ] });
}

// ───────────────────────── status chip ─────────────────────────

export function BranchChip({ ctx }) {
  const r = useRepo(ctx);
  const o = useRest(ctx, r.repo ? `/gh/overview?repo=${enc(r.repo)}` : "", 90000);
  if (!r.repo || !o.data) return null;
  const pr = o.data.pr;
  const label = pr ? `PR #${pr.number}: ${pr.title} — checks: ${checksLabel(pr.checks)}` : `${o.data.slug} · no PR for ${o.data.branch}`;
  return jsx(Tip, { label, children: jsxs("button", {
    type: "button", className: "wb-chip", onClick: () => host.revealPane(GITHUB_PANE),
    children: [
      jsx(Style, {}),
      jsx(Codicon, { name: "git-branch" }),
      jsx("span", { children: o.data.branch }),
      pr ? jsxs(Fragment, { children: [jsx(StatusDot, { tone: checksTone(pr.checks.state) }), jsx("span", { children: `#${pr.number}` })] }) : null,
    ],
  }) });
}

const plugin_default = {
  id: ID,
  name: "Workbench",
  defaultEnabled: true,
  register(ctx) {
    $pick.set(ctx.storage.get("repo", "") || "");
    const openGithub = () => host.revealPane(GITHUB_PANE);
    const openCommands = () => host.revealPane(COMMANDS_PANE);
    ctx.register({ id: "github", area: "panes", title: "GitHub", data: { placement: "right", width: "380px" }, render: () => jsx(GitHubPane, { ctx }) });
    ctx.register({ id: "commands", area: "panes", title: "Commands", data: { placement: "bottom", height: "260px" }, render: () => jsx(CommandsPane, { ctx }) });
    ctx.register({ id: "chip", area: STATUSBAR_RIGHT, order: 78, render: () => jsx(BranchChip, { ctx }) });
    ctx.register({ id: "open-github-key", area: KEYBINDS, data: { id: "workbench.github", category: "view", defaults: ["mod+alt+h"], label: "Open GitHub pane", run: openGithub } });
    ctx.register({ id: "open-commands-key", area: KEYBINDS, data: { id: "workbench.commands", category: "view", defaults: ["mod+alt+j"], label: "Open Commands pane", run: openCommands } });
    ctx.register({ id: "open-github", area: PALETTE, data: { id: "workbench.github", action: "workbench.github", label: "Open GitHub pane", keywords: ["github", "pr", "pull request", "issue", "checks", "worktree"], run: openGithub } });
    ctx.register({ id: "open-commands", area: PALETTE, data: { id: "workbench.commands", action: "workbench.commands", label: "Open Commands pane", keywords: ["run", "task", "script", "npm", "make", "terminal", "command"], run: openCommands } });
  },
};

export default plugin_default;

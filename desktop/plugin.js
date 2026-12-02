// Workbench — Orca-style GitHub and Commands panes for Hermes Desktop.
// Plain ESM loaded uncompiled: jsx() calls, not JSX syntax. Imports restricted to
// the loader allowlist: @hermes/plugin-sdk, react, react/jsx-runtime.
// Every machine action goes through this plugin's own backend (ctx.rest →
// /api/plugins/workbench), which runs on the gateway host next to the repos.
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Button, Codicon, cn, ConfirmDialog, ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub,
  ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger, EmptyState, LogView, SegmentedControl, StatusDot, Tip, atom, host, useValue,
} from "@hermes/plugin-sdk";
import * as sdk from "@hermes/plugin-sdk";

const ID = "workbench";
// This desktop half's own version; kept equal to plugin.yaml (a test enforces it).
export const UI_VERSION = "0.8.0";
const REPO_URL = "https://github.com/lostofctrl/hermes-workbench";
const GITHUB_PANE = `${ID}:github`;
const COMMANDS_PANE = `${ID}:commands`;
const STATUSBAR_RIGHT = (sdk.STATUSBAR_AREAS && sdk.STATUSBAR_AREAS.right) || "statusBar.right";
const STATUSBAR_LEFT = (sdk.STATUSBAR_AREAS && sdk.STATUSBAR_AREAS.left) || "statusBar.left";
const PALETTE = sdk.PALETTE_AREA || "palette";
const KEYBINDS = sdk.KEYBINDS_AREA || "keybinds";
const ROUTES = sdk.ROUTES_AREA || "routes";
const SIDEBAR_NAV = sdk.SIDEBAR_NAV_AREA || "sidebar.nav";
const FIND_PANE = `${ID}:find`;
const PROJECTS_PANE = `${ID}:projects`;
const PAGE_PATH = "/workbench";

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
.wb-page{padding:12px 16px;gap:10px;overflow:auto}
.wb-cards{display:flex;flex-direction:column;gap:8px}
.wb-card{border:1px solid var(--ui-stroke-tertiary);border-radius:6px;padding:8px 10px;display:flex;flex-direction:column;gap:4px}
.wb-card[data-main="true"]{border-color:var(--ui-stroke-secondary)}
.wb-input{width:100%;background:transparent;color:var(--foreground);border:1px solid var(--ui-stroke-tertiary);border-radius:4px;font:inherit;padding:4px 6px}
.wb-input:focus{outline:none;border-color:var(--ui-accent)}
.wb-hit{display:block;width:100%;text-align:left;padding:3px 8px;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}
.wb-hit:hover,.wb-hit[data-active="true"]{background:var(--chrome-action-hover)}
.wb-hit b{color:var(--foreground);font-weight:500}
.wb-check-row{display:flex;gap:6px;align-items:center;margin-top:8px;font-size:12px}
.wb-tree-row{display:flex;align-items:center;gap:5px;width:100%;min-height:24px;padding:2px 6px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.wb-tree-row:hover{background:var(--chrome-action-hover)}
.wb-tree-row[data-current="true"]{background:var(--chrome-action-hover);color:var(--foreground);box-shadow:inset 2px 0 0 var(--ui-accent)}
.wb-tree-row .wb-hover{display:none;gap:1px}
.wb-tree-row:hover .wb-hover,.wb-tree-row:focus-within .wb-hover{display:inline-flex}
.wb-tree-row .wb-pinned{color:var(--ui-accent)}
.wb-proj{font-weight:600;color:var(--foreground)}
.wb-indent{padding-left:22px}
.wb-indent2{padding-left:40px}
.wb-sessions-pane{border-top:1px solid var(--ui-stroke-secondary);display:flex;flex-direction:column;min-height:0}
.wb-sessions-pane[data-open="true"]{flex:0 0 40%}
.wb-sessions-pane .wb-scroll{flex:1}
.wb-more{border:0;background:transparent;color:var(--ui-text-tertiary);font:inherit;font-size:11px;cursor:pointer;padding:2px 0}
.wb-more:hover{color:var(--foreground)}
.wb-section{display:flex;align-items:center;gap:6px;font-size:10px;text-transform:uppercase;letter-spacing:.04em;padding:8px 8px 2px;color:var(--ui-text-quaternary)}
`;

const enc = encodeURIComponent;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const OUTDATED = "The server is running an older Workbench backend (this route is missing). Restart it: `systemctl --user restart hermes-dashboard.service`, or send /restart.";

export function errMsg(e) {
  if (!e) return "Unknown error";
  const m = e.message || String(e);
  // The desktop bridge throws `<status>: <body>`, the body usually `{"detail": …}`.
  const hit = /^(\d{3}):\s*([\s\S]*)$/.exec(m);
  const status = hit ? Number(hit[1]) : 0;
  const body = hit ? hit[2] : m;
  let detail = body;
  try { const j = JSON.parse(body); detail = (j && j.detail) || body; } catch { /* plain text */ }
  detail = typeof detail === "string" ? detail : JSON.stringify(detail);
  // A route this UI knows but the running backend does not: the plugin was updated, the gateway not restarted.
  if (status === 404 && /^not found$/i.test(detail.trim())) return OUTDATED;
  return detail;
}

const hashPins = (ids) => { let h = 0; for (const c of ids.join("|")) h = (h * 31 + c.charCodeAt(0)) | 0; return `${ids.length}.${h >>> 0}`; };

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
  // ISO strings (git) or unix seconds (state.db).
  const t = typeof iso === "number" ? iso * 1000 : Date.parse(iso || "");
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

export function fileRef(absPath) {
  return /[\s()\[\]{}<>"'`]/.test(absPath) ? `@file:\`${absPath}\`` : `@file:${absPath}`;
}

// Re-home the chat the user is looking at into `path` (the desktop's own
// "move to project" RPC). New chats cannot be born in a folder from a plugin,
// so this is how a conversation really starts working inside a worktree.
export async function moveChatHere(path) {
  const sid = host.state.focusedStoredSessionId && host.state.focusedStoredSessionId.get();
  if (!sid) {
    host.notify({ kind: "error", message: "Open the chat you want to move first (send one message in a new chat, then move it)." });
    return false;
  }
  const profileAtom = host.state.focusedSessionProfile;
  const profile = profileAtom && profileAtom.get();
  try {
    const res = await host.request("session.workspace.move", { session_key: sid, cwd: path, ...(typeof profile === "string" && profile ? { profile } : {}) });
    host.notify({ kind: "info", message: `This chat now works in ${(res && res.cwd) || path}${res && res.branch ? ` (${res.branch})` : ""}` });
    return true;
  } catch (e) {
    const busy = e && e.data && e.data.reason === "session_busy";
    host.notify({ kind: "error", message: busy ? "The chat is mid-turn; move it when it is idle." : `Move failed: ${errMsg(e)}` });
    return false;
  }
}

// Open a NEW chat whose working folder is `path`, as a tab, optionally with a draft
// in its composer. host.newChat() cannot take a folder, so the plugin creates the
// session itself (session.create honours an explicit cwd) and seeds one hidden
// user/assistant pair: a seeded session is stored at once (an unseeded one has no
// row until its first prompt, so openSession could not find it), the pair keeps
// role alternation intact, and it tells the model where it works. Nothing renders.
// Any failure falls back to the old behaviour: a fresh chat with the prompt drafted.
export async function newSessionIn(ctx, path, { branch = "", draft = "" } = {}) {
  const profileAtom = host.state.focusedSessionProfile;
  const profile = (profileAtom && profileAtom.get()) || "";
  const where = `${path}${branch ? ` (branch ${branch})` : ""}`;
  const seed = [
    { role: "user", content: `This chat works in ${where}. Run commands and edit files only inside it.`, display_kind: "hidden" },
    { role: "assistant", content: `Understood: I'll work in ${where}.`, display_kind: "hidden" },
  ];
  const base = { source: "desktop", cwd: path, cwd_explicit: true, ...(profile ? { profile } : {}) };
  try {
    if (typeof host.request !== "function" || typeof host.openSession !== "function") throw new Error("this desktop build cannot open sessions from a plugin");
    let res;
    try {
      res = await host.request("session.create", { ...base, messages: seed });
    } catch (e) {
      // The canonical gateway transport refuses create-time messages; it stores rows itself.
      if (!/does not support explicit session options/.test(errMsg(e))) throw e;
      res = await host.request("session.create", base);
    }
    const id = res && (res.stored_session_id || res.session_id);
    if (!id) throw new Error("the gateway returned no session id");
    await host.openSession(id, { intent: "tab", awaitHydration: true, ...(profile ? { profile } : {}) });
    if (draft && host.composer && typeof host.composer.insertText === "function") {
      for (let i = 0; i < 12; i++) {
        if (await host.composer.insertText(id, draft, { mode: "block" })) break;
        await sleep(150);
      }
    }
    return id;
  } catch (e) {
    host.notify({ kind: "error", message: `Could not open a session in ${path} (${errMsg(e)}); drafted the prompt in a new chat instead.` });
    await draftToChat(ctx, draft || `Work in ${where}. cd there first and do not edit other checkouts.`, true);
    return null;
  }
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
    jsx(Button, { size: "xs", variant: "outline", onClick: () => newSessionIn(ctx, wt.path, { branch: wt.branch, draft: prompt }), children: "New session here" }),
    jsx(Button, { size: "xs", variant: "ghost", onClick: () => moveChatHere(wt.path), children: "Move this chat here" }),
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

// ───────────────────────── Worktrees page ─────────────────────────

function WorktreeCard({ ctx, wt, readOnly, onRemove }) {
  const name = wt.branch || (wt.detached ? `detached @${wt.head}` : wt.path.split("/").pop());
  const sync = wt.against ? `↑${wt.ahead} ↓${wt.behind} vs ${wt.against.replace("@{upstream}", "upstream")}` : "";
  return jsxs("div", { className: "wb-card", "data-main": String(!!wt.main), "data-testid": "wb-wt", children: [
    jsxs("div", { className: "wb-actions", children: [
      jsx(Codicon, { name: wt.main ? "repo" : "git-branch" }),
      jsx("span", { className: "wb-title wb-grow", title: wt.path, children: name }),
      wt.main ? jsx("span", { className: "wb-tag", children: "main checkout" }) : null,
      wt.missing ? jsx("span", { className: "wb-tag", children: "missing on disk" }) : null,
      wt.dirty ? jsx("span", { className: "wb-tag", children: `${wt.dirty} changed` }) : jsx("span", { className: "wb-muted", children: "clean" }),
    ] }),
    jsxs("div", { className: "wb-l2", children: [
      jsx("span", { title: wt.path, children: wt.path }),
      sync ? jsx("span", { children: sync }) : null,
    ] }),
    wt.subject ? jsxs("div", { className: "wb-l2", children: [jsx("span", { children: wt.subject }), jsx("span", { children: relTime(wt.date) })] }) : null,
    wt.pr ? jsxs("div", { className: "wb-actions", children: [
      jsx(StatusDot, { tone: checksTone(wt.pr.checks && wt.pr.checks.state) }),
      jsx("span", { className: "wb-grow wb-l1", children: `PR #${wt.pr.number} ${wt.pr.title} — ${checksLabel(wt.pr.checks)}` }),
      jsx(IconButton, { icon: "link-external", label: "Open PR on GitHub", onClick: () => ctx.os && ctx.os.openExternal(wt.pr.url) }),
    ] }) : null,
    jsxs("div", { className: "wb-actions", children: [
      jsx(Button, { size: "xs", variant: "outline", onClick: () => newSessionIn(ctx, wt.path, { branch: wt.branch }), children: "New session here" }),
      jsx(Button, { size: "xs", variant: "ghost", onClick: () => moveChatHere(wt.path), children: "Move this chat here" }),
      jsx(IconButton, { icon: "copy", label: "Copy path", onClick: () => ctx.os && ctx.os.writeClipboard(wt.path) }),
      jsx("span", { className: "wb-grow" }),
      !wt.main && !readOnly ? jsx(Button, { size: "xs", variant: "ghost", onClick: () => onRemove(wt), children: "Remove…" }) : null,
    ] }),
  ] });
}

export function WorktreesPage({ ctx }) {
  const r = useRepo(ctx);
  const st = useRest(ctx, r.repo ? `/worktrees/status?repo=${enc(r.repo)}` : "", 30000);
  // PRs come from the (cached) GitHub list and are joined by branch name, so a slow
  // or failing `gh` never holds up the worktree list itself.
  const prs = useRest(ctx, r.repo ? `/gh/prs?repo=${enc(r.repo)}&mine=false` : "", 120000);
  const [removing, setRemoving] = useState(null);
  const [dropBranch, setDropBranch] = useState(false);
  const byHead = {};
  for (const pr of (prs.data && prs.data.items) || []) byHead[pr.head] = pr;
  const items = ((st.data && st.data.items) || []).map((wt) => ({ ...wt, pr: (wt.branch && byHead[wt.branch]) || null }));
  const doRemove = async () => {
    const res = await ctx.rest("/worktrees/remove", { method: "POST", timeoutMs: 90000,
      body: { repo: r.repo, path: removing.path, delete_branch: dropBranch, confirm: true } }).catch((e) => { throw new Error(errMsg(e)); });
    host.notify({ kind: "info", message: `Removed ${res.removed}${res.note ? ` — ${res.note}` : ""}` });
    st.reload(false);
  };
  return jsxs("div", { className: "wb wb-page", "data-testid": "wb-worktrees", children: [
    jsx(Style, {}),
    jsxs("div", { className: "wb-actions", children: [
      jsx(Codicon, { name: "git-branch" }),
      jsx("span", { className: "wb-title wb-grow", children: r.repo ? `Worktrees — ${r.repo.split("/").pop()}` : "Worktrees" }),
      jsx(RepoSelect, { r }),
      jsx(IconButton, { icon: "refresh", label: "Refresh", spinning: st.loading, onClick: () => { r.reloadRepos(); st.reload(); prs.reload(); } }),
    ] }),
    st.data ? jsx("div", { className: "wb-muted", children: `New task worktrees go to ${st.data.root}. Create them from an issue or PR in the GitHub pane.` }) : null,
    jsx(ErrorBox, { text: st.error }),
    r.repo ? jsx("div", { className: "wb-cards", children: items.map((wt) => jsx(WorktreeCard, { ctx, wt, readOnly: r.readOnly,
      onRemove: (w) => { setDropBranch(false); setRemoving(w); } }, wt.path)) }) : jsx(NoRepo, { r }),
    jsx(ConfirmDialog, {
      open: !!removing, onClose: () => setRemoving(null), onConfirm: doRemove, dismissOnConfirm: true, destructive: true,
      title: removing ? `Remove worktree ${removing.branch || removing.path}?` : "",
      description: removing ? `Deletes the folder ${removing.path}. Refused if it has uncommitted changes.` : "",
      confirmLabel: "Remove", busyLabel: "Removing…",
      children: removing && removing.branch ? jsxs("label", { className: "wb-check-row", children: [
        jsx("input", { type: "checkbox", checked: dropBranch, onChange: (e) => setDropBranch(e.target.checked), "data-testid": "wb-drop-branch" }),
        `Also delete branch ${removing.branch} (only if merged)`,
      ] }) : null,
    }),
  ] });
}

// ───────────────────────── Projects tree pane ─────────────────────────

export const SORTS = [{ id: "recent", label: "Recent" }, { id: "name", label: "Name" }, { id: "count", label: "Most worktrees" }];

const byName = (a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true, sensitivity: "base" });
const byRecent = (a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || "") || byName(a, b);
const pinFirst = (pins) => (a, b) => (pins.includes(b.path) ? 1 : 0) - (pins.includes(a.path) ? 1 : 0);

export function sortProjects(items, mode, pins = []) {
  const cmp = mode === "name" ? byName
    : mode === "count" ? (a, b) => b.worktrees.length - a.worktrees.length || byRecent(a, b)
    : byRecent;
  return [...items].sort((a, b) => pinFirst(pins)(a, b) || cmp(a, b));
}

// Pinned first, then the main checkout, then by mode ("count" means nothing per worktree → recent).
export function sortWorktrees(items, mode, pins = []) {
  const cmp = mode === "name" ? (a, b) => (a.branch || a.name).localeCompare(b.branch || b.name, undefined, { numeric: true }) : byRecent;
  return [...items].sort((a, b) => pinFirst(pins)(a, b) || (b.main ? 1 : 0) - (a.main ? 1 : 0) || cmp(a, b));
}

// Keep a project when its name matches (all worktrees) or any worktree's branch/folder matches (only those).
export function filterProjects(items, q) {
  const needle = (q || "").trim().toLowerCase();
  if (!needle) return items;
  const hit = (s) => (s || "").toLowerCase().includes(needle);
  return items.flatMap((p) => {
    if (hit(p.name)) return [p];
    const wts = p.worktrees.filter((w) => hit(w.branch) || hit(w.name));
    return wts.length ? [{ ...p, worktrees: wts }] : [];
  });
}

function TreeIcon({ icon, label, onClick, active }) {
  return jsx("span", { role: "button", tabIndex: 0, title: label, "aria-label": label, className: active ? "wb-pinned" : "",
    onClick: (e) => { e.stopPropagation(); onClick(); },
    onKeyDown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); onClick(); } },
    children: jsx(Codicon, { name: icon }) });
}

// ── sessions ──

function openChat(id) {
  if (typeof host.openSession !== "function") return host.notify({ kind: "error", message: "This desktop build cannot open sessions from a plugin." });
  host.openSession(id, { intent: "tab" }).catch((e) => host.notify({ kind: "error", message: `Could not open the session: ${errMsg(e)}` }));
}

export function SessionRow({ s, showProject, indent, focused, pinned, onPin }) {
  const where = showProject ? (s.project ? `${s.projectName}${s.branch ? ` · ${s.branch}` : ""}` : `${s.projectName} (no project)`) : "";
  return jsxs("div", { role: "button", tabIndex: 0, className: cn("wb-tree-row", indent), "data-current": String(focused === s.id),
    "data-testid": "wb-session", title: `${s.title}\n${s.cwd}\n${s.messages} messages · ${s.source}`, onClick: () => openChat(s.id),
    onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openChat(s.id); } },
    children: [
      jsx(Codicon, { name: "comment" }),
      jsxs("span", { className: "wb-grow wb-l1", children: [s.title, where ? jsx("span", { className: "wb-muted", children: `  ${where}` }) : null] }),
      onPin ? (pinned ? jsx(TreeIcon, { icon: "pinned", label: "Unpin session", active: true, onClick: () => onPin("sessions", s.id, false) })
        : jsx("span", { className: "wb-hover", children: jsx(TreeIcon, { icon: "pin", label: "Pin session", onClick: () => onPin("sessions", s.id, true) }) })) : null,
      jsx("span", { className: "wb-muted", style: { fontSize: 10, minWidth: 44, textAlign: "right" }, children: relTime(s.activeAt) }),
    ] });
}

function WorktreeSessions({ ctx, wt, pins, onPin }) {
  const [limit, setLimit] = useState(5);
  const focused = useValue(host.state.focusedStoredSessionId) || "";
  // The pin key re-asks after a pin change: the server lists this worktree's pins first.
  const res = useRest(ctx, `/sessions?worktree=${enc(wt.path)}&limit=${limit}&pins=${hashPins(pins)}`, 30000);
  const items = (res.data && res.data.items) || [];
  if (res.error) return jsx("div", { className: "wb-err wb-indent2", children: res.error });
  if (!res.data) return jsx("div", { className: "wb-muted wb-indent2", style: { fontSize: 11 }, children: "Loading sessions…" });
  return jsxs("div", { "data-testid": "wb-wt-sessions", children: [
    ...items.map((x) => jsx(SessionRow, { s: x, indent: "wb-indent2", focused, pinned: pins.includes(x.id), onPin }, x.id)),
    (wt.sessions || 0) > items.length ? jsx("div", { className: "wb-indent2", children: jsx("button", { type: "button", className: "wb-more",
      onClick: () => setLimit(limit + 10), children: `Show more (${wt.sessions - items.length})` }) }) : null,
  ] });
}

function RecentSessions({ ctx, pins, onPin }) {
  const [open, setOpen] = useState(() => ctx.storage.get("recentOpen", true) !== false);
  const [limit, setLimit] = useState(20);
  const focused = useValue(host.state.focusedStoredSessionId) || "";
  const res = useRest(ctx, open ? `/sessions?limit=${limit}` : "", 30000);
  const pinnedRes = useRest(ctx, open && pins.length ? `/sessions?pinned=true&pins=${hashPins(pins)}` : "", 60000);
  // Order and membership follow the live pin list (optimistic); rows come from either answer.
  const known = {};
  for (const x of [...((res.data && res.data.items) || []), ...((pinnedRes.data && pinnedRes.data.items) || [])]) known[x.id] = x;
  const pinnedItems = pins.map((id) => known[id]).filter(Boolean);
  const items = ((res.data && res.data.items) || []).filter((x) => !pins.includes(x.id));
  const toggle = () => { setOpen(!open); ctx.storage.set("recentOpen", !open); };
  return jsxs("div", { className: "wb-sessions-pane", "data-open": String(open), "data-testid": "wb-recent", children: [
    jsxs("div", { role: "button", tabIndex: 0, className: "wb-tree-row", "aria-expanded": open, onClick: toggle,
      onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(); } },
      children: [jsx(Codicon, { name: open ? "chevron-down" : "chevron-right" }), jsx("span", { className: "wb-proj wb-grow", children: "Recent sessions" })] }),
    open ? jsxs("div", { className: "wb-scroll", children: [
      jsx(ErrorBox, { text: res.error }),
      pinnedItems.length ? jsxs("div", { className: "wb-section", children: [jsx(Codicon, { name: "pinned" }), "Pinned"] }) : null,
      ...pinnedItems.map((x) => jsx(SessionRow, { s: x, showProject: true, focused, pinned: true, onPin }, `pin:${x.id}`)),
      pinnedItems.length && items.length ? jsx("div", { className: "wb-section", children: "Recent" }) : null,
      res.data && !items.length && !pinnedItems.length ? jsx("div", { className: "wb-muted", style: { padding: "4px 8px", fontSize: 11 }, children: "No sessions yet." }) : null,
      ...items.map((x) => jsx(SessionRow, { s: x, showProject: true, focused, pinned: false, onPin }, x.id)),
      items.length >= limit ? jsx("div", { style: { padding: "0 8px" }, children: jsx("button", { type: "button", className: "wb-more", onClick: () => setLimit(limit + 30), children: "Show more" }) }) : null,
    ] }) : null,
  ] });
}

function WorktreeRow({ ctx, wt, current, pinned, dirty, onPick, onPin, showProject, sessionsOpen, onToggleSessions, sessionPins = [] }) {
  const label = wt.branch || (wt.detached ? `detached @${wt.head}` : wt.name);
  const count = wt.sessions || 0;
  // Clicking a worktree makes it the current repo AND unfolds its chats.
  const activate = () => { onPick(wt); if (count && onToggleSessions) onToggleSessions(); };
  return jsxs(Fragment, { children: [jsxs("div", { role: "button", tabIndex: 0, className: cn("wb-tree-row", !showProject && "wb-indent"), "data-current": String(current),
    "data-testid": "wb-tree-wt", title: wt.path, onClick: activate, "aria-expanded": count && onToggleSessions ? !!sessionsOpen : undefined,
    onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); activate(); } },
    children: [
      count && onToggleSessions ? jsx(TreeIcon, { icon: sessionsOpen ? "chevron-down" : "chevron-right", label: sessionsOpen ? "Hide sessions" : "Show sessions", onClick: onToggleSessions })
        : jsx("span", { style: { width: 16, flex: "none" } }),
      jsx(Codicon, { name: wt.main ? "repo" : "git-branch" }),
      jsxs("span", { className: "wb-grow wb-l1", children: [label, showProject ? jsx("span", { className: "wb-muted", children: `  ${showProject}` }) : null] }),
      dirty ? jsx("span", { className: "wb-tag", title: `${dirty} changed files`, children: dirty }) : null,
      wt.missing ? jsx("span", { className: "wb-tag", children: "missing" }) : null,
      jsxs("span", { className: "wb-hover", children: [
        jsx(TreeIcon, { icon: "add", label: "New session here", onClick: () => newSessionIn(ctx, wt.path, { branch: wt.branch }) }),
        jsx(TreeIcon, { icon: "arrow-right", label: "Move this chat here", onClick: () => moveChatHere(wt.path) }),
        jsx(TreeIcon, { icon: "copy", label: "Copy path", onClick: () => ctx.os && ctx.os.writeClipboard(wt.path) }),
      ] }),
      pinned ? jsx(TreeIcon, { icon: "pinned", label: "Unpin", active: true, onClick: () => onPin("worktrees", wt.path, false) })
        : jsx("span", { className: "wb-hover", children: jsx(TreeIcon, { icon: "pin", label: "Pin", onClick: () => onPin("worktrees", wt.path, true) }) }),
      count ? jsx("span", { className: "wb-tag", title: `${count} sessions`, children: jsxs(Fragment, { children: [jsx(Codicon, { name: "comment" }), ` ${count}`] }) }) : null,
      jsx("span", { className: "wb-muted", style: { fontSize: 10, minWidth: 44, textAlign: "right" }, children: relTime(wt.updatedAt) }),
    ] }),
    sessionsOpen && count ? jsx(WorktreeSessions, { ctx, wt, pins: sessionPins, onPin }) : null,
  ] });
}

const WT_PAGE = 10;

function ProjectNode({ ctx, project, open, withStatus, onToggle, sort, pins, current, onPick, onPin, wtOpen, onToggleWt }) {
  // Dirty counts are the one per-worktree cost (a git status each), so only projects the
  // user opened pay it — never every project a filter happens to expand.
  const st = useRest(ctx, open && withStatus ? `/worktrees/status?repo=${enc(project.path)}` : "", 30000);
  const dirty = {};
  for (const w of (st.data && st.data.items) || []) dirty[w.path] = w.dirty;
  const pinned = pins.projects.includes(project.path);
  const [shown, setShown] = useState(WT_PAGE);
  const sorted = sortWorktrees(project.worktrees, sort, pins.worktrees);
  // The first page, plus the current worktree if it sorts past it, so the highlight never hides.
  const wts = sorted.slice(0, shown);
  const cur = sorted.find((w) => w.path === current);
  if (cur && !wts.includes(cur)) wts.push(cur);
  const hidden = sorted.length - wts.length;
  return jsxs("div", { "data-testid": "wb-tree-project", children: [
    jsxs("div", { role: "button", tabIndex: 0, className: "wb-tree-row", title: project.path, "aria-expanded": open,
      onClick: onToggle, onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(); } },
      children: [
        jsx(Codicon, { name: open ? "chevron-down" : "chevron-right" }),
        jsx("span", { className: "wb-proj wb-grow wb-l1", children: project.name }),
        jsx("span", { className: "wb-muted", title: "worktrees", children: project.worktrees.length }),
        jsx("span", { className: "wb-hover", children: jsx(TreeIcon, { icon: "add", label: "New session in project",
          onClick: () => newSessionIn(ctx, project.path, { branch: (project.worktrees.find((w) => w.main) || {}).branch || "" }) }) }),
        pinned ? jsx(TreeIcon, { icon: "pinned", label: "Unpin project", active: true, onClick: () => onPin("projects", project.path, false) })
          : jsx("span", { className: "wb-hover", children: jsx(TreeIcon, { icon: "pin", label: "Pin project", onClick: () => onPin("projects", project.path, true) }) }),
      ] }),
    open ? wts.map((wt) => jsx(WorktreeRow, { ctx, wt, current: wt.path === current, pinned: pins.worktrees.includes(wt.path),
      dirty: dirty[wt.path], onPick, onPin, sessionsOpen: !!wtOpen[wt.path], onToggleSessions: () => onToggleWt(wt.path), sessionPins: pins.sessions }, wt.path)) : null,
    open && hidden > 0 ? jsx("div", { className: "wb-indent", children: jsx("button", { type: "button", className: "wb-more",
      onClick: () => setShown(shown + WT_PAGE), children: `Show ${Math.min(hidden, WT_PAGE)} more worktrees (${hidden} hidden)` }) }) : null,
  ] });
}

export function ProjectsPane({ ctx }) {
  const r = useRepo(ctx);
  const tree = useRest(ctx, "/projects", 60000);
  const [sort, setSort] = useState(() => ctx.storage.get("treeSort", "recent"));
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState(() => ctx.storage.get("treeOpen", {}) || {});
  const [wtOpen, setWtOpen] = useState(() => ctx.storage.get("wtSessionsOpen", {}) || {});
  const toggleWt = (path) => { const next = { ...wtOpen, [path]: !wtOpen[path] }; setWtOpen(next); ctx.storage.set("wtSessionsOpen", next); };
  const [pins, setPins] = useState(null);
  const pending = useRef(0);
  const serverPins = tree.data && tree.data.prefs && tree.data.prefs.pins;
  // A poll that lands while a pin request is in flight carries the old list; ignore it.
  useEffect(() => { if (serverPins && !pending.current) setPins(serverPins); }, [serverPins]);
  const livePins = { projects: [], worktrees: [], sessions: [], ...(pins || serverPins || {}) };
  const all = (tree.data && tree.data.items) || [];
  const shown = sortProjects(filterProjects(all, q), sort, livePins.projects);
  const current = r.repo;
  const userOpen = (p) => (p.path in expanded ? expanded[p.path] : p.worktrees.some((w) => w.path === current));
  const isOpen = (p) => (q.trim() ? true : userOpen(p));
  const toggle = (p) => { const next = { ...expanded, [p.path]: !isOpen(p) }; setExpanded(next); ctx.storage.set("treeOpen", next); };
  const pick = (wt) => r.setPick(wt.path);
  const apply = (kind, path, pinned) => (cur) => {
    const base = { projects: [], worktrees: [], sessions: [], ...(cur || serverPins || {}) };
    const list = base[kind].filter((x) => x !== path);
    return { ...base, [kind]: pinned ? [path, ...list] : list };
  };
  const pin = async (kind, path, pinned) => {
    setPins(apply(kind, path, pinned));  // optimistic, functional: concurrent pins compose
    // Mirror session pins into the app's own sidebar (write-only: the SDK cannot read core pins back).
    if (kind === "sessions" && host.sessions && typeof host.sessions.pin === "function") host.sessions.pin(path, pinned);
    pending.current += 1;
    try {
      const res = await ctx.rest("/prefs/pin", { method: "POST", body: { kind, path, pinned }, timeoutMs: 10000 });
      if (pending.current === 1) setPins(res.pins);  // only the last answer is authoritative
    } catch (e) {
      setPins(apply(kind, path, !pinned));  // undo just this change
      host.notify({ kind: "error", message: `Pin failed: ${errMsg(e)}` });
    } finally {
      pending.current -= 1;
    }
  };
  const byPath = {};
  for (const p of all) for (const w of p.worktrees) byPath[w.path] = { wt: w, project: p.name };
  const pinnedWts = livePins.worktrees.map((path) => byPath[path]).filter(Boolean)
    .filter(({ wt, project }) => !q.trim() || filterProjects([{ name: project, worktrees: [wt] }], q).length);

  return jsxs("div", { className: "wb", "data-testid": "wb-projects", children: [
    jsx(Style, {}),
    jsxs("div", { className: "wb-bar", children: [
      jsx("input", { className: "wb-input wb-grow", placeholder: "Filter projects, branches", value: q, onChange: (e) => setQ(e.target.value), "aria-label": "Filter projects" }),
      jsx("select", { className: "wb-select", value: sort, "aria-label": "Sort", title: "Sort",
        onChange: (e) => { setSort(e.target.value); ctx.storage.set("treeSort", e.target.value); },
        children: SORTS.map((o) => jsx("option", { value: o.id, children: o.label }, o.id)) }),
      jsx(IconButton, { icon: "refresh", label: "Refresh", spinning: tree.loading, onClick: () => { r.reloadRepos(); tree.reload(); } }),
    ] }),
    jsx(ErrorBox, { text: tree.error }),
    jsxs("div", { className: "wb-scroll", children: [
      !tree.data && tree.loading ? jsx("div", { className: "wb-err", children: "Loading projects…" }) : null,
      tree.data && !all.length ? jsx(EmptyState, { title: "No projects", description: "Projects come from your workspace, recent chat folders and the plugin's `repos` setting." }) : null,
      pinnedWts.length ? jsxs(Fragment, { children: [
        jsxs("div", { className: "wb-section", children: [jsx(Codicon, { name: "pinned" }), "Pinned"] }),
        ...pinnedWts.map(({ wt, project }) => jsx(WorktreeRow, { ctx, wt, current: wt.path === current, pinned: true,
          onPick: pick, onPin: pin, showProject: project }, `pin:${wt.path}`)),
        jsx("div", { className: "wb-section", children: "Projects" }),
      ] }) : null,
      ...shown.map((p) => jsx(ProjectNode, { ctx, project: p, open: isOpen(p), withStatus: userOpen(p), onToggle: () => toggle(p), sort, pins: livePins,
        current, onPick: pick, onPin: pin, wtOpen, onToggleWt: toggleWt }, p.path)),
    ] }),
    jsx(RecentSessions, { ctx, pins: livePins.sessions, onPin: pin }),
  ] });
}

// ───────────────────────── Find files pane ─────────────────────────

// ── Explorer: file tree + right-click actions (Orca-style), fuzzy find on top ──

export function folderRef(absPath) {
  return /[\s()\[\]{}<>"'`]/.test(absPath) ? `@folder:\`${absPath}\`` : `@folder:${absPath}`;
}

const parentOf = (rel) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const absOf = (repo, rel) => (rel ? `${repo}/${rel}` : repo);
const shq = (p) => `'${p.replace(/'/g, `'\\''`)}'`;

function MenuItem({ icon, label, onSelect, danger }) {
  return jsx(ContextMenuItem, { onSelect, variant: danger ? "destructive" : "default", "data-menu": label,
    children: jsxs(Fragment, { children: [jsx(Codicon, { name: icon }), label] }) });
}

function InlineName({ depth, icon, initial, onCommit, onCancel }) {
  const [v, setV] = useState(initial || "");
  return jsxs("div", { className: "wb-tree-row", style: { paddingLeft: 8 + depth * 12 }, children: [
    jsx(Codicon, { name: icon }),
    jsx("input", { className: "wb-input wb-grow", value: v, autoFocus: true, "aria-label": "Name", "data-testid": "wb-inline-name",
      onChange: (e) => setV(e.target.value),
      onKeyDown: (e) => { if (e.key === "Enter") { e.preventDefault(); if (v.trim()) onCommit(v.trim()); } else if (e.key === "Escape") { e.preventDefault(); onCancel(); } },
      onBlur: () => onCancel() }),
  ] });
}

export function FindPane({ ctx }) {
  const r = useRepo(ctx);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState("");
  const [dirs, setDirs] = useState({});          // rel → { entries, error }
  const [open, setOpen] = useState({});          // rel → true
  const [edit, setEdit] = useState(null);        // { kind: "file"|"folder"|"rename", parent, path, name }
  const [trashing, setTrashing] = useState(null);
  useEffect(() => { const t = setTimeout(() => setDebounced(q), 150); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    setPicked(""); setActive(0); setEdit(null); setDirs({});
    setOpen((r.repo && ctx.storage.get(`open:${r.repo}`, {})) || {});
  }, [r.repo]);
  const res = useRest(ctx, r.repo && debounced.trim() ? `/files/search?repo=${enc(r.repo)}&q=${enc(debounced)}&limit=60` : "");
  const prev = useRest(ctx, r.repo && picked ? `/files/preview?repo=${enc(r.repo)}&path=${enc(picked)}` : "");
  const items = (res.data && res.data.items) || [];
  useEffect(() => { setActive(0); }, [debounced]);

  const load = useCallback(async (rel) => {
    if (!r.repo) return;
    try {
      const d = await ctx.rest(`/fs/list?repo=${enc(r.repo)}&path=${enc(rel)}`, { timeoutMs: 20000 });
      setDirs((m) => ({ ...m, [rel]: { entries: d.entries, truncated: d.truncated } }));
    } catch (e) {
      setDirs((m) => ({ ...m, [rel]: { entries: [], error: errMsg(e) } }));
    }
  }, [r.repo]);
  useEffect(() => {
    if (!r.repo) return;
    load("");
    for (const rel of Object.keys((ctx.storage.get(`open:${r.repo}`, {})) || {})) load(rel);
  }, [r.repo]);
  const saveOpen = (next) => { setOpen(next); ctx.storage.set(`open:${r.repo}`, next); };
  const toggle = (rel) => {
    const next = { ...open };
    if (next[rel]) delete next[rel]; else { next[rel] = true; if (!dirs[rel]) load(rel); }
    saveOpen(next);
  };
  const reveal = (rel) => { if (rel && !open[rel]) { saveOpen({ ...open, [rel]: true }); if (!dirs[rel]) load(rel); } };
  const refreshAll = () => { load(""); for (const rel of Object.keys(open)) load(rel); };

  const write = async (route, body) => {
    try {
      return await ctx.rest(route, { method: "POST", timeoutMs: 30000, body: { repo: r.repo, confirm: true, ...body } });
    } catch (e) {
      host.notify({ kind: "error", message: errMsg(e) });
      return null;
    }
  };
  const commitEdit = async (name) => {
    const e = edit;
    setEdit(null);
    if (e.kind === "rename") {
      if (name === e.name) return;
      const out = await write("/fs/rename", { path: e.path, name });
      if (out) { load(parentOf(e.path)); if (picked === e.path) setPicked(out.path); }
    } else {
      const out = await write("/fs/create", { parent: e.parent, name, folder: e.kind === "folder" });
      if (out) { await load(e.parent); if (e.kind === "folder") toggle(out.path); else setPicked(out.path); }
    }
  };
  const doTrash = async () => {
    const t = trashing;
    const out = await write("/fs/trash", { path: t.path });
    if (!out) throw new Error("not moved");
    if (picked === t.path || picked.startsWith(`${t.path}/`)) setPicked("");
    load(parentOf(t.path));
    host.notify({ kind: "info", message: `Moved ${t.path} to the trash.` });
  };
  const startNew = (kind, parent) => { reveal(parent); setEdit({ kind, parent }); };
  const copy = (text) => ctx.os && ctx.os.writeClipboard(text);
  const cite = (abs, dir) => {
    const ref = dir ? folderRef(abs) : fileRef(abs);
    return host.composer && host.composer.insertText(null, ref + " ", { mode: "inline" }).then((ok) => { if (!ok) draftToChat(ctx, ref); });
  };
  const openVscode = async (rel) => {
    try {
      const v = await ctx.rest(`/fs/vscode?repo=${enc(r.repo)}&path=${enc(rel)}`, { timeoutMs: 10000 });
      if (!(ctx.os && (await ctx.os.openExternal(v.url)))) { await copy(v.link); host.notify({ kind: "info", message: `Could not open VS Code; copied ${v.link}` }); }
    } catch (e) { host.notify({ kind: "error", message: errMsg(e) }); }
  };
  // Plugins cannot start a terminal at a folder; open the Terminal pane and hand over the cd.
  const openTerminal = async (dirRel) => {
    const cmd = `cd ${shq(absOf(r.repo, dirRel))}`;
    await copy(cmd);
    host.revealPane("terminal");
    host.notify({ kind: "info", message: `Terminal opened. Paste to go there: ${cmd}` });
  };

  const menuFor = (entry) => {
    const rel = entry ? entry.path : "";
    const isDir = !entry || entry.dir;
    const dirRel = isDir ? rel : parentOf(rel);
    const abs = absOf(r.repo, rel);
    const ro = r.readOnly;
    return [
      isDir && !ro ? jsx(MenuItem, { icon: "new-file", label: "New file…", onSelect: () => startNew("file", rel) }, "nf") : null,
      isDir && !ro ? jsx(MenuItem, { icon: "new-folder", label: "New folder…", onSelect: () => startNew("folder", rel) }, "nd") : null,
      isDir && !ro ? jsx(ContextMenuSeparator, {}, "s1") : null,
      !isDir ? jsx(MenuItem, { icon: "eye", label: "Preview", onSelect: () => setPicked(rel) }, "pv") : null,
      jsx(MenuItem, { icon: "mention", label: "Cite in chat", onSelect: () => cite(abs, isDir) }, "ci"),
      isDir ? jsx(MenuItem, { icon: "add", label: "New session here", onSelect: () => newSessionIn(ctx, abs) }, "ns") : null,
      jsx(MenuItem, { icon: "vscode", label: "Open in VS Code", onSelect: () => openVscode(rel) }, "vs"),
      jsx(MenuItem, { icon: "terminal", label: "Open in terminal", onSelect: () => openTerminal(dirRel) }, "te"),
      jsx(ContextMenuSeparator, {}, "s2"),
      jsx(MenuItem, { icon: "copy", label: "Copy path", onSelect: () => copy(abs) }, "cp"),
      entry ? jsx(MenuItem, { icon: "copy", label: "Copy relative path", onSelect: () => copy(rel) }, "cr") : null,
      entry && !ro ? jsx(ContextMenuSeparator, {}, "s3") : null,
      entry && !ro ? jsx(MenuItem, { icon: "edit", label: "Rename…", onSelect: () => setEdit({ kind: "rename", path: rel, name: entry.name }) }, "rn") : null,
      entry && !ro ? jsx(MenuItem, { icon: "trash", label: "Move to trash", danger: true, onSelect: () => setTrashing(entry) }, "tr") : null,
      !entry ? jsx(MenuItem, { icon: "refresh", label: "Refresh", onSelect: refreshAll }, "rf") : null,
    ].filter(Boolean);
  };
  const withMenu = (entry, row, key) => jsxs(ContextMenu, { children: [
    jsx(ContextMenuTrigger, { asChild: true, children: row }),
    jsx(ContextMenuContent, { children: menuFor(entry) }),
  ] }, key);

  const rows = [];
  const walk = (rel, depth) => {
    const d = dirs[rel];
    if (edit && edit.kind !== "rename" && edit.parent === rel) {
      rows.push(jsx(InlineName, { depth, icon: edit.kind === "folder" ? "folder" : "file", onCommit: commitEdit, onCancel: () => setEdit(null) }, `new:${rel}`));
    }
    if (!d) { rows.push(jsx("div", { className: "wb-muted", style: { paddingLeft: 8 + depth * 12, fontSize: 11 }, children: "Loading…" }, `l:${rel}`)); return; }
    if (d.error) { rows.push(jsx("div", { className: "wb-err", children: d.error }, `e:${rel}`)); return; }
    for (const e of d.entries) {
      if (edit && edit.kind === "rename" && edit.path === e.path) {
        rows.push(jsx(InlineName, { depth, icon: e.dir ? "folder" : "file", initial: e.name, onCommit: commitEdit, onCancel: () => setEdit(null) }, `rn:${e.path}`));
        continue;
      }
      const isOpen = e.dir && !!open[e.path];
      const row = jsxs("div", { role: "button", tabIndex: 0, className: "wb-tree-row", "data-testid": "wb-fs-row", "data-path": e.path,
        "data-current": String(!e.dir && picked === e.path), title: e.path, style: { paddingLeft: 8 + depth * 12, opacity: e.ignored ? 0.55 : 1 },
        onClick: () => (e.dir ? toggle(e.path) : setPicked(e.path)),
        onKeyDown: (ev) => { if (ev.target === ev.currentTarget && (ev.key === "Enter" || ev.key === " ")) { ev.preventDefault(); e.dir ? toggle(e.path) : setPicked(e.path); }
          else if (ev.key === "F2" && !r.readOnly) { ev.preventDefault(); setEdit({ kind: "rename", path: e.path, name: e.name }); }
          else if (ev.key === "Delete" && !r.readOnly) { ev.preventDefault(); setTrashing(e); } },
        children: [
          jsx(Codicon, { name: e.dir ? (isOpen ? "chevron-down" : "chevron-right") : "blank" }),
          jsx(Codicon, { name: e.dir ? (isOpen ? "folder-opened" : "folder") : e.symlink ? "file-symlink-file" : "file" }),
          jsx("span", { className: "wb-grow wb-l1", children: e.name }),
        ] });
      rows.push(withMenu(e, row, e.path));
      if (isOpen) walk(e.path, depth + 1);
    }
    if (d.truncated) rows.push(jsx("div", { className: "wb-muted", style: { paddingLeft: 8 + depth * 12, fontSize: 11 }, children: "(first 5000 entries)" }, `t:${rel}`));
  };
  if (r.repo && !debounced.trim()) walk("", 0);

  const onKey = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && items[active]) { e.preventDefault(); setPicked(items[active].path); }
    else if (e.key === "Escape") { setQ(""); }
  };
  const p = prev.data;
  return jsxs("div", { className: "wb", "data-testid": "wb-find", children: [
    jsx(Style, {}),
    jsxs("div", { className: "wb-bar", children: [
      jsx(Codicon, { name: "search" }),
      jsx("input", { className: "wb-input wb-grow", placeholder: "Find file (fuzzy) — ↑↓ Enter", value: q,
        onChange: (e) => setQ(e.target.value), onKeyDown: onKey, "aria-label": "Find file" }),
      jsx(RepoSelect, { r }),
      r.readOnly ? null : jsx(IconButton, { icon: "new-file", label: "New file", onClick: () => startNew("file", "") }),
      r.readOnly ? null : jsx(IconButton, { icon: "new-folder", label: "New folder", onClick: () => startNew("folder", "") }),
      jsx(IconButton, { icon: "collapse-all", label: "Collapse folders", onClick: () => saveOpen({}) }),
      jsx(IconButton, { icon: "refresh", label: "Refresh", onClick: refreshAll }),
    ] }),
    r.repo ? jsxs(Fragment, { children: [
      jsx(ErrorBox, { text: res.error }),
      debounced.trim() ? jsxs("div", { className: "wb-scroll", children: [
        res.data && !items.length ? jsx("div", { className: "wb-err", children: "No matching files." }) : null,
        ...items.map((it, i) => withMenu({ name: it.name, path: it.path, dir: false }, jsxs("button", { type: "button", className: "wb-hit", "data-active": String(i === active || it.path === picked),
          onClick: () => { setActive(i); setPicked(it.path); }, title: it.path,
          children: [jsx("b", { children: it.name }), it.dir ? jsx("span", { className: "wb-muted", children: `  ${it.dir}` }) : null] }), `hit:${it.path}`)),
      ] }) : withMenu(null, jsx("div", { className: "wb-scroll", "data-testid": "wb-fs-tree", children: rows }), "root"),
      picked ? jsxs("div", { className: "wb-detail", children: [
        jsxs("div", { className: "wb-actions", children: [
          jsx("code", { className: "wb-grow wb-l1", title: picked, children: picked }),
          jsx(Button, { size: "xs", disabled: !p, onClick: () => p && cite(p.abs, false), children: "Cite in chat" }),
          jsx(IconButton, { icon: "vscode", label: "Open in VS Code", onClick: () => openVscode(picked) }),
          jsx(IconButton, { icon: "copy", label: "Copy path", onClick: () => p && copy(p.abs) }),
          jsx(IconButton, { icon: "close", label: "Close preview", onClick: () => setPicked("") }),
        ] }),
        jsx(ErrorBox, { text: prev.error }),
        p ? jsx(LogView, { className: "wb-body", "data-testid": "wb-preview",
          children: p.binary ? `Binary file, ${p.size} bytes.` : p.text + (p.truncated ? "\n… (preview truncated at 64 KB)" : "") }) : null,
      ] }) : null,
    ] }) : jsx(NoRepo, { r }),
    jsx(ConfirmDialog, {
      open: !!trashing, onClose: () => setTrashing(null), onConfirm: doTrash, dismissOnConfirm: true, destructive: true,
      title: trashing ? `Move ${trashing.name} to the trash?` : "", confirmLabel: "Move to trash", busyLabel: "Moving…",
      description: trashing ? `${absOf(r.repo, trashing.path)}${trashing.dir ? " and everything inside it" : ""} goes to ~/.local/share/Trash on the server, where it can be restored.` : "",
    }),
  ] });
}

// ───────────────────────── Settings → Plugins → Workbench: versions + update ─────────────────────────

export function versionLess(a, b) {
  const pa = String(a || "0").split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "0").split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0);
  }
  return false;
}

const RESTART_CMD = "systemctl --user restart hermes-dashboard.service";

function Fact({ label, value, tone, note }) {
  return jsxs("div", { className: "wb-actions", children: [
    jsx(StatusDot, { tone: tone || "muted" }),
    jsx("span", { style: { minWidth: 150 }, children: label }),
    jsx("code", { children: value || "—" }),
    note ? jsx("span", { className: "wb-muted", children: note }) : null,
  ] });
}

export function UpdatePage({ ctx }) {
  const [check, setCheck] = useState(0);
  const facts = useRest(ctx, check ? `/about?check=true&n=${check}` : "/about");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);   // { kind, text, lines? }
  const [confirm, setConfirm] = useState(null); // { title, description, options }
  const f = facts.data;
  const target = (f && (f.latest || f.installed)) || "";
  const serverBehind = !!(f && f.checked && f.latest && versionLess(f.installed, f.latest));
  const needsRestart = !!(f && f.installed && f.running && f.installed !== f.running);
  const desktopBehind = !!(target && versionLess(UI_VERSION, target));
  const copy = (t) => ctx.os && ctx.os.writeClipboard(t).then((ok) => ok && host.notify({ kind: "info", message: `Copied: ${t}` }));

  const runUpdate = async (options = {}) => {
    setBusy(true); setResult(null);
    try {
      const res = await host.request("plugins.manage", { action: "update", name: ID, ...options }, 180000);
      if (res && res.consent_required) {
        setConfirm({ title: "This update changes what Workbench can do", options: { ...options, accept_capabilities: true },
          description: [`New commit ${res.sha || ""}:`, ...(res.delta_lines || [])].join("\n") });
      } else if (res && res.scan_blocked) {
        const lines = (res.scan_findings || []).slice(0, 8).map((x) => `${String(x.severity).toUpperCase()}  ${x.file}:${x.line}  ${x.description || x.category}`);
        setResult({ kind: "blocked", text: `Hermes's security scan blocked this update (${res.scan_verdict || "caution"}). Review the findings; update anyway only if you trust them.`, lines });
      } else if (res && res.unchanged) {
        setResult({ kind: "ok", text: "The server already has the newest Workbench." });
      } else {
        setResult({ kind: "ok", text: "Server updated. Restart the server so new routes load, then update this desktop if it is behind." });
      }
      setCheck((n) => n + 1);
    } catch (e) {
      setResult({ kind: "error", text: `Update failed: ${errMsg(e)}` });
    } finally {
      setBusy(false);
    }
  };

  return jsxs("div", { className: "wb wb-page", "data-testid": "wb-update", style: { gap: 12 }, children: [
    jsx(Style, {}),
    jsx("div", { className: "wb-title", children: "Workbench versions" }),
    f ? jsxs("div", { className: "wb-cards", children: [
      jsx(Fact, { label: "This desktop (UI)", value: UI_VERSION, tone: desktopBehind ? "warn" : "good", note: desktopBehind ? `behind ${target}` : "" }),
      jsx(Fact, { label: "Server (running)", value: f.running, tone: needsRestart ? "warn" : "good", note: needsRestart ? `restart to load ${f.installed}` : "" }),
      jsx(Fact, { label: "Server (installed)", value: `${f.installed}${f.head ? ` @ ${f.head}` : ""}`, tone: serverBehind ? "warn" : "good" }),
      jsx(Fact, { label: "GitHub (latest)", value: f.checked ? `${f.latest} @ ${f.latestSha}` : "not checked", tone: f.checked ? "good" : "muted" }),
    ] }) : jsx("div", { className: "wb-muted", children: facts.loading ? "Reading versions…" : "" }),
    jsx(ErrorBox, { text: facts.error || (f && f.error) }),
    jsxs("div", { className: "wb-actions", children: [
      jsx(Button, { size: "xs", variant: "outline", disabled: facts.loading, onClick: () => setCheck((n) => n + 1), children: facts.loading && check ? "Checking…" : "Check for updates" }),
      jsx(Button, { size: "xs", disabled: busy, onClick: () => runUpdate(), "data-testid": "wb-update-server",
        children: busy ? "Updating server…" : serverBehind ? `Update server to ${f.latest}` : "Update server" }),
    ] }),
    result ? jsxs("div", { className: result.kind === "error" || result.kind === "blocked" ? "wb-err" : "wb-muted", "data-testid": "wb-update-result", children: [
      result.text,
      ...(result.lines || []).map((l, i) => jsx("div", { style: { fontFamily: "monospace", fontSize: 11 }, children: l }, i)),
      result.kind === "blocked" ? jsx("div", { style: { marginTop: 6 }, children: jsx(Button, { size: "xs", variant: "destructive", onClick: () => runUpdate({ force: true }), children: "Update anyway" }) }) : null,
    ] }) : null,
    needsRestart || (result && result.kind === "ok" && !/already/.test(result.text)) ? jsxs("div", { className: "wb-card", children: [
      jsx("div", { className: "wb-proj", children: "Restart the server" }),
      jsx("div", { className: "wb-muted", children: "New backend code loads when the Hermes server process restarts (this app's chats reconnect by themselves). Run on the server:" }),
      jsxs("div", { className: "wb-actions", children: [jsx("code", { className: "wb-grow", children: RESTART_CMD }), jsx(IconButton, { icon: "copy", label: "Copy command", onClick: () => copy(RESTART_CMD) })] }),
    ] }) : null,
    jsxs("div", { className: "wb-card", children: [
      jsx("div", { className: "wb-proj", children: desktopBehind ? `Update this desktop to ${target}` : "Updating this desktop" }),
      jsx("div", { className: "wb-muted", children: "The panes are a copy on this computer, and a plugin cannot replace its own files. Reinstall it over itself: Settings → Plugins → Install, paste the URL, tick Force reinstall. Or replace desktop-plugins/workbench with the folder from the release zip. Then ⌘/Ctrl+K → Reload desktop plugins." }),
      jsxs("div", { className: "wb-actions", children: [
        jsx("code", { className: "wb-grow", children: REPO_URL }),
        jsx(IconButton, { icon: "copy", label: "Copy repository URL", onClick: () => copy(REPO_URL) }),
        jsx(Button, { size: "xs", variant: "outline", onClick: () => host.navigate("/settings?tab=plugins"), children: "Open Plugins" }),
      ] }),
    ] }),
    jsx(ConfirmDialog, {
      open: !!confirm, onClose: () => setConfirm(null), dismissOnConfirm: true, confirmLabel: "Update",
      title: confirm ? confirm.title : "", description: confirm ? confirm.description : "",
      onConfirm: () => runUpdate(confirm.options),
    }),
  ] });
}

// ───────────────────────── status bar: quick new session ─────────────────────────

// Left-click: a new session in the current worktree (the focused chat's folder, or
// the repo picked in Workbench). Right-click: pick any project → worktree.
// Keyboard/palette twin of the chip's left-click; resolves the current repo on demand.
export async function quickNewSession(ctx) {
  const cwd = (host.state.cwd && host.state.cwd.get()) || "";
  try {
    const res = await ctx.rest(`/repos?cwd=${enc(cwd)}`, { timeoutMs: 10000 });
    const repo = $pick.get() || res.current;
    if (!repo) return host.notify({ kind: "info", message: "No current project: right-click the + in the status bar to pick one." });
    return newSessionIn(ctx, repo);
  } catch (e) { host.notify({ kind: "error", message: errMsg(e) }); }
}

export function NewSessionChip({ ctx }) {
  const r = useRepo(ctx);
  const tree = useRest(ctx, "/projects", 60000);
  const all = (tree.data && tree.data.items) || [];
  const pins = (tree.data && tree.data.prefs && tree.data.prefs.pins) || { projects: [], worktrees: [] };
  let current = null;
  for (const p of all) for (const w of p.worktrees) if (w.path === r.repo) current = { project: p, wt: w };
  const label = current ? `${current.project.name}${current.wt.main ? "" : ` · ${current.wt.branch || current.wt.name}`}` : "";
  const open = (wt) => newSessionIn(ctx, wt.path, { branch: wt.branch });
  const projects = sortProjects(all, "recent", pins.projects || []);
  const item = (wt, text) => jsx(ContextMenuItem, { onSelect: () => open(wt), "data-menu": `new:${wt.path}`,
    children: jsxs(Fragment, { children: [jsx(Codicon, { name: wt.main ? "repo" : "git-branch" }), text,
      wt.path === r.repo ? jsx("span", { className: "wb-muted", children: " (current)" }) : null] }) }, wt.path);
  const button = jsx("button", { type: "button", className: "wb-chip", "data-testid": "wb-new-session-chip",
    "aria-label": current ? `New session in ${label}` : "New session (right-click to pick a project)",
    onClick: () => (current ? open(current.wt) : host.notify({ kind: "info", message: "No current project: right-click to pick one." })),
    children: [jsx(Style, {}), jsx(Codicon, { name: "add" }), current ? jsx("span", { children: "New session" }) : null] });
  return jsxs(ContextMenu, { children: [
    jsx(ContextMenuTrigger, { asChild: true, children: jsx(Tip, { label: current ? `New session in ${label} (right-click: pick project / worktree)` : "Right-click to pick a project and worktree", children: button }) }),
    jsxs(ContextMenuContent, { children: [
      current ? item(current.wt, `Here: ${label}`) : null,
      current ? jsx(ContextMenuSeparator, {}) : null,
      ...projects.map((p) => {
        const wts = sortWorktrees(p.worktrees, "recent", pins.worktrees || []);
        if (wts.length === 1) return item(wts[0], p.name);
        return jsxs(ContextMenuSub, { children: [
          jsx(ContextMenuSubTrigger, { "data-menu": `project:${p.path}`, children: jsxs(Fragment, { children: [jsx(Codicon, { name: "repo" }), `${p.name} (${wts.length})`] }) }),
          jsx(ContextMenuSubContent, { children: [
            ...wts.slice(0, 15).map((w) => item(w, w.main ? `${w.branch || w.name} (main checkout)` : w.branch || w.name)),
            wts.length > 15 ? jsx(ContextMenuItem, { onSelect: () => host.revealPane(PROJECTS_PANE), children: `${wts.length - 15} more… open Projects` }, "more") : null,
          ] }),
        ] }, p.path);
      }),
      !all.length ? jsx(ContextMenuItem, { disabled: true, children: tree.error || "Loading projects…" }) : null,
    ] }),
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
    const page = { id: "settings", title: "Workbench", icon: "tools", render: () => jsx(UpdatePage, { ctx }) };
    if (typeof ctx.registerSettingsPage === "function") ctx.registerSettingsPage(page);
    else ctx.register({ area: sdk.SETTINGS_PLUGINS_AREA || "settings.plugins", id: page.id, title: page.title, render: page.render, data: { icon: page.icon } });
    const openGithub = () => host.revealPane(GITHUB_PANE);
    const openCommands = () => host.revealPane(COMMANDS_PANE);
    ctx.register({ id: "github", area: "panes", title: "GitHub",
      // Tab beside Files, Orca-sidebar style. A pane alone in a side zone gets no
      // tab strip by Hermes design (strip-visibility.ts: lone side chrome is chromeless).
      data: { placement: "right", dock: { pane: "files", pos: "center" }, width: "380px" }, render: () => jsx(GitHubPane, { ctx }) });
    const openProjects = () => host.revealPane(PROJECTS_PANE);
    // Left side, as a tab beside the sessions list (Orca's project sidebar).
    ctx.register({ id: "projects", area: "panes", title: "Projects",
      data: { placement: "left", dock: { pane: "sessions", pos: "center" }, width: "300px" }, render: () => jsx(ProjectsPane, { ctx }) });
    ctx.register({ id: "open-projects-key", area: KEYBINDS, data: { id: "workbench.projects", category: "view", defaults: ["mod+alt+o"], label: "Open Projects tree", run: openProjects } });
    ctx.register({ id: "open-projects", area: PALETTE, data: { id: "workbench.projects", action: "workbench.projects", label: "Open Projects tree", keywords: ["project", "worktree", "tree", "sidebar", "pin", "repo"], run: openProjects } });
    const openFind = () => host.revealPane(FIND_PANE);
    const openWorktrees = () => host.navigate(PAGE_PATH);
    ctx.register({ id: "find", area: "panes", title: "Explorer",
      data: { placement: "right", dock: { pane: "files", pos: "center" }, width: "380px" }, render: () => jsx(FindPane, { ctx }) });
    ctx.register({ id: "page", area: ROUTES, data: { path: PAGE_PATH }, render: () => jsx(WorktreesPage, { ctx }) });
    ctx.register({ id: "nav", area: SIDEBAR_NAV, data: { path: PAGE_PATH, label: "Worktrees", codicon: "git-branch" } });
    ctx.register({ id: "open-find-key", area: KEYBINDS, data: { id: "workbench.find", category: "view", defaults: ["mod+alt+p"], label: "Find file in repo", run: openFind } });
    ctx.register({ id: "open-find", area: PALETTE, data: { id: "workbench.find", action: "workbench.find", label: "Open Explorer (find file)", keywords: ["file", "find", "open", "quick open", "fuzzy", "cite", "explorer", "tree", "rename", "delete", "new file"], run: openFind } });
    ctx.register({ id: "open-worktrees", area: PALETTE, data: { id: "workbench.worktrees", label: "Open Worktrees", keywords: ["worktree", "branch", "task", "checkout"], run: openWorktrees } });
    ctx.register({ id: "commands", area: "panes", title: "Commands", data: { placement: "bottom", height: "260px" }, render: () => jsx(CommandsPane, { ctx }) });
    ctx.register({ id: "chip", area: STATUSBAR_RIGHT, order: 78, render: () => jsx(BranchChip, { ctx }) });
    // Plugin items join the left cluster after the core ones (the bar has no "after item X" slot).
    ctx.register({ id: "new-session", area: STATUSBAR_LEFT, order: 1, render: () => jsx(NewSessionChip, { ctx }) });
    ctx.register({ id: "new-session-key", area: KEYBINDS, data: { id: "workbench.newSessionHere", category: "session", defaults: ["mod+alt+n"],
      label: "New session in current worktree", run: () => quickNewSession(ctx) } });
    ctx.register({ id: "new-session-palette", area: PALETTE, data: { id: "workbench.newSessionHere", action: "workbench.newSessionHere",
      label: "New session in current worktree", keywords: ["new", "session", "chat", "worktree", "project", "here"], run: () => quickNewSession(ctx) } });
    ctx.register({ id: "open-github-key", area: KEYBINDS, data: { id: "workbench.github", category: "view", defaults: ["mod+alt+h"], label: "Open GitHub pane", run: openGithub } });
    ctx.register({ id: "open-commands-key", area: KEYBINDS, data: { id: "workbench.commands", category: "view", defaults: ["mod+alt+j"], label: "Open Commands pane", run: openCommands } });
    ctx.register({ id: "open-github", area: PALETTE, data: { id: "workbench.github", action: "workbench.github", label: "Open GitHub pane", keywords: ["github", "pr", "pull request", "issue", "checks", "worktree"], run: openGithub } });
    ctx.register({ id: "open-commands", area: PALETTE, data: { id: "workbench.commands", action: "workbench.commands", label: "Open Commands pane", keywords: ["run", "task", "script", "npm", "make", "terminal", "command"], run: openCommands } });
  },
};

export default plugin_default;

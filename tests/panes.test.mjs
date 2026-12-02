// Render the REAL desktop/plugin.js with real React against a mocked backend.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { confirmErrors, host } from '@hermes/plugin-sdk'
import plugin, {
  BranchChip, CommandsPane, GitHubPane, checksLabel, outputPrompt, relTime,
} from '../desktop/plugin.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const origError = console.error
console.error = (...a) => { if (!String(a[0]).includes('react-test-renderer is deprecated')) origError(...a) }

const REPO = '/home/u/projects/widget'
const PRS = [
  { number: 7, title: 'Add login', author: 'ann', head: 'login', base: 'main', draft: false, url: 'https://github.com/acme/widget/pull/7', updatedAt: new Date().toISOString(), review: 'APPROVED', labels: [], checks: { state: 'fail', counts: { pass: 1, fail: 1, pending: 0, skip: 0 } } },
  { number: 8, title: 'WIP docs', author: 'bob', head: 'docs', base: 'main', draft: true, url: 'u8', updatedAt: '', review: '', labels: [], checks: { state: 'pending', counts: { pass: 0, fail: 0, pending: 1, skip: 0 } } },
]
const ISSUES = [{ number: 12, title: 'Crash on empty input', author: 'cat', labels: ['bug'], url: 'https://github.com/acme/widget/issues/12', updatedAt: '' }]

function backend(over = {}) {
  const calls = []
  let logReads = 0
  const routes = [
    [/^\/repos\?/, () => ({ current: REPO, repos: [{ path: REPO, name: 'widget' }], readOnly: !!over.readOnly })],
    [/^\/gh\/overview/, () => ({ repo: REPO, slug: 'acme/widget', branch: 'login', pr: { number: 7, title: 'Add login', url: 'x', checks: { state: 'fail', counts: { fail: 1 } } } })],
    [/^\/gh\/prs/, () => { if (over.prsError) throw new Error(JSON.stringify({ detail: over.prsError })); return { items: PRS } }],
    [/^\/gh\/issues/, () => ({ items: ISSUES })],
    [/^\/gh\/pr\?/, () => ({ ...PRS[0], body: 'PR body text', additions: 3, deletions: 1, changedFiles: 2, mergeable: 'MERGEABLE', checks: { state: 'fail', counts: { pass: 1, fail: 1 }, checks: [{ name: 'test', state: 'pass' }, { name: 'lint', state: 'fail' }] } })],
    [/^\/gh\/issue\?/, () => ({ ...ISSUES[0], body: 'Steps to reproduce' })],
    [/^\/worktrees\/(pr|issue)$/, (p, o) => ({ path: `/home/u/projects/widget.worktrees/${p.endsWith('pr') ? 'pr' : 'issue'}-${o.body.number}`, branch: p.endsWith('pr') ? 'pr-7' : 'issue-12-crash', created: true })],
    [/^\/tasks\?/, () => ({ items: [
      { id: 'script:test', kind: 'script', name: 'test', display: 'npm run test' },
      { id: 'make:build', kind: 'make', name: 'build', display: 'make build' },
      { id: 'custom:greet', kind: 'custom', name: 'greet', display: 'echo hi' },
    ] })],
    [/^\/runs\?/, () => ({ items: calls.some(([p]) => p === '/runs') ? [{ id: 'r1', task: { id: 'script:test', name: 'test', display: 'npm run test' }, repo: REPO, running: false, exit_code: 0 }] : [] })],
    [/^\/runs$/, () => ({ id: 'r1', task: { id: 'script:test', name: 'test', display: 'npm run test' }, repo: REPO, running: true, exit_code: null })],
    [/^\/runs\/r1\/log/, () => { logReads++; return { text: '$ npm run test\nok 1 passes\n', next: 30, truncated: false, running: false, exit_code: 0, id: 'r1', task: { name: 'test', display: 'npm run test' }, repo: REPO } }],
  ]
  const ctx = {
    rest: async (path, opts = {}) => {
      calls.push([path, opts])
      for (const [re, fn] of routes) if (re.test(path)) return fn(path, opts)
      throw new Error(`unrouted ${path}`)
    },
    storage: { data: new Map(), get(k, d) { return this.data.has(k) ? this.data.get(k) : d }, set(k, v) { this.data.set(k, v) } },
    os: { openExternal: async () => true, writeClipboard: async () => true },
    register: () => {},
  }
  return { ctx, calls, logReads: () => logReads }
}

const flush = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const text = (r) => JSON.stringify(r.toJSON())
const byText = (r, s) => r.root.find((n) => typeof n.type === 'string' && n.children.some((c) => typeof c === 'string' && c.includes(s)))
const byAttr = (r, k, v) => r.root.find((n) => typeof n.type === 'string' && n.props[k] === v)
const row = (r, s) => { let n = byText(r, s); while (n && n.type !== 'button') n = n.parent; return n }
const click = (node) => act(async () => { await node.props.onClick() })

async function mount(Component, b) {
  host.calls.length = 0
  host.state.cwd.set(REPO)
  let r
  await act(async () => { r = create(createElement(Component, { ctx: b.ctx })) })
  await flush(10)
  return r
}

test('register() contributes both panes, the chip, palette rows and keybinds', () => {
  const regs = []
  const storage = { get: (k, d) => d, set() {} }
  plugin.register({ register: (e) => regs.push(e), storage })
  const ids = regs.map((r) => r.id)
  for (const id of ['github', 'commands', 'chip', 'open-github', 'open-commands', 'open-github-key']) assert.ok(ids.includes(id), id)
  for (const r of regs.filter((r) => r.area === 'panes')) assert.equal(typeof r.render, 'function')
  host.calls.length = 0
  regs.find((r) => r.id === 'open-github').data.run()
  regs.find((r) => r.id === 'open-commands').data.run()
  assert.deepEqual(host.calls, [['revealPane', 'workbench:github'], ['revealPane', 'workbench:commands']])
  assert.equal(plugin.defaultEnabled, true)
})

test('GitHub pane: lists PRs with check tones, detail, ask agent, worktree flow', async () => {
  const b = backend()
  const r = await mount(GitHubPane, b)
  try {
    assert.match(text(r), /acme\/widget/)
    assert.match(text(r), /Add login/)
    assert.match(text(r), /WIP docs/)
    assert.equal(byAttr(r, 'data-tone', 'bad').type, 'span')
    await click(row(r, 'Add login'))
    await flush(10)
    assert.match(text(r), /PR body text/)
    assert.match(text(r), /lint/)

    await click(byText(r, 'Ask agent to review'))
    const ins = host.calls.find((c) => c[0] === 'insertText')
    assert.equal(ins[1], null)
    assert.match(ins[2], /Review GitHub PR #7 "Add login" in acme\/widget/)
    assert.match(ins[2], /1 failing, 1 passing/)

    await click(byText(r, 'Check out in worktree'))
    assert.match(text(r), /Check out PR #7 in a worktree\?/)
    await click(byAttr(r, 'data-confirm', 'yes'))
    await flush(10)
    const post = b.calls.find(([p]) => p === '/worktrees/pr')
    assert.deepEqual(post[1].body, { repo: REPO, number: 7, title: 'Add login', confirm: true })
    assert.equal(post[1].method, 'POST')
    assert.match(text(r), /Created: \/home\/u\/projects\/widget.worktrees\/pr-7/)
    assert.deepEqual(confirmErrors, [])

    host.calls.length = 0
    host.requestImpl = async (method) => (method === 'session.create' ? { session_id: 'rt1', stored_session_id: 'S1' } : {})
    await click(byText(r, 'New session here'))
    const create = host.calls.find((c) => c[0] === 'request' && c[1] === 'session.create')
    assert.equal(create[2].cwd, '/home/u/projects/widget.worktrees/pr-7')
    assert.equal(create[2].cwd_explicit, true)
    assert.deepEqual(create[2].messages.map((m) => [m.role, m.display_kind]), [['user', 'hidden'], ['assistant', 'hidden']])
    assert.match(create[2].messages[0].content, /widget\.worktrees\/pr-7 \(branch pr-7\)/)
    assert.deepEqual(host.calls.find((c) => c[0] === 'openSession').slice(1, 2), ['S1'])
    const drafted = host.calls.find((c) => c[0] === 'insertText')
    assert.equal(drafted[1], 'S1')
    assert.match(drafted[2], /checked out in \/home\/u\/projects\/widget.worktrees\/pr-7/)
    assert.equal(host.calls.filter((c) => c[0] === 'newChat').length, 0)
    host.requestImpl = async () => ({})
  } finally { await act(async () => r.unmount()) }
})

test('GitHub pane: issues tab and mine toggle hit the right routes', async () => {
  const b = backend()
  const r = await mount(GitHubPane, b)
  try {
    await click(byAttr(r, 'data-seg', 'issues'))
    await flush(10)
    assert.match(text(r), /Crash on empty input/)
    assert.ok(b.calls.some(([p]) => p.startsWith(`/gh/issues?repo=${encodeURIComponent(REPO)}&mine=false`)))
    await click(byText(r, 'Assigned to me'))
    await flush(10)
    assert.ok(b.calls.some(([p]) => p.includes('/gh/issues?') && p.includes('mine=true')))
    await click(row(r, 'Crash on empty input'))
    await flush(10)
    await click(byText(r, 'Ask agent'))
    assert.match(host.calls.find((c) => c[0] === 'insertText')[2], /Work on GitHub issue #12/)
  } finally { await act(async () => r.unmount()) }
})

test('GitHub pane: backend error detail is shown; read-only hides worktree button', async () => {
  const b = backend({ prsError: 'gh: not logged in', readOnly: true })
  const r = await mount(GitHubPane, b)
  try {
    assert.match(text(r), /gh: not logged in/)
  } finally { await act(async () => r.unmount()) }
  const b2 = backend({ readOnly: true })
  const r2 = await mount(GitHubPane, b2)
  try {
    await click(row(r2, 'Add login'))
    await flush(10)
    assert.doesNotMatch(text(r2), /Check out in worktree/)
  } finally { await act(async () => r2.unmount()) }
})

test('GitHub pane: no trusted repo shows the empty state', async () => {
  const b = backend()
  b.ctx.rest = async (path) => { if (path.startsWith('/repos')) return { current: null, repos: [], readOnly: false }; throw new Error('should not be called: ' + path) }
  const r = await mount(GitHubPane, b)
  try { assert.match(text(r), /No repository/) } finally { await act(async () => r.unmount()) }
})

test('Commands pane: groups tasks, confirm-runs one, streams log, sends output to chat', async () => {
  const b = backend()
  const r = await mount(CommandsPane, b)
  try {
    const t = text(r)
    for (const s of ['package.json', 'Makefile', '.hermes/commands', 'greet', 'build']) assert.ok(t.includes(s), s)
    await click(r.root.find((n) => n.props['aria-label'] === 'Run npm run test'))
    assert.match(text(r), /Run test\?/)
    await click(byAttr(r, 'data-confirm', 'yes'))
    await flush(30)
    const post = b.calls.find(([p]) => p === '/runs')
    assert.deepEqual(post[1].body, { repo: REPO, task: 'script:test', confirm: true })
    assert.match(text(r), /ok 1 passes/)
    assert.match(text(r), /exit 0/)
    await click(byText(r, 'Send to chat'))
    const ins = host.calls.find((c) => c[0] === 'insertText')
    assert.match(ins[2], /Output of `npm run test` in \/home\/u\/projects\/widget \(exit 0\)/)
    assert.match(ins[2], /```\n\$ npm run test\nok 1 passes\n```/)
  } finally { await act(async () => r.unmount()) }
})

test('chip shows branch + PR and opens the GitHub pane', async () => {
  const b = backend()
  const r = await mount(BranchChip, b)
  try {
    assert.match(text(r), /login/)
    assert.match(text(r), /#7/)
    host.calls.length = 0
    await click(r.root.find((n) => n.type === 'button'))
    assert.deepEqual(host.calls, [['revealPane', 'workbench:github']])
  } finally { await act(async () => r.unmount()) }
})

test('composer missing → prompt goes to the clipboard', async () => {
  const b = backend()
  const r = await mount(GitHubPane, b)
  host.composerOk = false
  let copied = ''
  b.ctx.os.writeClipboard = async (t) => { copied = t; return true }
  try {
    await click(row(r, 'Add login'))
    await flush(10)
    await click(byText(r, 'Ask agent to review'))
    assert.match(copied, /Review GitHub PR #7/)
  } finally { host.composerOk = true; await act(async () => r.unmount()) }
})

test('helpers', () => {
  assert.equal(checksLabel({ state: 'none' }), 'no checks')
  assert.equal(checksLabel({ state: 'pending', counts: { pending: 2, pass: 1 } }), '2 pending, 1 passing')
  assert.equal(relTime(new Date(Date.now() - 5 * 3600e3).toISOString()), '5h ago')
  assert.equal(relTime(''), '')
  const p = outputPrompt({ running: true, task: { display: 'make x' }, repo: '/r' }, 'a'.repeat(5000), 100)
  assert.match(p, /still running/)
  assert.ok(p.includes('…' + 'a'.repeat(100)) && !p.includes('a'.repeat(101)))
})

// ── Phase 3/4 ──
import { FindPane, WorktreesPage, fileRef, moveChatHere } from '../desktop/plugin.js'

const WTS = [
  { path: REPO, branch: 'main', head: 'abc1234', main: true, dirty: 0, ahead: 0, behind: 2, against: '@{upstream}', subject: 'init', date: '' },
  { path: '/home/u/projects/widget.worktrees/issue-12', branch: 'login', head: 'def5678', main: false, dirty: 3, ahead: 1, behind: 0, against: 'origin/main', subject: 'fix crash', date: '' },
]

function wtBackend() {
  const b = backend()
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/worktrees/status')) { b.calls.push([path, opts]); return { root: '/home/u/projects/widget.worktrees', items: WTS } }
    if (path === '/worktrees/remove') { b.calls.push([path, opts]); return { removed: opts.body.path, note: 'deleted branch login' } }
    if (path.startsWith('/files/search')) { b.calls.push([path, opts]); return { items: [{ path: 'src/task_runner.py', name: 'task_runner.py', dir: 'src' }, { path: 'README.md', name: 'README.md', dir: '' }] } }
    if (path.startsWith('/files/preview')) { b.calls.push([path, opts]); return { path: 'src/task_runner.py', abs: `${REPO}/src/task_runner.py`, size: 9, binary: false, text: 'print(1)\n', truncated: false } }
    return base(path, opts)
  }
  return b
}

test('register() adds the Worktrees route, sidebar row, Find pane and palette rows', () => {
  const regs = []
  plugin.register({ register: (e) => regs.push(e), storage: { get: (k, d) => d, set() {} } })
  const page = regs.find((r) => r.id === 'page')
  assert.equal(page.area, 'routes'); assert.equal(page.data.path, '/workbench'); assert.equal(typeof page.render, 'function')
  const nav = regs.find((r) => r.id === 'nav')
  assert.deepEqual(nav.data, { path: '/workbench', label: 'Worktrees', codicon: 'git-branch' })
  for (const id of ['github', 'find']) assert.deepEqual(regs.find((r) => r.id === id).data.dock, { pane: 'files', pos: 'center' })
  host.calls.length = 0
  regs.find((r) => r.id === 'open-worktrees').data.run()
  regs.find((r) => r.id === 'open-find').data.run()
  assert.deepEqual(host.calls, [['navigate', '/workbench'], ['revealPane', 'workbench:find']])
})

test('Worktrees page: cards show status + PR, remove asks, sends delete_branch, refreshes', async () => {
  const b = wtBackend()
  const r = await mount(WorktreesPage, b)
  try {
    const t = text(r)
    for (const s of ['main checkout', '3 changed', '↑1 ↓0 vs origin/main', '↑0 ↓2 vs upstream', 'PR #7 Add login', '1 failing, 1 passing', 'fix crash']) assert.ok(t.includes(s), s)
    const removeButtons = r.root.findAll((n) => n.type === 'button' && n.children.includes('Remove…'))
    assert.equal(removeButtons.length, 1)  // never on the main checkout
    await click(removeButtons[0])
    assert.match(text(r), /Remove worktree login\?/)
    assert.equal((text(r).match(/PR #/g) || []).length, 1)  // main has no PR row
    await act(async () => byAttr(r, 'data-testid', 'wb-drop-branch').props.onChange({ target: { checked: true } }))
    const before = b.calls.filter(([p]) => p.startsWith('/worktrees/status')).length
    await click(byAttr(r, 'data-confirm', 'yes'))
    await flush(10)
    const post = b.calls.find(([p]) => p === '/worktrees/remove')
    assert.deepEqual(post[1].body, { repo: REPO, path: '/home/u/projects/widget.worktrees/issue-12', delete_branch: true, confirm: true })
    assert.ok(b.calls.filter(([p]) => p.startsWith('/worktrees/status')).length > before)
    assert.ok(host.calls.some((c) => c[0] === 'notify' && /deleted branch/.test(c[1].message)))
  } finally { await act(async () => r.unmount()) }
})

test('Worktrees page: read-only hides Remove', async () => {
  const b = wtBackend()
  const base = b.ctx.rest
  b.ctx.rest = async (p, o) => (p.startsWith('/repos') ? { current: REPO, repos: [{ path: REPO, name: 'widget' }], readOnly: true } : base(p, o))
  const r = await mount(WorktreesPage, b)
  try { assert.doesNotMatch(text(r), /Remove…/) } finally { await act(async () => r.unmount()) }
})

test('moveChatHere re-homes the focused chat, and refuses without one', async () => {
  host.calls.length = 0
  host.state.focusedStoredSessionId.set(null)
  assert.equal(await moveChatHere('/wt'), false)
  assert.equal(host.calls.filter((c) => c[0] === 'request').length, 0)
  host.state.focusedStoredSessionId.set('20261202_abc')
  host.requestImpl = async () => ({ cwd: '/wt', branch: 'issue-12' })
  assert.equal(await moveChatHere('/wt'), true)
  assert.deepEqual(host.calls.find((c) => c[0] === 'request'), ['request', 'session.workspace.move', { session_key: '20261202_abc', cwd: '/wt', profile: 'default' }])
  host.requestImpl = async () => { const e = new Error('busy'); e.data = { reason: 'session_busy' }; throw e }
  assert.equal(await moveChatHere('/wt'), false)
  assert.match(host.calls.at(-1)[1].message, /mid-turn/)
  host.requestImpl = async () => ({})
  host.state.focusedStoredSessionId.set(null)
})

test('Find pane: fuzzy results, keyboard pick, preview, cite as @file', async () => {
  const b = wtBackend()
  const r = await mount(FindPane, b)
  try {
    const input = r.root.find((n) => n.type === 'input' && n.props['aria-label'] === 'Find file')
    await act(async () => input.props.onChange({ target: { value: 'taskrun' } }))
    await flush(200)
    assert.ok(b.calls.some(([p]) => p.includes('/files/search?') && p.includes('q=taskrun')))
    assert.match(text(r), /task_runner\.py/)
    await act(async () => input.props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    await flush(10)
    assert.ok(b.calls.some(([p]) => p.includes('/files/preview?') && p.includes(encodeURIComponent('src/task_runner.py'))))
    assert.match(text(r), /print\(1\)/)
    host.calls.length = 0
    await click(r.root.find((n) => n.type === 'button' && n.props['data-c'] === 'Button' && n.children.includes('Cite in chat')))
    assert.deepEqual(host.calls[0], ['insertText', null, `@file:${REPO}/src/task_runner.py `, { mode: 'inline' }])
  } finally { await act(async () => r.unmount()) }
})

test('fileRef quotes paths that need it', () => {
  assert.equal(fileRef('/a/b.py'), '@file:/a/b.py')
  assert.equal(fileRef('/a/my file.py'), '@file:`/a/my file.py`')
})

// ── Projects tree ──
import { ProjectsPane, filterProjects, sortProjects, sortWorktrees } from '../desktop/plugin.js'

const W = (path, branch, updatedAt, main = false) => ({ path, name: path.split('/').pop(), branch, head: 'abc1234', detached: false, main, missing: false, updatedAt, subject: '' })
const TREE = [
  { path: REPO, name: 'widget', updatedAt: '2026-12-01T00:00:00Z', worktrees: [
    W(REPO, 'main', '2026-11-01T00:00:00Z', true),
    W(`${REPO}.worktrees/issue-12`, 'issue-12-crash', '2026-12-01T00:00:00Z'),
    W(`${REPO}.worktrees/pr-7`, 'pr-7', '2026-11-20T00:00:00Z'),
  ] },
  { path: '/p/alpha', name: 'alpha', updatedAt: '2026-10-01T00:00:00Z', worktrees: [W('/p/alpha', 'main', '2026-10-01T00:00:00Z', true)] },
  { path: '/p/zeta', name: 'zeta', updatedAt: '2026-12-02T00:00:00Z', worktrees: [W('/p/zeta', 'main', '2026-12-02T00:00:00Z', true)] },
]

test('tree sort: recent / name / count, pinned always first', () => {
  const names = (xs) => xs.map((p) => p.name)
  assert.deepEqual(names(sortProjects(TREE, 'recent')), ['zeta', 'widget', 'alpha'])
  assert.deepEqual(names(sortProjects(TREE, 'name')), ['alpha', 'widget', 'zeta'])
  assert.deepEqual(names(sortProjects(TREE, 'count')), ['widget', 'zeta', 'alpha'])
  assert.deepEqual(names(sortProjects(TREE, 'name', ['/p/zeta'])), ['zeta', 'alpha', 'widget'])
  const br = (xs) => xs.map((w) => w.branch)
  assert.deepEqual(br(sortWorktrees(TREE[0].worktrees, 'recent')), ['main', 'issue-12-crash', 'pr-7'])
  assert.deepEqual(br(sortWorktrees(TREE[0].worktrees, 'recent', [`${REPO}.worktrees/pr-7`])), ['pr-7', 'main', 'issue-12-crash'])
})

test('tree filter keeps whole project on name match, only matching worktrees otherwise', () => {
  assert.equal(filterProjects(TREE, 'widg')[0].worktrees.length, 3)
  const f = filterProjects(TREE, 'crash')
  assert.deepEqual(f.map((p) => p.name), ['widget'])
  assert.deepEqual(f[0].worktrees.map((w) => w.branch), ['issue-12-crash'])
  assert.deepEqual(filterProjects(TREE, 'nomatch'), [])
})

function treeBackend({ pinFails = false } = {}) {
  const b = backend()
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/projects')) { b.calls.push([path, opts]); return { items: TREE, prefs: { pins: { projects: [], worktrees: [] } } } }
    if (path === '/prefs/pin') {
      b.calls.push([path, opts])
      if (pinFails) throw new Error(JSON.stringify({ detail: 'not a known project/worktree' }))
      const { kind, path: p, pinned } = opts.body
      return { pins: { projects: kind === 'projects' && pinned ? [p] : [], worktrees: kind === 'worktrees' && pinned ? [p] : [] } }
    }
    if (path.startsWith('/worktrees/status')) { b.calls.push([path, opts]); return { items: [{ path: `${REPO}.worktrees/issue-12`, dirty: 4 }] } }
    if (path.startsWith('/repos')) return { current: REPO, repos: [{ path: REPO, name: 'widget' }, { path: `${REPO}.worktrees/issue-12`, name: 'issue-12' }], readOnly: false }
    return base(path, opts)
  }
  return b
}

const rowBtn = (r, title, label) => r.root.find((n) => typeof n.type === 'string' && n.props.title === title && n.props.role === 'button')
  .find((n) => typeof n.type === 'string' && n.props['aria-label'] === label)

test('register() docks the Projects tree beside the sessions list', () => {
  const regs = []
  plugin.register({ register: (e) => regs.push(e), storage: { get: (k, d) => d, set() {} } })
  const p = regs.find((r) => r.id === 'projects')
  assert.deepEqual(p.data.dock, { pane: 'sessions', pos: 'center' })
  assert.equal(p.data.placement, 'left')
  host.calls.length = 0
  regs.find((r) => r.id === 'open-projects').data.run()
  assert.deepEqual(host.calls, [['revealPane', 'workbench:projects']])
})

test('Projects pane: current project auto-expands with dirty counts; click selects repo; pin moves to top', async () => {
  const b = treeBackend()
  const r = await mount(ProjectsPane, b)
  try {
    const projectNames = () => r.root.findAll((n) => typeof n.type === 'string' && n.props.className === 'wb-proj wb-grow wb-l1').map((n) => n.children[0])
    assert.deepEqual(projectNames(), ['zeta', 'widget', 'alpha'])
    // widget holds the current repo → open, its 3 worktrees shown, others closed
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt').length, 3)
    assert.ok(b.calls.some(([p]) => p.startsWith(`/worktrees/status?repo=${encodeURIComponent(REPO)}`)))
    assert.equal(b.calls.filter(([p]) => p.startsWith('/worktrees/status')).length, 1)  // closed projects pay nothing
    assert.match(text(r), /"4"/)
    const current = r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt' && n.props['data-current'] === 'true')
    assert.equal(current.props.title, REPO)

    const issueRow = r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt' && n.props.title === `${REPO}.worktrees/issue-12`)
    await act(async () => issueRow.props.onClick())
    await flush(10)
    assert.equal(r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt' && n.props['data-current'] === 'true').props.title, `${REPO}.worktrees/issue-12`)

    await act(async () => rowBtn(r, '/p/alpha', 'Pin project').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.deepEqual(b.calls.find(([p]) => p === '/prefs/pin')[1].body, { kind: 'projects', path: '/p/alpha', pinned: true })
    assert.deepEqual(projectNames(), ['alpha', 'zeta', 'widget'])

    await act(async () => rowBtn(r, `${REPO}.worktrees/pr-7`, 'Pin').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.match(text(r), /Pinned/)
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt' && n.props.title === `${REPO}.worktrees/pr-7`).length, 2)  // pinned section + its project
  } finally { await act(async () => r.unmount()) }
})

test('Projects pane: sort select, filter, failed pin rolls back', async () => {
  const b = treeBackend({ pinFails: true })
  const r = await mount(ProjectsPane, b)
  try {
    const sel = r.root.find((n) => n.type === 'select' && n.props['aria-label'] === 'Sort')
    await act(async () => sel.props.onChange({ target: { value: 'name' } }))
    assert.equal(b.ctx.storage.get('treeSort'), 'name')
    const first = r.root.findAll((n) => typeof n.type === 'string' && n.props.className === 'wb-proj wb-grow wb-l1')[0].children[0]
    assert.equal(first, 'alpha')
    const input = r.root.find((n) => n.type === 'input' && n.props['aria-label'] === 'Filter projects')
    await act(async () => input.props.onChange({ target: { value: 'crash' } }))
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-project').length, 1)
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt').length, 1)
    await act(async () => input.props.onChange({ target: { value: '' } }))
    await act(async () => rowBtn(r, '/p/zeta', 'Pin project').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === 'Unpin project').length, 0)
    assert.ok(host.calls.some((c) => c[0] === 'notify' && /Pin failed: not a known/.test(c[1].message)))
  } finally { await act(async () => r.unmount()) }
})

test('Projects pane: filtering expands rows without polling git status for each project', async () => {
  const b = treeBackend()
  const r = await mount(ProjectsPane, b)
  try {
    const before = b.calls.filter(([p]) => p.startsWith('/worktrees/status')).length
    const input = r.root.find((n) => n.type === 'input' && n.props['aria-label'] === 'Filter projects')
    await act(async () => input.props.onChange({ target: { value: 'main' } }))
    await flush(10)
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-project').length, 3)
    const after = b.calls.filter(([p]) => p.startsWith('/worktrees/status'))
    assert.equal(after.length, before)  // only the user-opened project ever asked
  } finally { await act(async () => r.unmount()) }
})

test('Projects pane: a failed pin undoes only itself, a concurrent pin survives', async () => {
  const b = treeBackend()
  let release
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path === '/prefs/pin' && opts.body.path === '/p/alpha') { await new Promise((res) => { release = res }); throw new Error(JSON.stringify({ detail: 'disk full' })) }
    if (path === '/prefs/pin') return { pins: { projects: ['/p/zeta'], worktrees: [] } }
    return base(path, opts)
  }
  const r = await mount(ProjectsPane, b)
  try {
    let first
    await act(async () => { first = rowBtn(r, '/p/alpha', 'Pin project').props.onClick({ stopPropagation() {} }) })
    await act(async () => rowBtn(r, '/p/zeta', 'Pin project').props.onClick({ stopPropagation() {} }))
    await act(async () => { release(); await new Promise((res) => setTimeout(res, 10)) })
    await flush(10)
    const pinned = r.root.findAll((n) => typeof n.type === 'string' && n.props['aria-label'] === 'Unpin project')
    assert.equal(pinned.length, 1)
    assert.equal(pinned[0].parent.parent.props.title, '/p/zeta')
  } finally { await act(async () => r.unmount()) }
})

// ── New session in a folder ──
import { newSessionIn } from '../desktop/plugin.js'

test('newSessionIn retries without seed on the canonical transport', async () => {
  host.calls.length = 0
  let n = 0
  host.requestImpl = async (method, params) => {
    n += 1
    if (params.messages) throw new Error('Canonical gateway does not support explicit session options: messages')
    return { session_id: 'rt2', stored_session_id: 'S2' }
  }
  assert.equal(await newSessionIn({ os: {} }, '/wt', { branch: 'b' }), 'S2')
  assert.equal(n, 2)
  assert.equal(host.calls.filter((c) => c[0] === 'request')[1][2].messages, undefined)
  assert.equal(host.calls.find((c) => c[0] === 'openSession')[1], 'S2')
  host.requestImpl = async () => ({})
})

test('newSessionIn falls back to a drafted new chat when the gateway refuses', async () => {
  host.calls.length = 0
  host.requestImpl = async () => { throw new Error('working directory does not exist: /gone') }
  assert.equal(await newSessionIn({ os: {} }, '/gone', { draft: 'do X' }), null)
  assert.ok(host.calls.some((c) => c[0] === 'notify' && /Could not open a session in \/gone/.test(c[1].message)))
  assert.equal(host.calls.filter((c) => c[0] === 'openSession').length, 0)
  assert.ok(host.calls.some((c) => c[0] === 'newChat'))
  host.requestImpl = async () => ({})
})

test('Projects pane: + on a worktree and on a project open sessions there', async () => {
  const b = treeBackend()
  const r = await mount(ProjectsPane, b)
  host.requestImpl = async () => ({ session_id: 'rt', stored_session_id: 'S9' })
  try {
    host.calls.length = 0
    await act(async () => rowBtn(r, `${REPO}.worktrees/issue-12`, 'New session here').props.onClick({ stopPropagation() {} }))
    await act(async () => rowBtn(r, '/p/alpha', 'New session in project').props.onClick({ stopPropagation() {} }))
    const cwds = host.calls.filter((c) => c[0] === 'request' && c[1] === 'session.create').map((c) => c[2].cwd)
    assert.deepEqual(cwds, [`${REPO}.worktrees/issue-12`, '/p/alpha'])
    assert.equal(host.calls.filter((c) => c[0] === 'openSession').length, 2)
  } finally { host.requestImpl = async () => ({}); await act(async () => r.unmount()) }
})

// ── sessions in the tree + recent ──
const textOf = (node) => (typeof node === 'string' ? node : node.children.map(textOf).join(' '))
const SESS = [
  { id: 'S-a', title: 'Fix the crash', cwd: `${REPO}.worktrees/issue-12`, source: 'desktop', startedAt: 1, activeAt: Date.now() / 1000 - 120, messages: 8, worktree: `${REPO}.worktrees/issue-12`, project: REPO, projectName: 'widget', branch: 'issue-12-crash' },
  { id: 'S-b', title: 'Random question', cwd: '/tmp/x', source: 'telegram', startedAt: 1, activeAt: Date.now() / 1000 - 7200, messages: 2, worktree: null, project: null, projectName: 'x', branch: '' },
]

function sessBackend() {
  const b = treeBackend()
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/projects')) {
      b.calls.push([path, opts])
      const items = TREE.map((p) => ({ ...p, worktrees: p.worktrees.map((w) => ({ ...w, sessions: w.path.endsWith('issue-12') ? 3 : 0 })) }))
      return { items, prefs: { pins: { projects: [], worktrees: [] } } }
    }
    if (path.startsWith('/sessions')) {
      b.calls.push([path, opts])
      return { items: path.includes('worktree=') ? [SESS[0]] : SESS }
    }
    return base(path, opts)
  }
  return b
}

test('worktree rows show session counts and expand into their sessions; click opens the chat', async () => {
  const b = sessBackend()
  const r = await mount(ProjectsPane, b)
  try {
    assert.match(text(r), /" 3"/)
    assert.equal(b.calls.filter(([p]) => p.includes('/sessions?worktree=')).length, 0)  // lazy
    await act(async () => rowBtn(r, `${REPO}.worktrees/issue-12`, 'Show sessions').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.ok(b.calls.some(([p]) => p.startsWith(`/sessions?worktree=${encodeURIComponent(`${REPO}.worktrees/issue-12`)}&limit=5&pins=`)))
    assert.deepEqual(b.ctx.storage.get('wtSessionsOpen'), { [`${REPO}.worktrees/issue-12`]: true })
    const inTree = r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-wt-sessions')
    assert.match(textOf(inTree), /Fix the crash/)
    assert.match(text(r), /Show more \(2\)/)
    host.calls.length = 0
    const row = inTree.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-session')
    await act(async () => row.props.onClick())
    assert.deepEqual(host.calls.find((c) => c[0] === 'openSession'), ['openSession', 'S-a', { intent: 'tab' }])
    // worktrees with no sessions get no chevron
    assert.throws(() => rowBtn(r, REPO, 'Show sessions'))
  } finally { await act(async () => r.unmount()) }
})

test('Recent sessions lists newest chats with their project, collapses, opens on click', async () => {
  const b = sessBackend()
  const r = await mount(ProjectsPane, b)
  try {
    const recent = () => r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-recent')
    const t = textOf(recent())
    assert.match(t, /Fix the crash/); assert.match(t, /widget · issue-12-crash/)
    assert.match(t, /Random question/); assert.match(t, /x \(no project\)/)
    assert.match(t, /2m ago/)
    host.calls.length = 0
    await act(async () => recent().findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-session')[1].props.onClick())
    assert.deepEqual(host.calls.find((c) => c[0] === 'openSession').slice(0, 2), ['openSession', 'S-b'])
    await act(async () => recent().find((n) => typeof n.type === 'string' && n.props['aria-expanded'] === true).props.onClick())
    assert.equal(b.ctx.storage.get('recentOpen'), false)
    assert.doesNotMatch(textOf(recent()), /Fix the crash/)
  } finally { await act(async () => r.unmount()) }
})

// ── v0.6: click-to-expand, worktree paging, session pins, outdated backend ──
import { errMsg, OUTDATED } from '../desktop/plugin.js'

test('a 404 Not Found from the bridge reads as "restart the outdated backend"', () => {
  assert.equal(errMsg(new Error('404: {"detail":"Not Found"}')), OUTDATED)
  assert.equal(errMsg(new Error('403: {"detail":"not a known worktree"}')), 'not a known worktree')
  assert.equal(errMsg(new Error('404: {"detail":"no such run"}')), 'no such run')
  assert.equal(errMsg(new Error('boom')), 'boom')
})

test('clicking a worktree selects it and unfolds its sessions', async () => {
  const b = sessBackend()
  const r = await mount(ProjectsPane, b)
  try {
    const row = () => r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt' && n.props.title === `${REPO}.worktrees/issue-12`)
    assert.equal(row().props['aria-expanded'], false)
    await act(async () => row().props.onClick())
    await flush(10)
    assert.equal(row().props['aria-expanded'], true)
    assert.equal(row().props['data-current'], 'true')
    assert.ok(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-wt-sessions').length === 1)
    await act(async () => row().props.onClick())
    assert.equal(row().props['aria-expanded'], false)
  } finally { await act(async () => r.unmount()) }
})

test('a project shows 10 worktrees, then a more button; the current one is never hidden', async () => {
  const many = Array.from({ length: 23 }, (_, i) => W(`${REPO}.worktrees/w${String(i).padStart(2, '0')}`, `b${i}`, `2026-11-${String(28 - i).padStart(2, '0')}T00:00:00Z`))
  const b = sessBackend()
  const base = b.ctx.rest
  const cur = `${REPO}.worktrees/w20`
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/projects')) return { items: [{ path: REPO, name: 'widget', updatedAt: 'z', worktrees: [W(REPO, 'main', '2026-12-01T00:00:00Z', true), ...many] }], prefs: { pins: { projects: [], worktrees: [], sessions: [] } } }
    if (path.startsWith('/repos')) return { current: cur, repos: [{ path: cur, name: 'w20' }], readOnly: false }
    return base(path, opts)
  }
  const r = await mount(ProjectsPane, b)
  try {
    const rows = () => r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-tree-wt').map((n) => n.props.title)
    assert.equal(rows().length, 11)  // 10 + the current one past the page
    assert.ok(rows().includes(cur))
    assert.match(text(r), /Show 10 more worktrees \(13 hidden\)/)
    await click(byText(r, 'Show 10 more worktrees'))
    assert.equal(rows().length, 21)
    await click(byText(r, 'more worktrees'))
    assert.equal(rows().length, 24)
    assert.doesNotMatch(text(r), /more worktrees/)
  } finally { await act(async () => r.unmount()) }
})

test('sessions can be pinned: Pinned section in Recent, server + core sidebar both told', async () => {
  const b = sessBackend()
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path === '/prefs/pin') { b.calls.push([path, opts]); return { pins: { projects: [], worktrees: [], sessions: opts.body.pinned ? [opts.body.path] : [] } } }
    if (path.startsWith('/sessions?pinned=true')) { b.calls.push([path, opts]); return { items: [{ ...SESS[1], pinned: true }] } }
    return base(path, opts)
  }
  const r = await mount(ProjectsPane, b)
  try {
    const recent = () => r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-recent')
    host.calls.length = 0
    await act(async () => rowBtn(r, `${SESS[1].title}\n${SESS[1].cwd}\n2 messages · telegram`, 'Pin session').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.deepEqual(b.calls.find(([p]) => p === '/prefs/pin')[1].body, { kind: 'sessions', path: 'S-b', pinned: true })
    assert.deepEqual(host.calls.find((c) => c[0] === 'sessions.pin'), ['sessions.pin', 'S-b', true])
    const t = textOf(recent())
    assert.ok(t.indexOf('Pinned') < t.indexOf('Random question') && t.indexOf('Random question') < t.indexOf('Fix the crash'), t)
    assert.equal(recent().findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-session').length, 2)  // not listed twice
    await act(async () => rowBtn(r, `${SESS[1].title}\n${SESS[1].cwd}\n2 messages · telegram`, 'Unpin session').props.onClick({ stopPropagation() {} }))
    await flush(10)
    assert.doesNotMatch(textOf(recent()), /Pinned/)
  } finally { await act(async () => r.unmount()) }
})

// ── Explorer ──
import { folderRef } from '../desktop/plugin.js'

function fsBackend({ readOnly = false } = {}) {
  const b = backend({ readOnly })
  const base = b.ctx.rest
  const tree = {
    '': [{ name: 'src', path: 'src', dir: true, ignored: false }, { name: 'build', path: 'build', dir: true, ignored: true }, { name: 'README.md', path: 'README.md', dir: false, ignored: false }],
    src: [{ name: 'app.py', path: 'src/app.py', dir: false, ignored: false }],
  }
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/fs/list')) { b.calls.push([path, opts]); const rel = new URLSearchParams(path.split('?')[1]).get('path'); return { path: rel, entries: tree[rel] || [], truncated: false } }
    if (path.startsWith('/fs/vscode')) { b.calls.push([path, opts]); return { link: 'vscode://vscode-remote/ssh-remote+box/x', url: 'https://vscode.dev/redirect?url=vscode%3A' } }
    if (path === '/fs/create') { b.calls.push([path, opts]); const { parent, name, folder } = opts.body; const rel = parent ? `${parent}/${name}` : name; (tree[parent] ||= []).push({ name, path: rel, dir: folder, ignored: false }); return { path: rel, dir: folder } }
    if (path === '/fs/rename') { b.calls.push([path, opts]); return { path: 'src/main.py' } }
    if (path === '/fs/trash') { b.calls.push([path, opts]); return { path: opts.body.path, trashed: '/t' } }
    if (path.startsWith('/files/preview')) return { path: 'README.md', abs: `${REPO}/README.md`, size: 5, binary: false, text: 'hello', truncated: false }
    return base(path, opts)
  }
  return b
}
const fsRow = (r, rel) => r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-fs-row' && n.props['data-path'] === rel)
// the context menu that belongs to a row is the sibling content of its trigger
const menuItem = (r, rel, label) => {
  const menu = r.root.findAll((n) => n.props['data-c'] === 'CtxMenu' && typeof n.type === 'string').find((m) => m.findAll((x) => typeof x.type === 'string' && x.props['data-path'] === rel && x.props['data-testid'] === 'wb-fs-row').length && !m.findAll((x) => x.props['data-c'] === 'CtxMenu' && x !== m && typeof x.type === 'string').some((inner) => inner.findAll((y) => typeof y.type === 'string' && y.props['data-path'] === rel).length))
  return menu.find((x) => typeof x.type === 'string' && x.props['data-menu'] === label)
}
const rootItem = (r, label) => r.root.find((n) => n.props['data-c'] === 'CtxMenu' && typeof n.type === 'string' && n.find((x) => x.props['data-testid'] === 'wb-fs-tree'))
  .findAll((x) => typeof x.type === 'string' && x.props['data-menu'] === label).at(-1)

test('Explorer: folders first from the server, click expands lazily, ignored dimmed, file click previews', async () => {
  const b = fsBackend()
  const r = await mount(FindPane, b)
  try {
    assert.ok(fsRow(r, 'src') && fsRow(r, 'README.md'))
    assert.equal(fsRow(r, 'build').props.style.opacity, 0.55)
    assert.equal(b.calls.filter(([p]) => p.includes('path=src')).length, 0)
    await act(async () => fsRow(r, 'src').props.onClick())
    await flush(10)
    assert.ok(fsRow(r, 'src/app.py'))
    assert.deepEqual(b.ctx.storage.get(`open:${REPO}`), { src: true })
    await act(async () => fsRow(r, 'README.md').props.onClick())
    await flush(10)
    assert.match(text(r), /hello/)
  } finally { await act(async () => r.unmount()) }
})

test('Explorer: right-click New file / New folder / Rename / Move to trash', async () => {
  const b = fsBackend()
  const r = await mount(FindPane, b)
  try {
    await act(async () => menuItem(r, 'src', 'New file…').props.onClick())
    const input = () => r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-inline-name')
    await act(async () => input().props.onChange({ target: { value: 'util.py' } }))
    await act(async () => input().props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    await flush(10)
    assert.deepEqual(b.calls.find(([p]) => p === '/fs/create')[1].body, { repo: REPO, confirm: true, parent: 'src', name: 'util.py', folder: false })
    assert.ok(fsRow(r, 'src/util.py'))

    await act(async () => rootItem(r, 'New folder…').props.onClick())
    await act(async () => input().props.onChange({ target: { value: 'docs' } }))
    await act(async () => input().props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    await flush(10)
    assert.deepEqual(b.calls.filter(([p]) => p === '/fs/create')[1][1].body, { repo: REPO, confirm: true, parent: '', name: 'docs', folder: true })

    await act(async () => menuItem(r, 'src/app.py', 'Rename…').props.onClick())
    assert.equal(input().props.value, 'app.py')
    await act(async () => input().props.onChange({ target: { value: 'main.py' } }))
    await act(async () => input().props.onKeyDown({ key: 'Enter', preventDefault() {} }))
    await flush(10)
    assert.deepEqual(b.calls.find(([p]) => p === '/fs/rename')[1].body, { repo: REPO, confirm: true, path: 'src/app.py', name: 'main.py' })

    await act(async () => menuItem(r, 'README.md', 'Move to trash').props.onClick())
    assert.match(text(r), /Move README.md to the trash\?/)
    await click(byAttr(r, 'data-confirm', 'yes'))
    await flush(10)
    assert.deepEqual(b.calls.find(([p]) => p === '/fs/trash')[1].body, { repo: REPO, confirm: true, path: 'README.md' })
    assert.ok(host.calls.some((c) => c[0] === 'notify' && /Moved README.md to the trash/.test(c[1].message)))
  } finally { await act(async () => r.unmount()) }
})

test('Explorer: Escape cancels inline naming without a request', async () => {
  const b = fsBackend()
  const r = await mount(FindPane, b)
  try {
    await act(async () => rootItem(r, 'New file…').props.onClick())
    const input = r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-inline-name')
    await act(async () => input.props.onKeyDown({ key: 'Escape', preventDefault() {} }))
    assert.equal(b.calls.filter(([p]) => p === '/fs/create').length, 0)
    assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-inline-name').length, 0)
  } finally { await act(async () => r.unmount()) }
})

test('Explorer: Open in VS Code via https redirect, terminal hands over cd, cite folder, copy paths', async () => {
  const b = fsBackend()
  const opened = []
  const copied = []
  b.ctx.os.openExternal = async (u) => { opened.push(u); return true }
  b.ctx.os.writeClipboard = async (t) => { copied.push(t); return true }
  const r = await mount(FindPane, b)
  try {
    host.calls.length = 0
    await act(async () => menuItem(r, 'src', 'Open in VS Code').props.onClick())
    await flush(10)
    assert.ok(b.calls.some(([p]) => p === `/fs/vscode?repo=${encodeURIComponent(REPO)}&path=src`))
    assert.deepEqual(opened, ['https://vscode.dev/redirect?url=vscode%3A'])
    await act(async () => menuItem(r, 'README.md', 'Open in terminal').props.onClick())
    assert.equal(copied.at(-1), `cd '${REPO}'`)  // a file opens its folder
    assert.ok(host.calls.some((c) => c[0] === 'revealPane' && c[1] === 'terminal'))
    await act(async () => menuItem(r, 'src', 'Cite in chat').props.onClick())
    assert.deepEqual(host.calls.find((c) => c[0] === 'insertText').slice(1, 3), [null, `@folder:${REPO}/src `])
    await act(async () => menuItem(r, 'README.md', 'Copy relative path').props.onClick())
    assert.equal(copied.at(-1), 'README.md')
    await act(async () => menuItem(r, 'README.md', 'Copy path').props.onClick())
    assert.equal(copied.at(-1), `${REPO}/README.md`)
  } finally { await act(async () => r.unmount()) }
})

test('Explorer: read-only removes every write action', async () => {
  const b = fsBackend({ readOnly: true })
  const r = await mount(FindPane, b)
  try {
    for (const label of ['New file…', 'New folder…', 'Rename…', 'Move to trash'])
      assert.equal(r.root.findAll((n) => typeof n.type === 'string' && n.props['data-menu'] === label).length, 0, label)
    assert.ok(menuItem(r, 'README.md', 'Open in VS Code'))
  } finally { await act(async () => r.unmount()) }
})

test('folderRef quotes when needed', () => {
  assert.equal(folderRef('/a/b'), '@folder:/a/b')
  assert.equal(folderRef('/a/my dir'), '@folder:`/a/my dir`')
})

// ── status bar quick new session ──
import { NewSessionChip, quickNewSession } from '../desktop/plugin.js'

test('register() puts the quick new-session chip in the left status bar with a keybind', () => {
  const regs = []
  plugin.register({ register: (e) => regs.push(e), storage: { get: (k, d) => d, set() {} } })
  const chip = regs.find((r) => r.id === 'new-session')
  assert.equal(chip.area, 'statusBar.left'); assert.equal(typeof chip.render, 'function')
  assert.deepEqual(regs.find((r) => r.id === 'new-session-key').data.defaults, ['mod+alt+n'])
})

test('status chip: click opens a session in the current worktree; right-click lists projects → worktrees', async () => {
  const b = treeBackend()  // current repo = REPO (widget main checkout)
  host.requestImpl = async () => ({ session_id: 'rt', stored_session_id: 'SX' })
  const r = await mount(NewSessionChip, b)
  try {
    const chip = r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === 'wb-new-session-chip')
    assert.equal(chip.props['aria-label'], 'New session in widget')
    host.calls.length = 0
    await act(async () => chip.props.onClick())
    await flush(10)
    assert.equal(host.calls.find((c) => c[0] === 'request' && c[1] === 'session.create')[2].cwd, REPO)
    assert.equal(host.calls.find((c) => c[0] === 'openSession')[1], 'SX')
    // menu: "Here", widget as a submenu of its 3 worktrees, single-worktree projects as direct items
    const menu = (key) => r.root.find((n) => typeof n.type === 'string' && n.props['data-menu'] === key)
    assert.ok(menu(`project:${REPO}`))
    assert.ok(menu(`new:/p/alpha`) && menu(`new:/p/zeta`))
    assert.throws(() => menu('project:/p/alpha'))
    host.calls.length = 0
    await act(async () => menu(`new:${REPO}.worktrees/pr-7`).props.onClick())
    await flush(10)
    assert.equal(host.calls.find((c) => c[0] === 'request' && c[1] === 'session.create')[2].cwd, `${REPO}.worktrees/pr-7`)
    assert.match(text(r), /Here: widget/)
  } finally { host.requestImpl = async () => ({}); await act(async () => r.unmount()) }
})

test('quickNewSession resolves the current repo from the chat folder; without one it explains', async () => {
  const b = treeBackend()
  host.requestImpl = async () => ({ session_id: 'rt', stored_session_id: 'SQ' })
  host.calls.length = 0
  await quickNewSession(b.ctx)
  assert.equal(host.calls.find((c) => c[0] === 'request')[2].cwd, REPO)
  b.ctx.rest = async () => ({ current: null, repos: [], readOnly: false })
  host.calls.length = 0
  await quickNewSession(b.ctx)
  assert.ok(host.calls.some((c) => c[0] === 'notify' && /right-click the \+/.test(c[1].message)))
  host.requestImpl = async () => ({})
})

// ── Settings → Plugins → Workbench (update) ──
import { UpdatePage, UI_VERSION, versionLess } from '../desktop/plugin.js'
import { readFileSync } from 'node:fs'

test('UI_VERSION matches plugin.yaml, and versionLess orders versions numerically', () => {
  const yaml = readFileSync(new URL('../plugin.yaml', import.meta.url), 'utf8')
  assert.equal(UI_VERSION, /^version:\s*(\S+)/m.exec(yaml)[1])
  assert.ok(versionLess('0.9.0', '0.10.0') && !versionLess('0.10.0', '0.9.0') && !versionLess('1.0.0', '1.0.0'))
})

test('register() adds a Settings → Plugins page (registerSettingsPage, or the area on older hosts)', () => {
  const pages = []
  const regs = []
  plugin.register({ register: (e) => regs.push(e), registerSettingsPage: (p) => pages.push(p), storage: { get: (k, d) => d, set() {} } })
  assert.equal(pages[0].title, 'Workbench'); assert.equal(typeof pages[0].render, 'function')
  const regs2 = []
  plugin.register({ register: (e) => regs2.push(e), storage: { get: (k, d) => d, set() {} } })
  assert.equal(regs2.find((r) => r.id === 'settings').area, 'settings.plugins')
})

function aboutBackend(facts) {
  const b = backend()
  const base = b.ctx.rest
  b.ctx.rest = async (path, opts = {}) => {
    if (path.startsWith('/about')) { b.calls.push([path, opts]); return typeof facts === 'function' ? facts(path) : facts }
    return base(path, opts)
  }
  return b
}

test('Update page: shows versions, flags a stale desktop and a pending restart, checks GitHub on demand', async () => {
  const b = aboutBackend((path) => ({ running: '0.7.0', installed: '0.8.0', head: 'abc', remote: 'x', checked: path.includes('check=true'), latest: path.includes('check=true') ? '0.9.0' : '', latestSha: 'def', error: '' }))
  const r = await mount(UpdatePage, b)
  try {
    const t = text(r)
    assert.match(t, new RegExp(`"${UI_VERSION.replace(/\./g, '\\.')}"`))
    assert.match(t, /restart to load 0\.8\.0/)
    assert.match(t, /systemctl --user restart hermes-dashboard\.service/)
    await click(byText(r, 'Check for updates'))
    await flush(10)
    assert.ok(b.calls.some(([p]) => p.startsWith('/about?check=true')))
    assert.match(text(r), /Update server to 0\.9\.0/)
    assert.match(text(r), /Update this desktop to 0\.9\.0/)
  } finally { await act(async () => r.unmount()) }
})

test('Update page: Update server runs plugins.manage update; consent asks, scan block offers force', async () => {
  const b = aboutBackend({ running: UI_VERSION, installed: UI_VERSION, head: 'a', remote: 'x', checked: false, latest: '', latestSha: '', error: '' })
  const r = await mount(UpdatePage, b)
  const answers = [
    { consent_required: true, sha: 'f00', delta_lines: ['+ new hook'] },
    { scan_blocked: true, scan_verdict: 'caution', scan_findings: [{ severity: 'high', file: 'plugin.yaml', line: 25, description: 'exfiltration' }] },
    { ok: true },
  ]
  host.requestImpl = async () => answers.shift()
  try {
    host.calls.length = 0
    await click(r.root.find((n) => typeof n.type === 'string' && n.props['data-testid'] === undefined && n.props['data-c'] === 'Button' && n.children.includes('Update server')))
    await flush(10)
    assert.deepEqual(host.calls.find((c) => c[0] === 'request')[2], { action: 'update', name: 'workbench' })
    assert.match(text(r), /This update changes what Workbench can do/)
    await click(byAttr(r, 'data-confirm', 'yes'))
    await flush(10)
    assert.deepEqual(host.calls.filter((c) => c[0] === 'request')[1][2], { action: 'update', name: 'workbench', accept_capabilities: true })
    assert.match(text(r), /security scan blocked/)
    assert.match(text(r), /HIGH {2}plugin\.yaml:25 {2}exfiltration/)
    await click(byText(r, 'Update anyway'))
    await flush(10)
    assert.deepEqual(host.calls.filter((c) => c[0] === 'request')[2][2], { action: 'update', name: 'workbench', force: true })
    assert.match(text(r), /Server updated/)
  } finally { host.requestImpl = async () => ({}); await act(async () => r.unmount()) }
})

// Test stub of the @hermes/plugin-sdk surface the plugin imports. Components
// render plain DOM-ish elements with data-* hooks so tests can find and click
// them; host records every call it receives.
import { createElement, useSyncExternalStore } from 'react'

export function atom(initial) {
  let value = initial
  const subs = new Set()
  return {
    get: () => value,
    set: (next) => { value = next; for (const f of [...subs]) f(value) },
    listen: (f) => { subs.add(f); return () => subs.delete(f) },
    subscribe: (f) => { subs.add(f); f(value); return () => subs.delete(f) },
  }
}

export function useValue(a) {
  return useSyncExternalStore((cb) => a.listen(cb), () => a.get())
}

export const Button = ({ children, onClick, disabled, variant, ...p }) =>
  createElement('button', { 'data-c': 'Button', 'data-variant': variant, onClick, disabled, 'aria-label': p['aria-label'], 'aria-pressed': p['aria-pressed'] }, children)
export const Codicon = ({ name }) => createElement('i', { 'data-icon': name })
export const StatusDot = ({ tone }) => createElement('span', { 'data-tone': tone })
export const Tip = ({ children }) => children
export const EmptyState = ({ title, description }) => createElement('div', { 'data-c': 'Empty' }, title, description ? ` ${description}` : null)
export const LogView = ({ children, ref }) => createElement('div', { 'data-c': 'LogView', ref }, children)
export const SegmentedControl = ({ options, value, onChange }) =>
  createElement('div', { 'data-c': 'Seg' }, options.map((o) =>
    createElement('button', { key: o.id, 'data-seg': o.id, 'aria-pressed': o.id === value, onClick: () => onChange(o.id) }, o.label)))

export const confirmErrors = []
export const ConfirmDialog = ({ open, title, description, children, onConfirm, onClose, confirmLabel }) =>
  open
    ? createElement('div', { 'data-c': 'Confirm' }, createElement('h2', null, title), createElement('p', null, description), children ?? null,
        createElement('button', { 'data-confirm': 'yes', onClick: async () => {
          try { await onConfirm(); onClose() } catch (e) { confirmErrors.push(e.message) }
        } }, confirmLabel))
    : null

export const host = {
  state: { cwd: atom(''), focusedStoredSessionId: atom(null), focusedSessionProfile: atom('default') },
  calls: [],
  composerOk: true,
  composer: { insertText: async (...args) => { host.calls.push(['insertText', ...args]); return host.composerOk } },
  newChat: () => host.calls.push(['newChat']),
  navigate: (path) => host.calls.push(['navigate', path]),
  sessions: { pin: (id, pinned) => host.calls.push(['sessions.pin', id, pinned]) },
  openSession: async (id, opts) => { host.calls.push(['openSession', id, opts]) },
  requestImpl: async () => ({}),
  request: async (method, params) => { host.calls.push(['request', method, params]); return host.requestImpl(method, params) },
  revealPane: (id) => host.calls.push(['revealPane', id]),
  notify: (n) => host.calls.push(['notify', n]),
}

export const PALETTE_AREA = 'palette'
export const cn = (...v) => v.filter(Boolean).join(' ')
// Context menus render inline in tests (the real ones mount on right-click) so items are findable.
export const ContextMenu = ({ children }) => createElement('div', { 'data-c': 'CtxMenu' }, children)
export const ContextMenuTrigger = ({ children }) => children
export const ContextMenuContent = ({ children }) => createElement('div', { 'data-c': 'CtxContent' }, children)
export const ContextMenuItem = ({ children, onSelect, variant, ...p }) => createElement('button', { 'data-menu': p['data-menu'], 'data-variant': variant, onClick: onSelect }, children)
export const ContextMenuSeparator = () => null
export const ContextMenuSub = ({ children }) => createElement('div', { 'data-c': 'CtxSub' }, children)
export const ContextMenuSubTrigger = ({ children, ...p }) => createElement('div', { 'data-menu': p['data-menu'] }, children)
export const ContextMenuSubContent = ({ children }) => createElement('div', { 'data-c': 'CtxSubContent' }, children)

import { create } from 'zustand'
import type { SessionActivityStatus, SessionActivitySignal, SessionContext } from '../../shared/types'
import type { ClaudeSessionInfo, ClaudeIdentityBadgeOverrides } from '../../shared/claudeBadge'
import { contextPercentOf, type SessionBatonState } from '../../shared/baton'

// dataTransfer type set while a sidebar session row is dragged to reorder, so other
// drop targets (the terminal's file drop) can tell it apart from external drags.
export const SESSION_DRAG_TYPE = 'application/x-forgeterm-session'

export interface Session {
  id: string
  name: string
  command?: string
  running: boolean
  activityStatus: SessionActivityStatus
  info?: SessionContext
  contextPercent?: number
  // Live context from the Claude transcript (wins over a manual `ft context`).
  contextTokens?: number
  contextWindow?: number
  baton?: SessionBatonState
  /** Last `ft send` into this session from elsewhere (shown briefly on the row). */
  remoteInput?: { from: string; at: number }
  conversationId?: string
  // Claude Code peer name (e.g. `forgeterm-96`) while a live Claude runs here.
  peerName?: string
  // Claude identity + current model while a live Claude runs here; kept after the
  // session stops so its row still says what it was.
  claudeInfo?: ClaudeSessionInfo
  // True once a precise activity signal (Claude hook / `ft activity`) has been
  // seen for this session. Disables the PTY-output heuristic so the two never fight.
  hookManaged?: boolean
}

interface SessionStore {
  sessions: Session[]
  activeSessionId: string | null
  // Transient signal: when set, the Sidebar opens inline rename for this session.
  renameRequestId: string | null
  addSession: (session: Omit<Session, 'activityStatus'>) => void
  removeSession: (id: string) => void
  setActive: (id: string) => void
  // Moves a session to `toIndex` in the list (sidebar drag reorder).
  moveSession: (id: string, toIndex: number) => void
  setRunning: (id: string, running: boolean) => void
  renameSession: (id: string, name: string) => void
  setSessionInfo: (id: string, info: SessionContext) => void
  setConversationId: (id: string, conversationId: string) => void
  setPeerNames: (names: Record<string, string>) => void
  // ui-prefs `claudeIdentityBadges`, delivered with every claude-info push.
  identityBadges: ClaudeIdentityBadgeOverrides
  setClaudeInfo: (info: Record<string, ClaudeSessionInfo>, badges: ClaudeIdentityBadgeOverrides) => void
  setContextPercent: (id: string, percent: number) => void
  setBaton: (id: string, baton: SessionBatonState | null) => void
  setRemoteInput: (id: string, input: { from: string; at: number } | null) => void
  setActivityStatus: (id: string, status: SessionActivityStatus) => void
  markSessionWorking: (id: string) => void
  applyActivitySignal: (id: string, signal: SessionActivitySignal, viewing: boolean) => void
  requestRename: (id: string) => void
  clearRenameRequest: () => void
}

export const useSessionStore = create<SessionStore>((set) => ({
  sessions: [],
  activeSessionId: null,
  renameRequestId: null,

  addSession: (session) =>
    set((state) => ({
      sessions: [...state.sessions, { ...session, activityStatus: 'idle' }],
      activeSessionId: state.activeSessionId ?? session.id,
    })),

  removeSession: (id) =>
    set((state) => {
      const idx = state.sessions.findIndex((s) => s.id === id)
      const sessions = state.sessions.filter((s) => s.id !== id)
      let activeSessionId = state.activeSessionId
      if (activeSessionId === id) {
        // Pick adjacent session: prefer next, fall back to previous
        const nextIdx = Math.min(idx, sessions.length - 1)
        activeSessionId = nextIdx >= 0 ? sessions[nextIdx].id : null
      }
      return { sessions, activeSessionId }
    }),

  setActive: (id) =>
    set((state) => ({
      activeSessionId: id,
      // Visiting a session clears the unread/needs-attention dot. A hook-managed
      // session that is actively working keeps its loading indicator (a later
      // 'done'/'attention' signal clears it); heuristic sessions clear on view.
      sessions: state.sessions.map((s) =>
        s.id === id && !(s.hookManaged && s.activityStatus === 'working')
          ? { ...s, activityStatus: 'idle' as const }
          : s,
      ),
    })),

  moveSession: (id, toIndex) =>
    set((state) => {
      const from = state.sessions.findIndex((s) => s.id === id)
      if (from < 0 || from === toIndex) return state
      const sessions = [...state.sessions]
      const [moved] = sessions.splice(from, 1)
      sessions.splice(toIndex, 0, moved)
      return { sessions }
    }),

  setRunning: (id, running) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, running } : s,
      ),
    })),

  renameSession: (id, name) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, name } : s,
      ),
    })),

  setSessionInfo: (id, info) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, info, contextPercent: s.contextTokens != null ? s.contextPercent : (info.contextPercent ?? s.contextPercent) } : s,
      ),
    })),

  setConversationId: (id, conversationId) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, conversationId } : s,
      ),
    })),

  // Replaces every session's peer name from the window's full map; returns the same
  // state when nothing changed so the periodic resend does not re-render.
  setPeerNames: (names) =>
    set((state) => {
      if (!state.sessions.some((s) => s.peerName !== names[s.id])) return state
      return { sessions: state.sessions.map((s) => (s.peerName === names[s.id] ? s : { ...s, peerName: names[s.id] })) }
    }),

  identityBadges: {},

  // Full map for the window. A stopped session keeps its last info; a running one
  // without a live Claude (Claude exited back to the shell) loses it.
  setClaudeInfo: (info, badges) =>
    set((state) => {
      const same = (a?: ClaudeSessionInfo, b?: ClaudeSessionInfo) =>
        a?.identity === b?.identity && a?.model === b?.model &&
        a?.contextTokens === b?.contextTokens && a?.contextWindow === b?.contextWindow
      let changed = false
      const sessions = state.sessions.map((s) => {
        const next = info[s.id] ?? (s.running ? undefined : s.claudeInfo)
        if (same(next, s.claudeInfo)) return s
        changed = true
        // The context meter follows the transcript; a session that loses its live
        // Claude keeps the last reading until a new one arrives.
        const ctx = next?.contextTokens && next.contextWindow
          ? { contextTokens: next.contextTokens, contextWindow: next.contextWindow, contextPercent: contextPercentOf(next.contextTokens, next.contextWindow) }
          : {}
        return { ...s, claudeInfo: next, ...ctx }
      })
      const badgesChanged = JSON.stringify(badges) !== JSON.stringify(state.identityBadges)
      if (!changed && !badgesChanged) return state
      return {
        ...(changed ? { sessions } : {}),
        ...(badgesChanged ? { identityBadges: badges } : {}),
      }
    }),

  // Manual `ft context` reports; ignored once the transcript gives a real count.
  setContextPercent: (id, percent) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id && s.contextTokens == null ? { ...s, contextPercent: percent } : s,
      ),
    })),

  setRemoteInput: (id, input) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, remoteInput: input ?? undefined } : s,
      ),
    })),

  setBaton: (id, baton) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, baton: baton ?? undefined } : s,
      ),
    })),

  setActivityStatus: (id, status) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === id ? { ...s, activityStatus: status } : s,
      ),
    })),

  markSessionWorking: (id) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session || session.activityStatus === 'working') return state
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, activityStatus: 'working' as const } : s,
        ),
      }
    }),

  // Precise activity signal from a Claude hook / `ft activity`. Marks the
  // session hook-managed (disabling the PTY heuristic) and maps the signal to
  // a display status: 'done' clears to idle when you're viewing the session,
  // otherwise becomes 'unread'; 'attention' always becomes 'unread'.
  applyActivitySignal: (id, signal, viewing) =>
    set((state) => {
      const session = state.sessions.find((s) => s.id === id)
      if (!session) return state
      let status: SessionActivityStatus
      switch (signal) {
        case 'working': status = 'working'; break
        case 'done': status = viewing ? 'idle' : 'unread'; break
        case 'attention': status = 'unread'; break
        default: status = 'idle'
      }
      return {
        sessions: state.sessions.map((s) =>
          s.id === id ? { ...s, activityStatus: status, hookManaged: true } : s,
        ),
      }
    }),

  requestRename: (id) => set({ renameRequestId: id }),
  clearRenameRequest: () => set({ renameRequestId: null }),
}))

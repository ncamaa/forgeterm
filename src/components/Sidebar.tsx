import { useState, useRef, useEffect, useCallback } from 'react'
import { useSessionStore, SESSION_DRAG_TYPE, type Session } from '../store/sessionStore'
import type { CliStatus, ClaudeLaunch, SessionTimes } from '../../shared/types'
import { formatShortDateTime } from '../../shared/formatDate'
import { PeerNameBadge } from './PeerNameBadge'
import { ClaudeSessionBadge } from './ClaudeSessionBadge'
import { claudeIdentities, identityShortName } from '../../shared/claudeCli'
import { identityKeyFromCli } from '../../shared/claudeBadge'
import { identityTint, isLightChrome } from '../themes'
import { BATON_SHOW_PERCENT, BATON_HOT_PERCENT, contextLevelColor, formatTokens, type SessionBatonState } from '../../shared/baton'

interface MenuState {
  sessionId: string
  x: number
  y: number
}

interface SidebarProps {
  mode: 'full' | 'compact'
  accentColor: string
  sidebarBackground?: string
  sidebarForeground?: string
  buttonBackground?: string
  width: number
  onWidthChange: (width: number) => void
  onNewSession: () => void
  claudeLaunch: ClaudeLaunch
  // Start a Claude session with the given identity (CLI name).
  onQuickSession: (cliName: string) => void
  onQuickTerminal: () => void
  onDuplicateSession: (name: string, command?: string) => void
  onProjectSettings: () => void
  onThemeEditor: () => void
  onHelp: () => void
  onCli: () => void
  onRemote: () => void
  onInfoPanel: (sessionId: string) => void
  cliStatus: CliStatus
  remoteRunning: boolean
}

export function Sidebar({
  mode,
  accentColor,
  sidebarBackground,
  sidebarForeground,
  buttonBackground,
  width,
  onWidthChange,
  onNewSession,
  claudeLaunch,
  onQuickSession,
  onQuickTerminal,
  onDuplicateSession,
  onProjectSettings,
  onThemeEditor,
  onHelp,
  onCli,
  onRemote,
  onInfoPanel,
  cliStatus,
  remoteRunning,
}: SidebarProps) {
  const { sessions, activeSessionId, setActive, removeSession, renameRequestId, clearRenameRequest, identityBadges } = useSessionStore()
  const [menu, setMenu] = useState<MenuState | null>(null)
  // Started / last interaction of the session whose menu is open, read when it opens.
  const [menuTimes, setMenuTimes] = useState<{ sessionId: string; times: SessionTimes } | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [repoUrl, setRepoUrl] = useState<string | null | undefined>(undefined)
  const [isDragging, setIsDragging] = useState(false)
  // Drag-to-reorder of session rows (native HTML5 DnD, as in ProjectSwitcher). The
  // ref is what the handlers read; the state only drives the dimmed row and drop line.
  // A slot is an insertion index, 0..sessions.length.
  const dragRef = useRef<{ id: string; slot: number } | null>(null)
  const [dragSessionId, setDragSessionId] = useState<string | null>(null)
  const [dropSlot, setDropSlot] = useState(-1)
  const editInputRef = useRef<HTMLInputElement>(null)

  const btnBg = buttonBackground ?? '#1c2d4d'
  const sidebarFg = sidebarForeground ?? '#8faabe'
  // Primary first. With more than one identity the quick row gets one Claude
  // button per identity, each tinted and badged with its short name.
  const identities = claudeIdentities(claudeLaunch)
  const multiIdentity = identities.length > 1

  useEffect(() => {
    if (editingId && editInputRef.current) {
      editInputRef.current.focus()
      editInputRef.current.select()
    }
  }, [editingId])

  // Fetch repo URL once
  useEffect(() => {
    window.forgeterm.getRepoUrl().then(setRepoUrl)
  }, [])

  useEffect(() => {
    if (!menu) return
    const sessionId = menu.sessionId
    let cancelled = false
    window.forgeterm.getSessionTimes(sessionId).then((times) => {
      if (!cancelled) setMenuTimes({ sessionId, times })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [menu?.sessionId])

  useEffect(() => {
    const handleClick = () => setMenu(null)
    window.addEventListener('click', handleClick)
    return () => window.removeEventListener('click', handleClick)
  }, [])

  const handleContextMenu = useCallback((e: React.MouseEvent, sessionId: string) => {
    e.preventDefault()
    setMenu({ sessionId, x: e.clientX, y: e.clientY })
  }, [])

  const openDotsMenu = useCallback((e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setMenu({ sessionId, x: rect.right + 4, y: rect.top })
  }, [])

  const handlePlay = useCallback(async (id: string) => {
    await window.forgeterm.restartSession(id)
    useSessionStore.getState().setRunning(id, true)
  }, [])

  const handleStop = useCallback(async (id: string) => {
    await window.forgeterm.killSession(id)
    useSessionStore.getState().setRunning(id, false)
  }, [])

  const handleDelete = useCallback(async (id: string) => {
    await window.forgeterm.deleteSession(id)
    removeSession(id)
  }, [removeSession])

  // Baton errors (e.g. Claude just started a turn) flash in the row tooltip.
  const [batonError, setBatonError] = useState<{ id: string; message: string } | null>(null)
  const runBaton = useCallback(async (id: string, action: 'start' | 'cancel' | 'force') => {
    setMenu(null)
    const res = action === 'start'
      ? await window.forgeterm.startBaton(id)
      : action === 'force'
        ? await window.forgeterm.forceBatonSuccessor(id)
        : (await window.forgeterm.cancelBaton(id), { ok: true })
    if (!res.ok) {
      setBatonError({ id, message: res.error ?? 'Baton failed' })
      setTimeout(() => setBatonError((e) => (e?.id === id ? null : e)), 5000)
    }
  }, [])

  const handleDuplicate = useCallback((id: string) => {
    const session = sessions.find((s) => s.id === id)
    if (session) {
      onDuplicateSession(session.name + ' (copy)', session.command)
    }
  }, [sessions, onDuplicateSession])

  const startRename = useCallback((id: string) => {
    const session = sessions.find((s) => s.id === id)
    if (session) {
      setEditingId(session.id)
      setEditName(session.name)
    }
    setMenu(null)
  }, [sessions])

  // Cmd+R (from App) requests inline rename of a session.
  useEffect(() => {
    if (renameRequestId) {
      startRename(renameRequestId)
      clearRenameRequest()
    }
  }, [renameRequestId, startRename, clearRenameRequest])

  const commitRename = useCallback(async () => {
    if (editingId && editName.trim()) {
      await window.forgeterm.renameSession(editingId, editName.trim())
      useSessionStore.getState().renameSession(editingId, editName.trim())
    }
    setEditingId(null)
  }, [editingId, editName])

  const compact = mode === 'compact'

  const handleRowDragStart = useCallback((e: React.DragEvent, id: string) => {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData(SESSION_DRAG_TYPE, id)
    dragRef.current = { id, slot: -1 }
    setMenu(null)
    // Dim the row a frame later, once Chromium has snapshotted it as the drag image.
    requestAnimationFrame(() => {
      if (dragRef.current?.id === id) setDragSessionId(id)
    })
  }, [])

  const handleRowDragOver = useCallback((e: React.DragEvent, index: number) => {
    const drag = dragRef.current
    if (!drag) return // a file drag, not a reorder
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    // Upper half of a row drops above it, lower half below it.
    const rect = e.currentTarget.getBoundingClientRect()
    drag.slot = e.clientY < rect.top + rect.height / 2 ? index : index + 1
    setDropSlot(drag.slot)
  }, [])

  const endRowDrag = useCallback(() => {
    dragRef.current = null
    setDragSessionId(null)
    setDropSlot(-1)
  }, [])

  // Drop and dragover are handled on the list too, so the gaps around rows count.
  const handleListDragOver = useCallback((e: React.DragEvent) => {
    if (dragRef.current) e.preventDefault()
  }, [])

  const handleListDragLeave = useCallback((e: React.DragEvent) => {
    // Clear the drop line only when the cursor actually leaves the list, not on
    // every move between rows (those also fire dragleave).
    const drag = dragRef.current
    if (!drag) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (e.clientX > rect.left && e.clientX < rect.right && e.clientY > rect.top && e.clientY < rect.bottom) return
    drag.slot = -1
    setDropSlot(-1)
  }, [])

  const handleListDrop = useCallback((e: React.DragEvent) => {
    const drag = dragRef.current
    if (!drag) return
    e.preventDefault()
    const store = useSessionStore.getState()
    const from = store.sessions.findIndex((s) => s.id === drag.id)
    // Taking the row out shifts every slot below it up by one.
    const to = drag.slot > from ? drag.slot - 1 : drag.slot
    if (from >= 0 && drag.slot >= 0 && to !== from) {
      store.moveSession(drag.id, to)
      window.forgeterm.reorderSessions(useSessionStore.getState().sessions.map((s) => s.id))
    }
    endRowDrag()
  }, [endRowDrag])

  // Slots directly above or below the dragged row would not move it: no line there.
  const dragFrom = dragSessionId ? sessions.findIndex((s) => s.id === dragSessionId) : -1
  const shownSlot = dropSlot >= 0 && dropSlot !== dragFrom && dropSlot !== dragFrom + 1 ? dropSlot : -1

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsDragging(true)
    const startX = e.clientX
    const startWidth = width

    const onMouseMove = (ev: MouseEvent) => {
      const newWidth = Math.max(140, Math.min(500, startWidth + (ev.clientX - startX)))
      onWidthChange(newWidth)
    }
    const onMouseUp = () => {
      setIsDragging(false)
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }, [width, onWidthChange])

  return (
    <div
      className={`sidebar ${compact ? 'sidebar-compact' : ''}${isDragging ? ' sidebar-dragging' : ''}${isLightChrome({ sidebarBackground: sidebarBackground ?? '' }) ? ' sidebar-light' : ''}`}
      style={{
        ...(!compact ? { width, minWidth: width } : {}),
        ...(sidebarBackground ? { background: sidebarBackground } : {}),
        ...(sidebarForeground ? { color: sidebarForeground } : {}),
      }}
    >
      {!compact && <div className="sidebar-header" style={{ color: sidebarFg }}>Sessions</div>}
      <div
        className="sidebar-sessions"
        onDragOver={handleListDragOver}
        onDragLeave={handleListDragLeave}
        onDrop={handleListDrop}
      >
        {sessions.map((session: Session, index: number) => (
          <div
            key={session.id}
            className={`sidebar-session ${session.id === activeSessionId ? 'active' : ''}${session.id === dragSessionId ? ' dragging' : ''}${shownSlot === index ? ' drop-before' : ''}${shownSlot === sessions.length && index === sessions.length - 1 ? ' drop-after' : ''}`}
            style={
              session.id === activeSessionId
                ? { borderLeftColor: accentColor, background: btnBg }
                : undefined
            }
            // Not while renaming, so mouse text selection in the input still works.
            draggable={editingId !== session.id}
            onDragStart={(e) => handleRowDragStart(e, session.id)}
            onDragOver={(e) => handleRowDragOver(e, index)}
            onDragEnd={endRowDrag}
            onClick={() => setActive(session.id)}
            onContextMenu={(e) => handleContextMenu(e, session.id)}
            title={compact ? session.name : undefined}
          >
            {editingId === session.id && !compact ? (
              <input
                ref={editInputRef}
                className="rename-input"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitRename()
                  if (e.key === 'Escape') setEditingId(null)
                }}
                style={{ borderColor: accentColor }}
              />
            ) : (
              <>
                <ContextCircle
                  size={compact ? 14 : 16}
                  percent={session.contextPercent}
                  tokens={session.contextTokens}
                  window={session.contextWindow}
                  running={session.running}
                  accentColor={accentColor}
                  activityStatus={session.activityStatus}
                  baton={session.baton}
                />
                {!compact && (
                  <>
                    {(() => {
                      // Identity + model of the live Claude; a stopped session keeps
                      // what it last ran, or falls back to its command's CLI name.
                      let claude: { identity: string; model?: string; stale: boolean } | null = null
                      if (session.claudeInfo) {
                        claude = { ...session.claudeInfo, stale: !session.running }
                      } else if (!session.running) {
                        const cli = session.command?.trim().split(/\s+/)[0]
                        if (cli && (cli === 'claude' || identities.includes(cli))) {
                          claude = { identity: identityKeyFromCli(cli), stale: true }
                        }
                      }
                      const remote = session.remoteInput
                      const remoteBadge = remote && (
                        <span key={remote.at} className="remote-input-badge" title={`Typed in by ${remote.from} via ft send`}>↪ from {remote.from}</span>
                      )
                      if (!session.peerName && !claude && !remote) {
                        return <span className="session-name">{session.name}</span>
                      }
                      return (
                        <span className="session-name-stack">
                          <span className="session-name">{session.name}</span>
                          <span className="session-name-sub">
                            {claude && (
                              <ClaudeSessionBadge
                                identity={claude.identity}
                                model={claude.model}
                                overrides={identityBadges}
                                stale={claude.stale}
                              />
                            )}
                            {session.peerName && <PeerNameBadge name={session.peerName} />}
                            {remoteBadge}
                          </span>
                        </span>
                      )
                    })()}
                    <button
                      className="session-info-btn"
                      onClick={(e) => {
                        e.stopPropagation()
                        onInfoPanel(session.id)
                      }}
                      title="Session info"
                      style={{ color: accentColor }}
                    >
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                        <circle cx="8" cy="4" r="1.5" />
                        <rect x="6.5" y="7" width="3" height="7" rx="1" />
                      </svg>
                    </button>
                    {(() => {
                      const live = !!session.claudeInfo && session.running
                      const baton = session.baton
                      if (baton?.status === 'stalled') {
                        return (
                          <span className="baton-stalled-actions" onClick={(e) => e.stopPropagation()}>
                            <button
                              className="baton-btn"
                              title="Open successor anyway (uses the handoff file, the clipboard or the newest docs/handoffs file)"
                              aria-label="Open successor anyway"
                              onClick={() => runBaton(session.id, 'force')}
                            >↪</button>
                            <button
                              className="baton-btn"
                              title="Cancel baton"
                              aria-label="Cancel baton"
                              onClick={() => runBaton(session.id, 'cancel')}
                            >✕</button>
                          </span>
                        )
                      }
                      const pct = session.contextPercent ?? 0
                      if (!live || baton || pct < BATON_SHOW_PERCENT) return null
                      const working = session.activityStatus === 'working'
                      const err = batonError?.id === session.id ? batonError.message : null
                      return (
                        <button
                          className={`baton-btn baton-btn-run${pct >= BATON_HOT_PERCENT && !working ? ' hot' : ''}`}
                          disabled={working}
                          onClick={(e) => { e.stopPropagation(); runBaton(session.id, 'start') }}
                          title={err ?? (working
                            ? 'Baton is available once Claude finishes this turn'
                            : `Baton: hand over to a fresh session (context ${pct}%)`)}
                        >🏃</button>
                      )
                    })()}
                    <div className="session-controls">
                      {session.running ? (
                        <button
                          className="session-ctrl-btn"
                          onClick={(e) => { e.stopPropagation(); handleStop(session.id) }}
                          title="Stop"
                        >
                          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <rect x="3" y="3" width="10" height="10" rx="1.5" />
                          </svg>
                        </button>
                      ) : (
                        <button
                          className="session-ctrl-btn accent"
                          onClick={(e) => { e.stopPropagation(); handlePlay(session.id) }}
                          title="Start"
                          style={{ color: accentColor }}
                        >
                          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M4 2.5l10 5.5-10 5.5V2.5z" />
                          </svg>
                        </button>
                      )}
                      <button
                        className="session-ctrl-btn"
                        onClick={(e) => openDotsMenu(e, session.id)}
                        title="More actions"
                      >
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor">
                          <circle cx="8" cy="3" r="1.5" />
                          <circle cx="8" cy="8" r="1.5" />
                          <circle cx="8" cy="13" r="1.5" />
                        </svg>
                      </button>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        ))}
        {!compact && (
          <div className={`sidebar-quick-choices${multiIdentity ? ' multi-identity' : ''}`}>
            {identities.map((cli, i) => {
              const tint = identityTint(accentColor, i)
              return (
                <button
                  key={cli}
                  className="sidebar-quick-choice sidebar-quick-claude"
                  onClick={(e) => { e.stopPropagation(); onQuickSession(cli) }}
                  title={multiIdentity ? `New Claude session as ${cli}` : 'New Claude session'}
                  style={{ borderColor: tint + '55', color: tint }}
                >
                  {/* Starburst = Claude */}
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
                    <path d="M8 1l1.5 4.2L13.7 3l-2.2 4.2L16 8l-4.5 1.5L13.7 13l-4.2-2.2L8 15l-1.5-4.2L2.3 13l2.2-4.2L0 8l4.5-1.5L2.3 3l4.2 2.2z" />
                  </svg>
                  <span className="sidebar-quick-label">Claude</span>
                  {multiIdentity && (
                    <span className="sidebar-identity-badge" style={{ background: tint + '26' }}>
                      {identityShortName(cli)}
                    </span>
                  )}
                </button>
              )
            })}
            <button
              className="sidebar-quick-choice sidebar-quick-terminal"
              onClick={(e) => { e.stopPropagation(); onQuickTerminal() }}
              title="New terminal session"
              style={{ borderColor: accentColor + '55', color: accentColor }}
            >
              {/* Prompt caret = plain shell */}
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
                <path d="M4.5 6.5L7 8.75 4.5 11M8.5 11h3" />
              </svg>
              <span className="sidebar-quick-label">Terminal</span>
            </button>
            {/* Plus = full new-session modal, for a custom name or command. */}
            <button
              className="sidebar-quick-choice sidebar-quick-more"
              onClick={(e) => { e.stopPropagation(); onNewSession() }}
              title="New session with a custom name (Cmd+N)"
              style={{ borderColor: accentColor + '30', color: accentColor }}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
          </div>
        )}
      </div>
      <div className={`sidebar-actions ${compact ? 'sidebar-actions-compact' : ''}`}>
        <button
          className="sidebar-action-btn"
          onClick={onNewSession}
          title="New Session (Cmd+N)"
          style={{ background: btnBg, color: sidebarFg }}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
        <button
          className="sidebar-action-btn"
          onClick={() => window.forgeterm.openDashboard()}
          title="Control Panel - all projects & sessions (Cmd+Shift+D)"
          style={{ background: btnBg, color: sidebarFg }}
        >
          {/* Stacked rows = the board */}
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <rect x="2" y="2.5" width="12" height="11" rx="2" />
            <path d="M2 6h12M6 6v7.5" />
          </svg>
        </button>
        <button
          className="sidebar-action-btn"
          onClick={onProjectSettings}
          title="Project Settings (Cmd+,)"
          style={{ background: btnBg, color: sidebarFg }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
        <button
          className="sidebar-action-btn"
          onClick={onThemeEditor}
          title="Theme Editor (Cmd+Shift+T)"
          style={{ background: btnBg, color: sidebarFg }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2a10 10 0 0 0 0 20 2 2 0 0 0 2-2v-1a2 2 0 0 1 2-2h1a2 2 0 0 0 2-2 10 10 0 0 0-7-13z" />
            <circle cx="8" cy="10" r="1.5" fill="currentColor" />
            <circle cx="12" cy="7" r="1.5" fill="currentColor" />
            <circle cx="16" cy="10" r="1.5" fill="currentColor" />
            <circle cx="9" cy="14" r="1.5" fill="currentColor" />
          </svg>
        </button>
        <button
          className="sidebar-action-btn"
          onClick={onHelp}
          title="Help & Shortcuts (?)"
          style={{ background: btnBg, color: sidebarFg }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </button>
        <button
          className="sidebar-action-btn"
          onClick={onCli}
          title={cliStatus === 'not-setup' ? 'CLI Tool (not installed)' : cliStatus === 'connected' ? 'CLI Tool (connected)' : 'CLI Tool (server error)'}
          style={{ background: btnBg, color: sidebarFg, position: 'relative' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="4 17 10 11 4 5" />
            <line x1="12" y1="19" x2="20" y2="19" />
          </svg>
          <span
            className="cli-status-dot"
            style={{
              background: cliStatus === 'connected' ? '#4ade80' : cliStatus === 'error' ? '#f87171' : '#fb923c',
              boxShadow: `0 0 4px ${cliStatus === 'connected' ? '#4ade8080' : cliStatus === 'error' ? '#f8717180' : '#fb923c80'}`,
            }}
          />
        </button>
        <button
          className="sidebar-action-btn"
          onClick={onRemote}
          title={remoteRunning ? 'Remote Access (active)' : 'Remote Access'}
          style={{ background: btnBg, color: sidebarFg, position: 'relative' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <circle cx="12" cy="12" r="3" />
            <line x1="12" y1="2" x2="12" y2="5" />
            <line x1="12" y1="19" x2="12" y2="22" />
            <line x1="2" y1="12" x2="5" y2="12" />
            <line x1="19" y1="12" x2="22" y2="12" />
          </svg>
          {remoteRunning && (
            <span
              className="cli-status-dot"
              style={{
                background: '#4ade80',
                boxShadow: '0 0 4px #4ade8080',
              }}
            />
          )}
        </button>
      </div>

      {!compact && (
        <div
          className="sidebar-resize-handle"
          onMouseDown={handleResizeStart}
        />
      )}

      {menu && (
        <div
          className="context-menu"
          style={{ top: menu.y, left: menu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          {(() => {
            const times = menuTimes?.sessionId === menu.sessionId ? menuTimes.times : null
            return (
              <div className="context-menu-times">
                <div className="context-menu-time" data-testid="session-started">
                  Started {times?.startedAt ? formatShortDateTime(times.startedAt) : '…'}
                </div>
                <div className="context-menu-time" data-testid="session-last-interaction">
                  Last interaction {times ? (times.lastInteractionAt ? formatShortDateTime(times.lastInteractionAt) : 'none yet') : '…'}
                </div>
              </div>
            )
          })()}
          <div className="context-menu-divider" />
          <div className="context-menu-item" onClick={() => {
            const id = menu.sessionId
            setMenu(null)
            handlePlay(id)
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M4 2.5l10 5.5-10 5.5V2.5z" /></svg>
            Restart
          </div>
          <div className="context-menu-item" onClick={() => {
            const id = menu.sessionId
            setMenu(null)
            handleStop(id)
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="10" height="10" rx="1.5" /></svg>
            Kill
          </div>
          <div className="context-menu-item" onClick={() => {
            const id = menu.sessionId
            setMenu(null)
            handleDuplicate(id)
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="5.5" y="2" width="8.5" height="8.5" rx="1.5" /><path d="M2 5.5v7a1.5 1.5 0 0 0 1.5 1.5h7" /></svg>
            Duplicate
          </div>
          {(() => {
            const s = sessions.find((x) => x.id === menu.sessionId)
            if (!s) return null
            const isClaude = !!s.claudeInfo || /^claude(-\S+)?(\s|$)/.test(s.command?.trim() ?? '')
            if (!isClaude) return null
            if (s.baton?.status === 'running' || s.baton?.status === 'stalled') {
              return (<>
                <div className="context-menu-item" onClick={() => runBaton(s.id, 'force')}>
                  <span className="context-menu-emoji">↪</span>
                  Open successor anyway
                </div>
                <div className="context-menu-item" onClick={() => runBaton(s.id, 'cancel')}>
                  <span className="context-menu-emoji">✕</span>
                  Cancel baton
                </div>
              </>)
            }
            const live = !!s.claudeInfo && s.running
            const working = s.activityStatus === 'working'
            const reason = !live ? 'No live Claude in this session' : working ? 'Claude is mid-turn; Baton is available once it finishes' : null
            return (
              <div
                className={`context-menu-item${reason ? ' disabled' : ''}`}
                title={reason ?? 'Type BATON: Claude writes a handoff, then ForgeTerm opens a fresh session with the NEXT PROMPT'}
                onClick={() => { if (!reason) runBaton(s.id, 'start') }}
              >
                <span className="context-menu-emoji">🏃</span>
                Baton{s.contextPercent != null ? ` (${s.contextPercent}%)` : ''}
              </div>
            )
          })()}
          <div className="context-menu-item" onClick={() => startRename(menu.sessionId)}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M11.5 1.5l3 3L5 14H2v-3L11.5 1.5z" /></svg>
            Rename
          </div>
          <div className="context-menu-item" onClick={() => {
            const id = menu.sessionId
            setMenu(null)
            onInfoPanel(id)
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="4" r="1.5" /><rect x="6.5" y="7" width="3" height="7" rx="1" /></svg>
            Info
          </div>
          {repoUrl && (<>
            <div className="context-menu-divider" />
            <div className="context-menu-item" onClick={() => {
              setMenu(null)
              window.forgeterm.openExternal(repoUrl)
            }}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" /></svg>
              Open Repo
            </div>
          </>)}
          <div className="context-menu-divider" />
          <div className="context-menu-item danger" onClick={() => {
            const id = menu.sessionId
            setMenu(null)
            handleDelete(id)
          }}>
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 3l10 10M13 3L3 13" /></svg>
            Delete
          </div>
        </div>
      )}

    </div>
  )
}

function ContextCircle({ size, percent, tokens, window: contextWindow, running, accentColor, activityStatus, baton }: {
  size: number
  percent?: number
  tokens?: number
  window?: number
  running: boolean
  accentColor: string
  activityStatus: 'idle' | 'working' | 'unread'
  baton?: SessionBatonState
}) {
  // A baton replaces the meter with its state: running, stalled, or just passed.
  if (baton) {
    const glyph = baton.status === 'running' ? '🏃' : baton.status === 'stalled' ? '⚠️' : '✅'
    const title = baton.status === 'running'
      ? `Baton in progress${baton.auto ? ' (auto)' : ''}: waiting for Claude to write the handoff and run ft close`
      : baton.status === 'stalled'
        ? 'Baton stalled: no ft close after 10 minutes'
        : `Baton passed${baton.fromName ? ` from ${baton.fromName}` : ''}`
    return (
      <span
        className={`baton-glyph baton-glyph-${baton.status}`}
        style={{ width: size, height: size, fontSize: size - 3 }}
        title={title}
      >{glyph}</span>
    )
  }

  const hasContext = percent != null && percent > 0
  const pct = hasContext ? Math.min(100, percent) : 0
  // Fill ring inside, activity ring outside, status dot in the middle.
  const r = 6
  const circumference = 2 * Math.PI * r
  const outerR = 8.8
  const outerC = 2 * Math.PI * outerR

  const isWorking = activityStatus === 'working'
  const isUnread = activityStatus === 'unread'
  const dotColor = isWorking ? '#4ade80' : isUnread ? '#f87171' : accentColor
  const fillColor = contextLevelColor(pct)

  const className = `context-circle${isWorking ? ' activity-working' : isUnread ? ' activity-unread' : ''}`
  const state = isWorking ? 'Claude is working' : isUnread ? 'Waiting for you' : running ? 'Idle' : 'Stopped'
  const title = hasContext
    ? `Context: ${tokens ? `${tokens.toLocaleString()} / ${(contextWindow ?? 0).toLocaleString()} tokens (${formatTokens(tokens)} of ${formatTokens(contextWindow ?? 0)}), ` : ''}${pct}%\n${state}`
    : state

  return (
    <svg width={size} height={size} viewBox="0 0 20 20" className={className} style={{ flexShrink: 0 }}>
      <title>{title}</title>
      {/* Track: always drawn so the meter reads as a meter even at 0% */}
      <circle cx="10" cy="10" r={r} fill="none" stroke="currentColor" strokeWidth="2.4" opacity="0.14" />
      {/* Context fill, 0-100%, clockwise from 12 o'clock */}
      {hasContext && (
        <circle
          cx="10" cy="10" r={r}
          fill="none"
          stroke={fillColor}
          strokeWidth="2.4"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - pct / 100)}
          strokeLinecap={pct >= 100 ? 'butt' : 'round'}
          style={{ transform: 'rotate(-90deg)', transformOrigin: '10px 10px', transition: 'stroke-dashoffset 0.6s ease, stroke 0.6s ease' }}
        />
      )}
      {/* Working: a segment spinning on the outer ring, so the fill stays readable */}
      {isWorking && (
        <circle
          className="context-spinner"
          cx="10" cy="10" r={outerR}
          fill="none"
          stroke="#4ade80"
          strokeWidth="1.4"
          strokeDasharray={`${outerC * 0.28} ${outerC * 0.72}`}
          strokeLinecap="round"
        />
      )}
      {/* Center dot: run state + activity */}
      {running ? (
        <circle cx="10" cy="10" r="2.4" fill={dotColor} />
      ) : (
        <circle cx="10" cy="10" r="2.2" fill="none" stroke={dotColor} strokeWidth="1.2" opacity="0.5" />
      )}
    </svg>
  )
}

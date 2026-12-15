import { useState, useEffect, useRef, useCallback, type KeyboardEvent } from 'react'
import type { Session } from '../store/sessionStore'
import type { SearchHitGroup, HistorySearchBatch, TranscriptMatch } from '../../shared/types'
import { formatShortDateTime } from '../../shared/formatDate'
import { searchAllTerminals, getSessionLastOutput } from './TerminalView'

interface GlobalSearchProps {
  sessions: Session[]
  accentColor: string
  projectPath: string
  projectName: string
  /** 'all' searches every open session; a session id scopes to that one (Cmd+F on a Claude session). */
  scope: 'all' | string
  onReveal: (sessionId: string, line: number, col: number, length: number) => void
  /** Make a session of this window active (shared with reopen-from-history). */
  onActivateSession: (sessionId: string) => void
  onClose: () => void
}

const MAX_PER_SESSION = 8

// One result row. `terminal` = this window's shell buffer (reveal-able in place);
// `shell` = another window's shell output; `transcript` = a Claude transcript entry.
interface Row {
  key: string
  kind: 'terminal' | 'shell' | 'transcript'
  preview: string
  col: number
  length: number
  line?: number
  role?: TranscriptMatch['role']
  matchKind?: TranscriptMatch['kind']
  timestamp?: number
}

interface ViewGroup {
  key: string
  source: 'live' | 'history'
  projectPath: string
  projectName: string
  title: string
  isClaude: boolean
  isCurrentWindow: boolean
  sessionId?: string
  conversationId?: string
  transcriptPath?: string
  rows: Row[]
  recency: number
}

interface FlatRow {
  group: ViewGroup
  row: Row
}

interface HistoryProgress {
  scanned: number
  total: number
  done: boolean
  capped?: boolean
}

const ROLE_LABEL: Record<string, string> = {
  text: 'message',
  thinking: 'thinking',
  tool_use: 'tool',
  tool_result: 'output',
}

// Render a one-line preview windowed around the match, with the matched term
// highlighted. `col` is an index into `preview`.
function Snippet({ preview, col, length }: { preview: string; col: number; length: number }) {
  const winStart = Math.max(0, col - 28)
  let before = preview.slice(winStart, col)
  if (winStart === 0) before = before.replace(/^\s+/, '')
  const lead = winStart > 0 ? '…' : ''
  const match = preview.slice(col, col + length)
  const after = preview.slice(col + length, col + length + 160)
  return (
    <span className="global-search-snippet">
      {lead}{before}<mark className="global-search-match">{match}</mark>{after}
    </span>
  )
}

// Full (un-windowed) preview with the match highlighted - shown when a transcript
// row is expanded, since we can't scroll Claude's own viewport to the match.
function FullSnippet({ preview, col, length }: { preview: string; col: number; length: number }) {
  return (
    <span>
      {preview.slice(0, col)}
      <mark className="global-search-match">{preview.slice(col, col + length)}</mark>
      {preview.slice(col + length)}
    </span>
  )
}

function transcriptRows(groupKey: string, matches: TranscriptMatch[]): Row[] {
  return matches.map((m) => ({
    key: `${groupKey}:c:${m.msgIndex}:${m.col}`,
    kind: 'transcript' as const,
    preview: m.preview,
    col: m.col,
    length: m.matchLength,
    role: m.role,
    matchKind: m.kind,
    timestamp: m.timestamp,
  }))
}

function fromHit(g: SearchHitGroup): ViewGroup {
  const rows = g.shellMatches?.length
    ? g.shellMatches.map((m) => ({ key: `${g.key}:s:${m.line}:${m.col}`, kind: 'shell' as const, preview: m.preview, col: m.col, length: m.matchLength, line: m.line }))
    : transcriptRows(g.key, g.matches)
  return {
    key: g.key,
    source: g.source,
    projectPath: g.projectPath,
    projectName: g.projectName,
    title: g.title,
    isClaude: g.isClaude,
    isCurrentWindow: !!g.isCurrentWindow,
    sessionId: g.sessionId,
    conversationId: g.conversationId,
    transcriptPath: g.transcriptPath,
    rows,
    recency: g.recency,
  }
}

let tokenSeq = 0

export function GlobalSearch({ sessions, accentColor, projectPath, projectName, scope, onReveal, onActivateSession, onClose }: GlobalSearchProps) {
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  const [liveGroups, setLiveGroups] = useState<ViewGroup[]>([])
  const [historyMode, setHistoryMode] = useState(false)
  const [historyGroups, setHistoryGroups] = useState<ViewGroup[]>([])
  const [progress, setProgress] = useState<HistoryProgress | null>(null)
  const [selected, setSelected] = useState(0)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  const historyToken = useRef<string | null>(null)

  const scoped = scope !== 'all'
  const scopedSession = scoped ? sessions.find((s) => s.id === scope) : undefined
  const scopedName = scopedSession?.name

  useEffect(() => { inputRef.current?.focus() }, [])

  // Debounce: terminal scan is synchronous, transcript search hits disk in main.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 130)
    return () => clearTimeout(t)
  }, [query])

  // Live results: this window's shells from their xterm buffers, plus (from main)
  // every Claude session in every window and the other windows' shells.
  useEffect(() => {
    if (!debounced) { setLiveGroups([]); return }
    let cancelled = false
    const inScope = new Set((scoped ? sessions.filter((s) => s.id === scope) : sessions).map((s) => s.id))
    const claudeIds = new Set(sessions.filter((s) => s.conversationId).map((s) => s.id))
    const nameOf = new Map(sessions.map((s) => [s.id, s.name]))

    const termGroups: ViewGroup[] = []
    for (const [sessionId, matches] of searchAllTerminals(debounced)) {
      if (!inScope.has(sessionId) || claudeIds.has(sessionId)) continue
      const key = `live:${projectPath}:${sessionId}`
      termGroups.push({
        key, source: 'live', projectPath, projectName, title: nameOf.get(sessionId) ?? 'session',
        isClaude: false, isCurrentWindow: true, sessionId,
        rows: matches.slice(0, MAX_PER_SESSION).map((m) => ({ key: `${key}:t:${m.line}:${m.col}`, kind: 'terminal' as const, preview: m.preview, col: m.col, length: debounced.length, line: m.line })),
        recency: getSessionLastOutput(sessionId),
      })
    }

    const finish = (other: ViewGroup[]) => {
      if (cancelled) return
      setLiveGroups([...termGroups, ...other].sort((a, b) => b.recency - a.recency))
    }

    if (scoped) {
      // Cmd+F on one Claude session: just its transcript.
      if (!scopedSession?.conversationId) { finish([]); return () => { cancelled = true } }
      const key = `live:${projectPath}:${scope}`
      window.forgeterm.searchTranscripts([{ id: key, conversationId: scopedSession.conversationId, projectPath }], debounced, MAX_PER_SESSION)
        .then((results) => finish(results.map((r) => ({
          key, source: 'live' as const, projectPath, projectName, title: scopedSession.name, isClaude: true,
          isCurrentWindow: true, sessionId: scope, conversationId: scopedSession.conversationId,
          rows: transcriptRows(key, r.matches), recency: 0,
        }))))
        .catch(() => finish([]))
    } else {
      window.forgeterm.searchActiveSessions(debounced, MAX_PER_SESSION)
        .then((groups) => finish(groups.map(fromHit)))
        .catch(() => finish([]))
    }
    return () => { cancelled = true }
  }, [debounced, sessions, scope, scoped, scopedSession, projectPath, projectName])

  // Full history: started by the "Search all history" button, re-run for every
  // new query while on, cancelled on query change and when the panel closes.
  useEffect(() => {
    if (scoped || !historyMode || !debounced) {
      setHistoryGroups([])
      setProgress(null)
      return
    }
    const token = `h${Date.now()}-${++tokenSeq}`
    historyToken.current = token
    setHistoryGroups([])
    setProgress({ scanned: 0, total: 0, done: false })
    const unsub = window.forgeterm.onHistorySearchBatch((batch: HistorySearchBatch) => {
      if (batch.token !== token) return
      if (batch.groups.length) setHistoryGroups((prev) => [...prev, ...batch.groups.map(fromHit)].sort((a, b) => b.recency - a.recency))
      setProgress({ scanned: batch.scanned, total: batch.total, done: batch.done, capped: batch.capped })
    })
    window.forgeterm.startHistorySearch(token, debounced, MAX_PER_SESSION)
    return () => {
      unsub()
      window.forgeterm.cancelHistorySearch(token)
      if (historyToken.current === token) historyToken.current = null
    }
  }, [historyMode, debounced, scoped])

  const groups = [...liveGroups, ...historyGroups]
  const flat: FlatRow[] = []
  for (const g of groups) for (const r of g.rows) flat.push({ group: g, row: r })

  useEffect(() => { setSelected((s) => Math.min(s, Math.max(0, flat.length - 1))) }, [flat.length])
  useEffect(() => { setSelected(0) }, [debounced])
  useEffect(() => { selectedRef.current?.scrollIntoView({ block: 'nearest' }) }, [selected])

  const toggleExpanded = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      next.has(key) ? next.delete(key) : next.add(key)
      return next
    })
  }, [])

  const activateRow = useCallback(({ group, row }: FlatRow) => {
    if (group.source === 'live' && group.isCurrentWindow && group.sessionId) {
      if (row.kind === 'terminal' && row.line !== undefined) {
        onReveal(group.sessionId, row.line, row.col, row.length)
        return
      }
      // Claude can't be scrolled to the match: switch to it and expand the row.
      onActivateSession(group.sessionId)
      toggleExpanded(row.key)
      return
    }
    if (group.source === 'live' && group.sessionId) {
      void window.forgeterm.openSearchResult({ source: 'live', projectPath: group.projectPath, sessionId: group.sessionId })
      onClose()
      return
    }
    if (group.conversationId) {
      void window.forgeterm.openSearchResult({
        source: 'history',
        projectPath: group.projectPath,
        conversationId: group.conversationId,
        transcriptPath: group.transcriptPath,
        title: group.title,
      })
      onClose()
    }
  }, [onReveal, onActivateSession, onClose, toggleExpanded])

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelected((s) => Math.min(s + 1, flat.length - 1)); return }
    if (e.key === 'ArrowUp') { e.preventDefault(); setSelected((s) => Math.max(s - 1, 0)); return }
    if (e.key === 'Enter') {
      e.preventDefault()
      const row = flat[selected]
      if (row) activateRow(row)
    }
  }, [flat, selected, activateRow, onClose])

  const renderGroup = (g: ViewGroup, startIdx: number) => (
    <div className="global-search-group" key={g.key} data-group-source={g.source}>
      <div className="global-search-group-header">
        <span className="global-search-group-project" title={g.projectPath}>{g.projectName}</span>
        <span className="global-search-group-name" title={g.title}>{g.title}</span>
        {g.source === 'live' && !g.isCurrentWindow && <span className="global-search-group-tag other-window">other window</span>}
        {g.source === 'history' && <span className="global-search-group-tag history">closed</span>}
        <span className="global-search-group-count">{g.rows.length}{g.rows.length >= MAX_PER_SESSION ? '+' : ''} match{g.rows.length === 1 ? '' : 'es'}</span>
      </div>
      {g.rows.map((r, j) => {
        const idx = startIdx + j
        const isSel = idx === selected
        const isExpanded = r.kind === 'transcript' && expanded.has(r.key)
        return (
          <button
            key={r.key}
            ref={isSel ? selectedRef : undefined}
            className={`global-search-result${isSel ? ' selected' : ''}${r.kind === 'transcript' ? ' transcript' : ''}`}
            style={isSel ? { borderColor: accentColor } : undefined}
            onClick={() => activateRow({ group: g, row: r })}
            onMouseEnter={() => setSelected(idx)}
          >
            <span className="global-search-row-meta">
              {r.kind === 'transcript' && (
                <span className={`global-search-roletag role-${r.role} kind-${r.matchKind}`}>
                  {r.role === 'user' ? 'you' : ROLE_LABEL[r.matchKind ?? ''] ?? 'claude'}
                </span>
              )}
              {r.timestamp ? <span className="global-search-row-time">{formatShortDateTime(r.timestamp)}</span> : null}
            </span>
            {isExpanded
              ? <span className="global-search-snippet expanded"><FullSnippet preview={r.preview} col={r.col} length={r.length} /></span>
              : <Snippet preview={r.preview} col={r.col} length={r.length} />}
          </button>
        )
      })}
    </div>
  )

  let offset = 0
  const liveRendered = liveGroups.map((g) => { const el = renderGroup(g, offset); offset += g.rows.length; return el })
  const historyRendered = historyGroups.map((g) => { const el = renderGroup(g, offset); offset += g.rows.length; return el })

  const historyStatus = progress
    ? progress.done
      ? `${historyGroups.length} closed conversation${historyGroups.length === 1 ? '' : 's'}${progress.capped ? ' (first results only, refine the search for more)' : ''}, ${progress.scanned} of ${progress.total} transcripts searched`
      : `Searching history… ${progress.scanned}${progress.total ? ` of ${progress.total}` : ''} transcripts`
    : ''

  return (
    <div className="global-search-overlay" onClick={onClose}>
      <div className="global-search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="global-search-input-row">
          <svg className="global-search-icon" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="7" cy="7" r="4.5" />
            <line x1="10.5" y1="10.5" x2="14" y2="14" />
          </svg>
          <input
            ref={inputRef}
            className="global-search-input"
            type="text"
            placeholder={scopedName ? `Search “${scopedName}”…` : historyMode ? 'Search open sessions and all Claude history…' : 'Search open sessions in every window…'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <kbd className="global-search-kbd">esc</kbd>
        </div>

        <div className="global-search-results">
          {!debounced && (
            <div className="global-search-empty">
              {scopedName
                ? `Search the full conversation of “${scopedName}”.`
                : historyMode
                  ? 'Searching every open session plus every Claude conversation on this Mac.'
                  : 'Search every open session in every window: full Claude history, plus shell scrollback.'}
            </div>
          )}
          {debounced && liveGroups.length === 0 && !historyMode && (
            <div className="global-search-empty">No matches in open sessions for &ldquo;{debounced}&rdquo;.</div>
          )}
          {liveRendered}
          {historyMode && debounced && (
            <div className="global-search-section-header">
              <span>All history</span>
              <span className="global-search-section-status">{historyStatus}</span>
            </div>
          )}
          {historyRendered}
          {historyMode && debounced && progress?.done && historyGroups.length === 0 && (
            <div className="global-search-empty">No closed conversations match &ldquo;{debounced}&rdquo;.</div>
          )}
        </div>

        {!scoped && (
          <div className="global-search-footer">
            <span className="global-search-footer-scope">
              {historyMode ? 'Open sessions + all Claude history' : 'Open sessions only'}
            </span>
            <button
              className={`global-search-history-btn${historyMode ? ' active' : ''}`}
              style={historyMode ? undefined : { background: accentColor }}
              onClick={() => { setHistoryMode((v) => !v); inputRef.current?.focus() }}
              title="Also search every Claude conversation on this Mac, including closed ones and other identities"
            >
              {historyMode ? 'Open sessions only' : 'Search all history'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

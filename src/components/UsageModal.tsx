import { useCallback, useEffect, useRef, useState } from 'react'
import { formatDuration, type ClaudeIdentityUsage, type ClaudeUsageBucket } from '../../shared/claudeUsage'

interface UsageModalProps {
  accentColor: string
  onClose: () => void
}

const AUTO_REFRESH_MS = 5 * 60 * 1000

function barColor(percent: number, accent: string): string {
  if (percent >= 90) return '#ef4444'
  if (percent >= 75) return '#f59e0b'
  return accent
}

function resetText(b: ClaudeUsageBucket, now: number, weekly: boolean): string {
  if (!b.resetsAt) return 'not started'
  const raw = new Date(b.resetsAt).getTime()
  if (Number.isNaN(raw)) return ''
  // The server stamps 21:59:59.7 one call and 22:00:00.3 the next; round to the minute.
  const t = new Date(Math.round(raw / 60000) * 60000)
  const time = t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const inText = formatDuration(t.getTime() - now)
  if (weekly) {
    const day = t.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
    return `resets ${day} ${time} (in ${inText})`
  }
  return `resets in ${inText} (${time})`
}

function UsageBar({ bucket, accent, now, weekly }: { bucket: ClaudeUsageBucket; accent: string; now: number; weekly: boolean }) {
  const pct = Math.min(100, Math.max(0, bucket.percent))
  const shown = pct < 10 && pct % 1 !== 0 ? pct.toFixed(1) : Math.round(pct).toString()
  return (
    <div className="usage-row">
      <div className="usage-row-head">
        <span className="usage-row-label">{bucket.label}</span>
        <span className="usage-row-pct">{shown}% used</span>
      </div>
      <div className="usage-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="usage-bar-fill" style={{ width: `${pct}%`, background: barColor(pct, accent) }} />
      </div>
      <div className="usage-row-reset">{resetText(bucket, now, weekly)}</div>
    </div>
  )
}

function IdentityCard({ u, accent, now }: { u: ClaudeIdentityUsage; accent: string; now: number }) {
  const sub = [u.email, u.plan].filter(Boolean).join(' - ')
  return (
    <div className={`usage-card usage-card-${u.status}`}>
      <div className="usage-card-head">
        <span className="usage-chip" style={{ background: u.badge.color, color: u.badge.textColor }}>{u.badge.label}</span>
        {sub && <span className="usage-card-sub" title={u.organization || undefined}>{sub}</span>}
      </div>
      {u.status === 'ok' ? (
        <>
          {u.session && <UsageBar bucket={u.session} accent={accent} now={now} weekly={false} />}
          {u.weekly && <UsageBar bucket={u.weekly} accent={accent} now={now} weekly />}
          {u.scoped.map((b) => <UsageBar key={b.label} bucket={b} accent={accent} now={now} weekly />)}
          {!u.session && !u.weekly && u.scoped.length === 0 && (
            <div className="usage-card-msg">No limits reported for this plan</div>
          )}
        </>
      ) : (
        <div className="usage-card-msg">{u.message}</div>
      )}
      <div className="usage-card-foot">
        {u.configDir.replace(/^\/Users\/[^/]+/, '~')} - updated {new Date(u.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
      </div>
    </div>
  )
}

export function UsageModal({ accentColor, onClose }: UsageModalProps) {
  const [data, setData] = useState<ClaudeIdentityUsage[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())
  const modalRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setData(await window.forgeterm.getClaudeUsage())
    } catch {
      setError('Could not load usage')
    } finally {
      setLoading(false)
      setNow(Date.now())
    }
  }, [])

  useEffect(() => {
    refresh()
    const auto = setInterval(refresh, AUTO_REFRESH_MS)
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => { clearInterval(auto); clearInterval(tick) }
  }, [refresh])

  // Opened from the View menu, focus is still in the terminal, whose xterm
  // swallows Escape (and would send it to Claude). Take focus; give it back on close.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    modalRef.current?.focus()
    return () => { prev?.focus?.() }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-overlay usage-overlay" onClick={onClose}>
      <div className="modal usage-modal" ref={modalRef} tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="usage-header">
          <h3>Claude usage</h3>
          <span className="usage-header-hint">Plan limits per identity, as Claude Code's /usage shows them</span>
        </div>
        <div className="usage-body">
          {error && <div className="usage-card-msg">{error}</div>}
          {!data && !error && <div className="usage-card-msg">Loading...</div>}
          {data?.map((u) => <IdentityCard key={u.configDir} u={u} accent={accentColor} now={now} />)}
        </div>
        <div className="usage-footer">
          <button type="button" className="btn-cancel" onClick={refresh} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          <button type="button" className="btn-create" style={{ backgroundColor: accentColor }} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}

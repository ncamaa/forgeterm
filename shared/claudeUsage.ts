// View > Usage: plan limits per Claude Code identity (config dir), the same
// numbers Claude Code's own `/usage` shows. Fetched in main, never carries a token.

export interface ClaudeUsageBucket {
  /** Row label, e.g. "Current session" or "Current week (Fable)". */
  label: string
  /** 0-100, percent of the limit used. */
  percent: number
  /** ISO time the window resets; null when the window has not started. */
  resetsAt: string | null
  /** Server marks the limit that currently binds. */
  active?: boolean
}

export type ClaudeUsageStatus =
  | 'ok'
  /** No credentials item for this config dir. */
  | 'not-signed-in'
  /** Keychain read failed or timed out (e.g. would prompt). */
  | 'no-access'
  /** Access token past expiresAt, or the endpoint answered 401. */
  | 'expired'
  | 'error'

export interface ClaudeIdentityUsage {
  /** Identity key: "default" for ~/.claude, "<name>" for ~/.claude-<name>. */
  identity: string
  configDir: string
  badge: { label: string; color: string; textColor: string }
  status: ClaudeUsageStatus
  /** Human text for non-ok states. Never contains a token. */
  message?: string
  email?: string
  organization?: string
  /** e.g. "Max 20x", "Team". */
  plan?: string
  /** 5-hour session window. */
  session?: ClaudeUsageBucket
  /** Weekly, all models. */
  weekly?: ClaudeUsageBucket
  /** Per-model (or other scoped) weekly buckets. */
  scoped: ClaudeUsageBucket[]
  fetchedAt: number
}

/** Response of the oauth usage endpoint, only the fields we read. */
interface RawWindow {
  utilization?: number | null
  utilization_precise?: number | null
  resets_at?: string | null
}
interface RawLimit {
  kind?: string
  percent?: number | null
  percent_precise?: number | null
  resets_at?: string | null
  is_active?: boolean
  scope?: { model?: { display_name?: string | null } | null; surface?: unknown } | null
}
export interface RawUsageResponse {
  five_hour?: RawWindow | null
  seven_day?: RawWindow | null
  seven_day_opus?: RawWindow | null
  seven_day_sonnet?: RawWindow | null
  limits?: RawLimit[] | null
}

const num = (...xs: Array<number | null | undefined>) => {
  for (const x of xs) if (typeof x === 'number' && Number.isFinite(x)) return Math.max(0, x)
  return 0
}

/**
 * Turns the endpoint answer into rows. Prefers the `limits` list (what current
 * Claude Code renders); falls back to the older five_hour / seven_day fields.
 */
export function normalizeUsage(raw: RawUsageResponse): Pick<ClaudeIdentityUsage, 'session' | 'weekly' | 'scoped'> {
  const scoped: ClaudeUsageBucket[] = []
  let session: ClaudeUsageBucket | undefined
  let weekly: ClaudeUsageBucket | undefined

  if (Array.isArray(raw.limits) && raw.limits.length > 0) {
    for (const l of raw.limits) {
      const percent = num(l.percent_precise, l.percent)
      const resetsAt = l.resets_at ?? null
      const active = !!l.is_active
      if (l.kind === 'session') session = { label: 'Current session (5h)', percent, resetsAt, active }
      else if (l.kind === 'weekly_all') weekly = { label: 'Current week (all models)', percent, resetsAt, active }
      else {
        const model = l.scope?.model?.display_name
        const label = model ? `Current week (${model})` : (l.kind ?? 'Limit').replace(/_/g, ' ')
        scoped.push({ label, percent, resetsAt, active })
      }
    }
    return { session, weekly, scoped }
  }

  const win = (w: RawWindow | null | undefined, label: string): ClaudeUsageBucket | undefined =>
    w ? { label, percent: num(w.utilization_precise, w.utilization), resetsAt: w.resets_at ?? null } : undefined
  session = win(raw.five_hour, 'Current session (5h)')
  weekly = win(raw.seven_day, 'Current week (all models)')
  const opus = win(raw.seven_day_opus, 'Current week (Opus)')
  const sonnet = win(raw.seven_day_sonnet, 'Current week (Sonnet)')
  if (opus) scoped.push(opus)
  if (sonnet) scoped.push(sonnet)
  return { session, weekly, scoped }
}

/** "2h 14m", "3d 4h", "12m"; "now" when past. */
export function formatDuration(ms: number): string {
  if (ms <= 0) return 'now'
  const mins = Math.round(ms / 60000)
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

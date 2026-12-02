// Baton: hand a long Claude session over to a fresh one. ForgeTerm types
// `BATON` into the session, Claude writes a handoff and a NEXT PROMPT, runs
// `ft close`, and ForgeTerm opens the successor session seeded with that prompt.
// Pure helpers shared by main and renderer live here.

/** Context window assumed when nothing overrides it (ui-prefs `claudeContextWindows`). */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000

/** The Baton button shows from this context %, and pulses from the hot one. */
export const BATON_SHOW_PERCENT = 40
export const BATON_HOT_PERCENT = 70

/** A baton with no `ft close` after this long is flagged as stalled. */
export const BATON_TIMEOUT_MS = 10 * 60 * 1000

/** How long the successor row shows its check mark. */
export const BATON_PASSED_BADGE_MS = 12_000

export const AUTO_BATON_DEFAULT_THRESHOLD = 60
export const AUTO_BATON_DEFAULT_IDLE_MINUTES = 60

/**
 * Baton state of a session, sent from main. `running`: BATON was typed and we
 * wait for `ft close`. `stalled`: no close within BATON_TIMEOUT_MS. `passed`:
 * this session is the successor that was just opened.
 */
export interface SessionBatonState {
  status: 'running' | 'stalled' | 'passed'
  startedAt: number
  /** Started by auto-baton rather than a click. */
  auto?: boolean
  /** For `passed`: the predecessor's name. */
  fromName?: string
}

/** Link from a successor back to the session it continues. */
export interface BatonLink {
  /** Unique id of the baton run that connects the two sessions. */
  runId: string
  name: string
}

/** "Foo" -> "Foo 2", "Foo 2" -> "Foo 3". Only a 1-2 digit trailing number counts, so "PR 2731" becomes "PR 2731 2". */
export function nextBatonTitle(name: string): string {
  const trimmed = name.trim() || 'Claude'
  const m = /^(.*\S)\s+(\d{1,2})$/.exec(trimmed)
  if (m) return `${m[1]} ${Number(m[2]) + 1}`
  return `${trimmed} 2`
}

/** Context % for a token count, rounded, clamped to 0-100. */
export function contextPercentOf(tokens: number, window: number): number {
  if (!(window > 0) || !(tokens > 0)) return 0
  return Math.max(0, Math.min(100, Math.round((tokens / window) * 100)))
}

/** Meter color: grey below 40%, amber from 40%, red from 70%. */
export function contextLevelColor(percent: number): string {
  if (percent >= BATON_HOT_PERCENT) return '#f87171'
  if (percent >= BATON_SHOW_PERCENT) return '#fbbf24'
  return '#9ca3af'
}

/** "412k", "1.2M" for tooltips. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2).replace(/\.?0+$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

/**
 * The text typed into the session to start a baton. `handoffFile` is where
 * Claude must also write the exact NEXT PROMPT, so the handoff does not depend
 * on the clipboard.
 */
export function batonMessage(handoffFile: string): string {
  return `BATON. Also write the exact NEXT PROMPT text (the same text you put on the clipboard) to the file \`${handoffFile}\` before running ft close.`
}

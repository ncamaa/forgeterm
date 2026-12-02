// Searching Claude Code conversations.
//
// Claude Code (v2.1+) renders its TUI in the terminal's *alternate screen
// buffer*, which xterm.js gives no scrollback. So the live terminal buffer only
// ever holds the currently-painted viewport - there is nothing to search for
// anything that scrolled past. The full conversation does live on disk, though:
// Claude writes a JSONL transcript per conversation under
// ~/.claude/projects/<encoded-project-path>/<conversation-id>.jsonl. This module
// locates, parses and searches those files so ForgeTerm can search a Claude
// session's full history (and closed sessions) instead of the empty buffer.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TranscriptMatch, TranscriptSearchTarget } from '../shared/types'

interface Segment {
  role: 'user' | 'assistant'
  kind: 'text' | 'thinking' | 'tool_use' | 'tool_result'
  text: string
  /** Line index within the JSONL file (stable ordering / identity for a match). */
  msgIndex: number
  /** Epoch ms parsed from the entry timestamp, if present. */
  timestamp?: number
}

interface CacheEntry {
  mtimeMs: number
  size: number
  segments: Segment[]
}

// Parsed-segment cache keyed by transcript path. Re-parsed only when the file's
// mtime or size changes, so repeated keystroke searches over a 3MB transcript
// stay cheap (a substring scan over already-extracted segments). Kept as an LRU
// (Map insertion order, re-inserted on use) capped at CACHE_MAX files.
const cache = new Map<string, CacheEntry>()
const CACHE_MAX = 20
// In-flight parses, so a burst of keystroke searches on a live transcript
// shares one read instead of queueing a re-read per keystroke.
const loading = new Map<string, Promise<Segment[]>>()

function claudeProjectsRoot(): string {
  const base = process.env.CLAUDE_CONFIG_DIR && process.env.CLAUDE_CONFIG_DIR.trim()
    ? process.env.CLAUDE_CONFIG_DIR.trim()
    : path.join(os.homedir(), '.claude')
  return path.join(base, 'projects')
}

// Claude derives the project folder name by replacing every non-alphanumeric
// character in the absolute path ('/', '.', spaces, '_', ...) with '-'. We try
// that first (fast path); if the file is missing we fall back to scanning all
// project dirs for the conversation UUID, which is globally unique.
function encodeProjectDir(projectPath: string): string {
  return projectPath.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * Resolve the on-disk transcript path for a conversation across every Claude
 * identity's projects root, or null if not found.
 */
export function resolveTranscriptPath(conversationId: string, projectPath: string): string | null {
  if (!conversationId) return null
  const roots = allProjectsRoots()
  const encoded = encodeProjectDir(projectPath)
  for (const root of roots) {
    const fast = path.join(root, encoded, `${conversationId}.jsonl`)
    if (fs.existsSync(fast)) return fast
  }
  // Fallback: the encoded dir may differ; the UUID is unique so scan for it.
  for (const root of roots) {
    try {
      for (const dir of fs.readdirSync(root)) {
        const candidate = path.join(root, dir, `${conversationId}.jsonl`)
        if (fs.existsSync(candidate)) return candidate
      }
    } catch {
      /* projects root missing */
    }
  }
  return null
}

// Every Claude projects root on this machine: the active config dir first, then
// each ~/.claude-* identity dir. Most identities symlink to ~/.claude/projects,
// so roots are deduped by realpath; ~/.claude-codama/projects is a separate
// directory. Computed once and cached for the life of the process.
let projectsRootsCache: string[] | null = null
function allProjectsRoots(): string[] {
  if (projectsRootsCache) return projectsRootsCache
  const roots = new Set<string>()
  const add = (p: string) => {
    try { roots.add(fs.realpathSync(p)) } catch { /* missing */ }
  }
  add(claudeProjectsRoot())
  try {
    for (const name of fs.readdirSync(os.homedir())) {
      if (name === '.claude' || name.startsWith('.claude-')) add(path.join(os.homedir(), name, 'projects'))
    }
  } catch {
    /* home unreadable */
  }
  projectsRootsCache = [...roots]
  return projectsRootsCache
}

const CONVERSATION_FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i

/**
 * True when `claude --resume <id>` run from `projectPath` can find the
 * conversation, i.e. its transcript exists in that project's folder. Claude only
 * writes the transcript after the first message, so an id captured from a
 * session nobody typed into has no file and cannot be resumed.
 */
export function conversationTranscriptExists(conversationId: string, projectPath: string): boolean {
  const dir = encodeProjectDir(projectPath)
  return allProjectsRoots().some((root) => fs.existsSync(path.join(root, dir, `${conversationId}.jsonl`)))
}

/**
 * Newest top-level conversation transcript for a project (by mtime), skipping
 * `exclude` ids. Subagent transcripts live in nested folders and are never
 * matched. Returns the conversation id, or null when the project has none.
 */
export function findLatestConversationId(projectPath: string, exclude: Set<string>): string | null {
  const dir = encodeProjectDir(projectPath)
  let best: { id: string; mtimeMs: number } | null = null
  for (const root of allProjectsRoots()) {
    let names: string[]
    try { names = fs.readdirSync(path.join(root, dir)) } catch { continue }
    for (const name of names) {
      if (!CONVERSATION_FILE_RE.test(name)) continue
      const id = name.slice(0, -'.jsonl'.length)
      if (exclude.has(id)) continue
      try {
        const st = fs.statSync(path.join(root, dir, name))
        if (st.isFile() && st.size > 0 && (!best || st.mtimeMs > best.mtimeMs)) best = { id, mtimeMs: st.mtimeMs }
      } catch { /* vanished */ }
    }
  }
  return best?.id ?? null
}

// --- Current model of a live session ---
//
// The model a session is using is the `message.model` of its newest assistant
// entry. Polled every few seconds for every live Claude session, so it must stay
// cheap: a stat per call, and only when the file changed, a read of its new tail
// (at most TAIL_SPANS[last] bytes). Transcripts can be many MB.

const pathCache = new Map<string, { path: string | null; at: number }>()
const PATH_RETRY_MS = 60_000

/**
 * Transcript of a live conversation: `<configDir>/projects/<encoded cwd>/<id>.jsonl`,
 * else (at most once a minute per id) a scan of every projects root. Null until
 * Claude writes the file, which happens after the first message.
 */
export function liveTranscriptPath(configDir: string, cwd: string | undefined, conversationId: string): string | null {
  if (cwd) {
    const direct = path.join(configDir, 'projects', encodeProjectDir(cwd), `${conversationId}.jsonl`)
    if (fs.existsSync(direct)) return direct
  }
  const hit = pathCache.get(conversationId)
  if (hit && (hit.path ? fs.existsSync(hit.path) : Date.now() - hit.at < PATH_RETRY_MS)) return hit.path
  const found = resolveTranscriptPath(conversationId, cwd ?? '')
  if (pathCache.size > 500) pathCache.clear()
  pathCache.set(conversationId, { path: found, at: Date.now() })
  return found
}

// Per transcript: the newest assistant model and context size, refreshed only when
// the file's mtime/size change (only the appended bytes are read then).
interface TailStats { model: string | null; contextTokens: number | null }
const statsCache = new Map<string, { mtimeMs: number; size: number } & TailStats>()
const TAIL_SPANS = [64 * 1024, 512 * 1024, 4 * 1024 * 1024]

// Context the reply was generated with: everything sent as input, cached or not.
function usageTokens(usage: any): number | null {
  if (!usage || typeof usage !== 'object') return null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
  const total = n(usage.input_tokens) + n(usage.cache_read_input_tokens) + n(usage.cache_creation_input_tokens)
  return total > 0 ? total : null
}

function lineStats(line: string): TailStats | null {
  if (!line.includes('"assistant"') || !line.includes('"model"')) return null
  try {
    const entry = JSON.parse(line)
    if (entry?.type !== 'assistant' || entry.isSidechain) return null
    const model = entry.message?.model
    // `<synthetic>` marks Claude Code's own placeholder replies (errors, interrupts).
    if (typeof model !== 'string' || !model || model.startsWith('<')) return null
    return { model, contextTokens: usageTokens(entry.message?.usage) }
  } catch {
    return null
  }
}

// Newest assistant stats in bytes [from, size), reading backwards in growing spans.
function tailStats(file: string, size: number, from: number): TailStats | null {
  let fd: number
  try { fd = fs.openSync(file, 'r') } catch { return null }
  try {
    for (const span of TAIL_SPANS) {
      const start = Math.max(from, size - span)
      const len = size - start
      if (len <= 0) return null
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, start)
      const lines = buf.toString('utf-8').split('\n')
      if (start > from) lines.shift() // cut mid-line; at `from` a line starts (Claude appends whole lines)
      for (let i = lines.length - 1; i >= 0; i--) {
        const stats = lineStats(lines[i])
        if (stats) return stats
      }
      if (start === from) return null
    }
    return null
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Model id and context size (input + cache read + cache creation tokens) of the
 * newest assistant reply in a transcript. Cheap to poll: a stat per call.
 */
export function latestTranscriptStats(file: string): TailStats {
  let st: fs.Stats
  try { st = fs.statSync(file) } catch { return { model: null, contextTokens: null } }
  const prev = statsCache.get(file)
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) return prev
  // Appended since last time: only the new bytes can hold a newer reply.
  const grown = prev && st.size > prev.size
  const found = tailStats(file, st.size, grown ? prev.size : 0)
  const next = found ?? (grown ? { model: prev.model, contextTokens: prev.contextTokens } : { model: null, contextTokens: null })
  if (statsCache.size > 200) statsCache.clear()
  const entry = { mtimeMs: st.mtimeMs, size: st.size, ...next }
  statsCache.set(file, entry)
  return entry
}

/** Model id of the newest assistant reply in a transcript, e.g. `claude-opus-5-5`. */
export function latestTranscriptModel(file: string): string | null {
  return latestTranscriptStats(file).model
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function describeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const obj = input as Record<string, unknown>
  // Prefer the most human-meaningful field per tool (command, path, query, ...).
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'prompt', 'url', 'description']) {
    const v = obj[key]
    if (typeof v === 'string' && v) return v
  }
  try {
    return JSON.stringify(obj)
  } catch {
    return ''
  }
}

function extractToolResult(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => (b && typeof b === 'object' && (b as any).type === 'text' ? String((b as any).text ?? '') : ''))
      .filter(Boolean)
      .join(' ')
  }
  return ''
}

function extractSegments(entry: any, msgIndex: number): Segment[] {
  if (!entry || (entry.type !== 'user' && entry.type !== 'assistant')) return []
  const message = entry.message
  if (!message) return []
  const role: 'user' | 'assistant' = message.role === 'assistant' ? 'assistant' : 'user'
  const timestamp = entry.timestamp ? Date.parse(entry.timestamp) || undefined : undefined
  const content = message.content
  const out: Segment[] = []
  const push = (kind: Segment['kind'], raw: string) => {
    const text = collapse(raw)
    if (text) out.push({ role, kind, text, msgIndex, timestamp })
  }

  if (typeof content === 'string') {
    push('text', content)
    return out
  }
  if (!Array.isArray(content)) return out

  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    switch (block.type) {
      case 'text':
        push('text', String(block.text ?? ''))
        break
      case 'thinking':
        push('thinking', String(block.thinking ?? ''))
        break
      case 'tool_use':
        push('tool_use', `${block.name ?? 'tool'}: ${describeToolInput(block.input)}`)
        break
      case 'tool_result':
        push('tool_result', extractToolResult(block.content))
        break
      default:
        break // image and anything else: not searchable text
    }
  }
  return out
}

function loadSegments(filePath: string): Promise<Segment[]> {
  let pending = loading.get(filePath)
  if (!pending) {
    pending = readSegments(filePath).finally(() => loading.delete(filePath))
    loading.set(filePath, pending)
  }
  return pending
}

async function readSegments(filePath: string): Promise<Segment[]> {
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(filePath)
  } catch {
    return []
  }
  const cached = cache.get(filePath)
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    cache.delete(filePath)
    cache.set(filePath, cached)
    return cached.segments
  }
  let segments: Segment[] = []
  try {
    const raw = await fs.promises.readFile(filePath, 'utf-8')
    const lines = raw.split('\n')
    segments = []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line) continue
      let entry: any
      try {
        entry = JSON.parse(line)
      } catch {
        continue // partial last line during a live write, or non-JSON
      }
      const segs = extractSegments(entry, i)
      if (segs.length) segments.push(...segs)
    }
  } catch {
    segments = []
  }
  cache.delete(filePath)
  cache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, segments })
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!)
  return segments
}

// Build a short, single-line preview windowed around the match so the IPC payload
// stays small; `col` is the match offset within the returned preview.
function makePreview(text: string, idx: number, needleLen: number): { preview: string; col: number } {
  const PAD_BEFORE = 60
  const PAD_AFTER = 340
  const start = Math.max(0, idx - PAD_BEFORE)
  const preview = text.slice(start, idx + needleLen + PAD_AFTER)
  return { preview, col: idx - start }
}

function toMatch(seg: Segment, idx: number, length: number): TranscriptMatch {
  const { preview, col } = makePreview(seg.text, idx, length)
  return {
    role: seg.role,
    kind: seg.kind,
    preview,
    col,
    matchLength: length,
    msgIndex: seg.msgIndex,
    timestamp: seg.timestamp,
  }
}

/** Phrase pass: segments containing the whole query as a substring. */
function scanPhrase(segments: Segment[], phrase: string, limit: number): TranscriptMatch[] {
  const matches: TranscriptMatch[] = []
  // Scan newest-first so that, when capped, the kept matches are the most recent.
  for (let i = segments.length - 1; i >= 0 && matches.length < limit; i--) {
    const seg = segments[i]
    const idx = seg.text.toLowerCase().indexOf(phrase)
    if (idx !== -1) matches.push(toMatch(seg, idx, phrase.length))
  }
  return matches
}

// How many candidate segments a term pass collects before it stops adding more
// (it keeps scanning only to confirm every term appears somewhere).
const TERM_CANDIDATE_CAP = 60

/**
 * Term pass (AND semantics): the conversation matches only if EVERY term appears
 * somewhere in it - not necessarily in the same message. Returns null when some
 * term is missing, so the caller can drop the conversation entirely. Segments
 * hitting the most distinct terms are returned first, recency breaking ties.
 */
function scanTerms(segments: Segment[], terms: string[], limit: number): TranscriptMatch[] | null {
  const seen = new Set<string>()
  const scored: { match: TranscriptMatch; hits: number; order: number }[] = []
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]
    const lower = seg.text.toLowerCase()
    let first = -1
    let firstLen = 0
    let hits = 0
    for (const term of terms) {
      const idx = lower.indexOf(term)
      if (idx === -1) continue
      hits++
      seen.add(term)
      if (first === -1 || idx < first) { first = idx; firstLen = term.length }
    }
    if (hits > 0 && scored.length < TERM_CANDIDATE_CAP) {
      scored.push({ match: toMatch(seg, first, firstLen), hits, order: scored.length })
    }
    // Nothing left to learn: every term is confirmed and we have enough previews.
    if (seen.size === terms.length && scored.length >= TERM_CANDIDATE_CAP) break
  }
  if (seen.size < terms.length) return null
  scored.sort((a, b) => b.hits - a.hits || a.order - b.order)
  return scored.slice(0, limit).map((s) => s.match)
}

/**
 * Search the on-disk transcript of each target conversation for `query`
 * (case-insensitive). A multi-word query is first tried as an exact phrase; if
 * that finds nothing, it falls back to requiring every term somewhere in the
 * conversation. Returns one entry per target that has any match, preserving
 * target order. Targets whose transcript can't be found are skipped.
 */
export async function searchTranscripts(
  targets: TranscriptSearchTarget[],
  query: string,
  perTargetLimit = 80,
): Promise<{ id: string; matches: TranscriptMatch[] }[]> {
  // Segment text is whitespace-collapsed, so collapse the phrase to match it.
  const phrase = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!phrase) return []
  const terms = [...new Set(phrase.split(' ').filter(Boolean))]
  const results: { id: string; matches: TranscriptMatch[] }[] = []
  for (const target of targets) {
    const filePath = resolveTranscriptPath(target.conversationId, target.projectPath)
    if (!filePath) continue
    const segments = await loadSegments(filePath)
    let matches = scanPhrase(segments, phrase, perTargetLimit)
    if (matches.length === 0 && terms.length > 1) {
      matches = scanTerms(segments, terms, perTargetLimit) ?? []
    }
    if (matches.length) results.push({ id: target.id, matches })
  }
  return results
}

// --- Reading a conversation back (`ft read`) ---

export interface TranscriptTurn {
  /** The user prompt that opened the turn (system reminders stripped). */
  prompt: string
  /** Epoch ms of the prompt, if the entry had a timestamp. */
  at?: number
  /** Assistant output in order: prose, and one line per tool call. */
  items: Array<{ kind: 'text' | 'tool'; text: string }>
}

const READ_TAIL_BYTES = 8 * 1024 * 1024
const TOOL_LINE_MAX = 200

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function promptText(content: unknown): string | null {
  let raw: string
  if (typeof content === 'string') raw = content
  else if (Array.isArray(content)) {
    // A user entry made only of tool results is the tail of a tool call, not a prompt.
    const texts = content.filter((b: any) => b?.type === 'text').map((b: any) => String(b.text ?? ''))
    if (texts.length === 0) return null
    raw = texts.join('\n')
  } else return null
  const text = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  return text || null
}

/**
 * The last `maxTurns` turns of a transcript (reads at most its last 8 MB).
 * Thinking and tool results are left out; each tool call is one line.
 */
export async function readTranscriptTurns(file: string, maxTurns: number): Promise<TranscriptTurn[]> {
  let raw: string
  try {
    const st = await fs.promises.stat(file)
    const start = Math.max(0, st.size - READ_TAIL_BYTES)
    const fh = await fs.promises.open(file, 'r')
    try {
      const buf = Buffer.alloc(st.size - start)
      await fh.read(buf, 0, buf.length, start)
      raw = buf.toString('utf-8')
    } finally {
      await fh.close()
    }
    if (start > 0) raw = raw.slice(raw.indexOf('\n') + 1)
  } catch {
    return []
  }
  const turns: TranscriptTurn[] = []
  let current: TranscriptTurn | null = null
  for (const line of raw.split('\n')) {
    if (!line) continue
    let entry: any
    try { entry = JSON.parse(line) } catch { continue }
    if (!entry || entry.isSidechain || entry.isMeta) continue
    const message = entry.message
    if (!message) continue
    if (entry.type === 'user') {
      const prompt = promptText(message.content)
      if (prompt === null) continue
      current = { prompt, at: entry.timestamp ? Date.parse(entry.timestamp) || undefined : undefined, items: [] }
      turns.push(current)
      continue
    }
    if (entry.type !== 'assistant' || !Array.isArray(message.content)) continue
    if (!current) {
      current = { prompt: '', items: [] }
      turns.push(current)
    }
    for (const block of message.content) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        current.items.push({ kind: 'text', text: block.text.trim() })
      } else if (block?.type === 'tool_use') {
        current.items.push({ kind: 'tool', text: clip(collapse(`${block.name ?? 'tool'}: ${describeToolInput(block.input)}`), TOOL_LINE_MAX) })
      }
    }
  }
  return turns.slice(-Math.max(1, maxTurns))
}

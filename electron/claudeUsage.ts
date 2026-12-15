// View > Usage: reads each Claude Code identity's OAuth access token from the
// macOS login Keychain and asks Anthropic's usage endpoint for its plan limits.
//
// Strictly read-only: never refreshes or rotates a token (that would rotate the
// refresh token and could log the real Claude Code out), never writes to the
// Keychain or to any ~/.claude* file, and never logs a token. The token stays
// inside this module; results carry only numbers and labels.
//
// Keychain naming (verified against the items Claude Code writes): service
// `Claude Code-credentials` when CLAUDE_CONFIG_DIR is unset, else
// `Claude Code-credentials-<first 8 hex of sha256(absolute config dir)>`.
// Read through /usr/bin/security, whose ACL Claude Code's items already allow,
// so no permission dialog; a native keychain module would prompt.

import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { identityKeyFromConfigDir, resolveIdentityBadge, type ClaudeIdentityBadgeOverrides } from '../shared/claudeBadge'
import { normalizeUsage, type ClaudeIdentityUsage, type RawUsageResponse } from '../shared/claudeUsage'

export const USAGE_URL = 'https://api.anthropic.com/api/oauth/usage'
const KEYCHAIN_TIMEOUT_MS = 5000
const FETCH_TIMEOUT_MS = 10000

export type KeychainResult = { ok: true; value: string } | { ok: false; reason: 'missing' | 'no-access' }

export interface UsageDeps {
  home: string
  readKeychain: (service: string) => Promise<KeychainResult>
  fetchUsage: (accessToken: string) => Promise<{ status: number; body: unknown }>
  readFile: (file: string) => string | null
  now: () => number
}

function readKeychainViaSecurity(service: string): Promise<KeychainResult> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-w'],
      { timeout: KEYCHAIN_TIMEOUT_MS, encoding: 'utf8' },
      (err, stdout) => {
        if (!err) return resolve({ ok: true, value: stdout.trim() })
        // Exit 44 = errSecItemNotFound. Anything else (timeout, denied) = no access.
        const code = (err as { code?: unknown }).code
        resolve({ ok: false, reason: code === 44 ? 'missing' : 'no-access' })
      },
    )
  })
}

async function fetchUsageHttp(accessToken: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(USAGE_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'anthropic-beta': 'oauth-2025-04-20',
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  let body: unknown = null
  try { body = await res.json() } catch { /* non-JSON body */ }
  return { status: res.status, body }
}

export const defaultUsageDeps: UsageDeps = {
  home: os.homedir(),
  readKeychain: readKeychainViaSecurity,
  fetchUsage: fetchUsageHttp,
  readFile: (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return null } },
  now: () => Date.now(),
}

/** `~/.claude` plus every `~/.claude-*` dir that holds settings.json or projects/. */
export function listClaudeConfigDirs(home: string): string[] {
  const out = [path.join(home, '.claude')]
  let names: string[] = []
  try { names = fs.readdirSync(home) } catch { return out }
  for (const name of names.sort()) {
    if (!name.startsWith('.claude-')) continue
    const dir = path.join(home, name)
    try {
      if (!fs.statSync(dir).isDirectory()) continue
      if (fs.existsSync(path.join(dir, 'settings.json')) || fs.existsSync(path.join(dir, 'projects'))) out.push(dir)
    } catch { /* skip unreadable */ }
  }
  return out
}

export function keychainServicesFor(configDir: string, home: string): string[] {
  const hashed = `Claude Code-credentials-${crypto.createHash('sha256').update(configDir).digest('hex').slice(0, 8)}`
  // The default dir is normally used with CLAUDE_CONFIG_DIR unset (no suffix),
  // but someone may also export it explicitly; check both.
  return configDir === path.join(home, '.claude') ? ['Claude Code-credentials', hashed] : [hashed]
}

interface OauthCreds {
  accessToken?: string
  expiresAt?: number
  subscriptionType?: string
  rateLimitTier?: string
}

function planLabel(creds: OauthCreds, planDisplayName?: string): string | undefined {
  if (planDisplayName) return planDisplayName
  const sub = creds.subscriptionType
  const tier = /max_(\d+x)/.exec(creds.rateLimitTier ?? '')?.[1]
  if (!sub) return tier ? `Max ${tier}` : undefined
  const subLabel = sub.charAt(0).toUpperCase() + sub.slice(1)
  if (!tier) return subLabel
  return sub === 'max' ? `Max ${tier}` : `${subLabel} (Max ${tier})`
}

function readAccount(configDir: string, deps: UsageDeps) {
  const files = configDir === path.join(deps.home, '.claude')
    ? [path.join(deps.home, '.claude.json'), path.join(configDir, '.claude.json')]
    : [path.join(configDir, '.claude.json')]
  for (const f of files) {
    const raw = deps.readFile(f)
    if (!raw) continue
    try {
      const a = JSON.parse(raw)?.oauthAccount
      if (a && typeof a === 'object') {
        const s = (x: unknown) => (typeof x === 'string' && x ? x : undefined)
        return { email: s(a.emailAddress), organization: s(a.organizationName), planDisplayName: s(a.planDisplayName) }
      }
    } catch { /* ignore malformed */ }
  }
  return {}
}

export async function getIdentityUsage(
  configDir: string,
  overrides: ClaudeIdentityBadgeOverrides | undefined,
  deps: UsageDeps = defaultUsageDeps,
): Promise<ClaudeIdentityUsage> {
  const identity = identityKeyFromConfigDir(path.basename(configDir))
  const account = readAccount(configDir, deps)
  const base: ClaudeIdentityUsage = {
    identity,
    configDir,
    badge: resolveIdentityBadge(identity, overrides),
    status: 'error',
    email: account.email,
    organization: account.organization,
    scoped: [],
    fetchedAt: deps.now(),
  }

  // Pick the freshest credentials among the candidate items.
  let creds: OauthCreds | undefined
  let sawNoAccess = false
  for (const service of keychainServicesFor(configDir, deps.home)) {
    const r = await deps.readKeychain(service)
    if (!r.ok) { if (r.reason === 'no-access') sawNoAccess = true; continue }
    let o: OauthCreds | undefined
    try { o = JSON.parse(r.value)?.claudeAiOauth } catch { continue }
    if (!o?.accessToken) continue
    if (!creds || (o.expiresAt ?? 0) > (creds.expiresAt ?? 0)) creds = o
  }
  if (!creds) {
    return sawNoAccess
      ? { ...base, status: 'no-access', message: 'No Keychain access to this identity\'s credentials' }
      : { ...base, status: 'not-signed-in', message: 'Not signed in' }
  }
  base.plan = planLabel(creds, account.planDisplayName)

  const expiredMsg = 'Token expired - open that Claude once to refresh'
  if (typeof creds.expiresAt === 'number' && creds.expiresAt <= deps.now()) {
    return { ...base, status: 'expired', message: expiredMsg }
  }

  try {
    const { status, body } = await deps.fetchUsage(creds.accessToken!)
    base.fetchedAt = deps.now()
    if (status === 401) return { ...base, status: 'expired', message: expiredMsg }
    if (status === 429) return { ...base, status: 'error', message: 'Rate limited by Anthropic, try again in a few minutes' }
    if (status < 200 || status >= 300 || !body || typeof body !== 'object') {
      return { ...base, status: 'error', message: `Usage endpoint answered HTTP ${status}` }
    }
    return { ...base, status: 'ok', ...normalizeUsage(body as RawUsageResponse) }
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
    return { ...base, status: 'error', message: timedOut ? 'Usage request timed out' : 'Network error reaching api.anthropic.com' }
  }
}

/** All identities in parallel; each has its own keychain and fetch timeout. */
export async function getAllClaudeUsage(
  overrides: ClaudeIdentityBadgeOverrides | undefined,
  deps: UsageDeps = defaultUsageDeps,
): Promise<ClaudeIdentityUsage[]> {
  return Promise.all(listClaudeConfigDirs(deps.home).map((dir) => getIdentityUsage(dir, overrides, deps)))
}

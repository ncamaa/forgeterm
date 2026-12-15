export interface ForgeTermConfig {
  theme?: {
    background?: string
    foreground?: string
    cursor?: string
    selection?: string
    black?: string
    red?: string
    green?: string
    yellow?: string
    blue?: string
    magenta?: string
    cyan?: string
    white?: string
  }
  terminalTheme?: string
  font?: {
    family?: string
    size?: number
  }
  window?: {
    accentColor?: string
    titlebarBackground?: string
    titlebarBackgroundEnd?: string
    titlebarForeground?: string
    sidebarBackground?: string
    sidebarForeground?: string
    buttonBackground?: string
    gradientAngle?: number
    emoji?: string
    themeName?: string
  }
  projectName?: string
  sessions?: Array<{
    name: string
    command?: string
    autoStart?: boolean
  }>
  dragDropBehavior?: 'ask' | 'path' | 'content' | 'copy'
  claudeResumeArgs?: string[]
  // Custom Claude CLI command name (default "claude"), e.g. "claude-hsp".
  claudeCliName?: string
  // Extra Claude identities offered as one-click buttons next to the primary,
  // e.g. ["claude-hsp-ncadm"]. Same precedence as claudeCliName.
  claudeCliAlternates?: string[]
  // Whether ForgeTerm-built Claude resume/restore commands include
  // --dangerously-skip-permissions (default true).
  dangerouslySkipPermissions?: boolean
  // Use xterm's WebGL renderer for the on-screen terminal (default true).
  // false keeps every terminal on the DOM renderer and never creates a GPU context.
  gpuRenderer?: boolean
  // Auto-baton: hand a Claude session over to a fresh one by itself once its
  // context is >= thresholdPercent (default 60) and it has sat untouched and
  // not working for idleMinutes (default 60). Off unless enabled is true.
  autoBaton?: {
    enabled?: boolean
    thresholdPercent?: number
    idleMinutes?: number
  }
}

export interface SessionInfo {
  id: string
  name: string
  command?: string
  running: boolean
}

export interface RecentProject {
  path: string
  name: string
  lastOpened: number
  workspace?: string
  sidebarMode?: 'full' | 'compact' | 'hidden'
  sidebarWidth?: number
  accentColor?: string
  emoji?: string
  isOpen?: boolean
}

/**
 * A theme owned by a workspace. Overlaid onto every member project's config so
 * all projects in a workspace share one identity - `window.emoji` stays
 * per-project so siblings remain individually recognizable.
 */
export interface WorkspaceTheme {
  window: NonNullable<ForgeTermConfig['window']>
  theme: NonNullable<ForgeTermConfig['theme']>
  terminalTheme: string
}

export interface Workspace {
  name: string
  projects: string[] // project paths
  arrange?: boolean // tile windows on open (default true)
  disabledProjects?: string[] // paths to skip when opening
  screenPrefs?: Record<string, number[]> // key = display count, value = display indices to use
  emoji?: string
  description?: string
  // Shared theme for every project in this workspace. Overrides per-project
  // `.forgeterm.json` window/terminal colors.
  theme?: WorkspaceTheme
  accentColor?: string
  defaultCommand?: string
  // Custom Claude CLI command name for projects in this workspace (e.g. "claude-hsp").
  claudeCliName?: string
  // Extra Claude identities for this workspace's projects (e.g. ["claude-hsp-ncadm"]).
  claudeCliAlternates?: string[]
  // Whether automatic Claude resumes include --dangerously-skip-permissions.
  dangerouslySkipPermissions?: boolean
}

export interface DisplayInfo {
  id: number
  index: number
  bounds: { x: number; y: number; width: number; height: number }
  workArea: { x: number; y: number; width: number; height: number }
  isPrimary: boolean
}

export interface ImportResult {
  projectsAdded: number
  workspacesCreated: string[]
  workspacesUpdated: string[]
}

export interface DetectedEditor {
  name: string
  path: string
}

export interface UpdateInfo {
  available: boolean
  currentVersion: string
  latestVersion?: string
  releaseUrl?: string
  releaseNotes?: string
  dmgUrl?: string
  supportsAutoInstall?: boolean
  error?: string
}

export interface FavoriteTheme {
  name: string
  window: {
    accentColor: string
    titlebarBackground: string
    titlebarBackgroundEnd: string
    titlebarForeground: string
    sidebarBackground: string
    sidebarForeground: string
    buttonBackground: string
    gradientAngle?: number
  }
  terminalMode: string
}

export interface SessionTemplate {
  name: string
  command?: string
  projectName: string
  projectPath: string
}

export interface SessionTimelineEntry {
  title: string
  summary: string
  lastAction: string
  actionItem?: string
  timestamp: number
  contextPercent?: number
}

export interface SessionContext {
  title: string
  summary: string
  lastAction: string
  actionItem?: string
  updatedAt: number
  contextPercent?: number
  timeline?: SessionTimelineEntry[]
}

export interface SavedSession {
  name: string
  command?: string
  wasRunning: boolean
  claudeSessionId?: string
  info?: SessionContext
  order: number
  // True if the user renamed this session manually; persists the rename lock
  // so a CLI/Claude `ft rename` won't override it after restore.
  nameLocked?: boolean
  /** Set on a baton successor: the run and session it continues. */
  batonFrom?: import('./baton').BatonLink
  /** Epoch ms the session was first created (kept across restores). */
  startedAt?: number
  /** Epoch ms of the last keystroke written into the session. */
  lastInputAt?: number
}

// Resolved Claude launch settings for a project (precedence: project -> workspace -> default).
export interface ClaudeLaunch {
  cliName: string
  resumeArgs: string[]
  /** Additional identities (never includes cliName). Empty/absent = one identity. */
  cliAlternates?: string[]
}

export interface SavedWindowState {
  projectPath: string
  sessions: SavedSession[]
  activeSessionName?: string
  savedAt: number
}

export interface HistoricalSession {
  id: string
  name: string
  command?: string
  projectPath: string
  workspace?: string
  createdAt: number
  endedAt?: number
  info?: SessionContext
  /** Claude conversation id, when the session ran Claude - enables resume on reopen. */
  conversationId?: string
  /** Closed by a baton: the run id and the successor it handed over to. */
  batonTo?: import('./baton').BatonLink
  /** This session was itself a baton successor of `batonFrom.name`. */
  batonFrom?: import('./baton').BatonLink
}

export interface SessionHistoryFilter {
  workspace?: string
  projectPath?: string
  query?: string
  maxAgeDays?: number
}

// --- Claude transcript search ---------------------------------------------

/** One conversation to search on disk (open session or a closed/historical one). */
export interface TranscriptSearchTarget {
  /** Session id (open) or historical-session id - echoed back to group results. */
  id: string
  conversationId: string
  projectPath: string
}

/** A single match within a Claude transcript (a message/tool segment). */
export interface TranscriptMatch {
  role: 'user' | 'assistant'
  kind: 'text' | 'thinking' | 'tool_use' | 'tool_result'
  /** Single-line preview windowed around the match. */
  preview: string
  /** Match offset within `preview`. */
  col: number
  /**
   * Length of the matched text at `col`. Equals the query length for a phrase
   * match; for a multi-term query it is the length of the term that matched.
   */
  matchLength: number
  /** Line index in the JSONL transcript (ordering / identity). */
  msgIndex: number
  timestamp?: number
}

export interface TranscriptSearchResult {
  id: string
  matches: TranscriptMatch[]
}

/** A line of a shell session's recent output that matched (sessions in other windows). */
export interface ShellLineMatch {
  preview: string
  col: number
  matchLength: number
  line: number
}

/**
 * One conversation / session with matches, from the main process. `live` = a
 * session open in some ForgeTerm window; `history` = a Claude transcript on disk
 * that no open session holds.
 */
export interface SearchHitGroup {
  /** Unique across both sources: `live:<projectPath>:<sessionId>` or `hist:<conversationId>`. */
  key: string
  source: 'live' | 'history'
  projectPath: string
  projectName: string
  title: string
  isClaude: boolean
  conversationId?: string
  /** Live only: the session id inside its window, and whether that is the asking window. */
  sessionId?: string
  isCurrentWindow?: boolean
  /** History only: the transcript file. */
  transcriptPath?: string
  matches: TranscriptMatch[]
  shellMatches?: ShellLineMatch[]
  /** Newest match / activity time, epoch ms (0 when unknown). */
  recency: number
}

export interface HistorySearchBatch {
  token: string
  groups: SearchHitGroup[]
  done: boolean
  /** Transcripts looked at so far / in total. */
  scanned: number
  total: number
  /** True when the scan stopped at the result cap. */
  capped?: boolean
}

/** Where a clicked search result should take you. */
export type SearchOpenTarget =
  | { source: 'live'; projectPath: string; sessionId: string }
  | { source: 'history'; projectPath: string; conversationId: string; transcriptPath?: string; title: string }

export interface SessionTimes {
  startedAt?: number
  lastInteractionAt?: number
}

/** Outcome of checking a conversation id before `claude --resume` (see prepareClaudeResume). */
export interface ResumeResolution {
  /** The id to resume, or null to start a fresh Claude. */
  conversationId: string | null
  /** Set when the wanted id was not usable and a fallback was chosen. */
  notice?: string
}

export interface DashboardSession {
  id: string
  name: string
  running: boolean
  activityStatus: SessionActivityStatus
  contextPercent?: number
  info?: SessionContext
  /** Claude conversation this session is attached to, if any. */
  conversationId?: string
  /** Claude Code peer name (e.g. `forgeterm-96`) while a live Claude runs in the session. */
  peerName?: string
  /** Epoch ms the activity status last changed - drives the "waiting 4m" column. */
  statusChangedAt?: number
  /**
   * Why the session is waiting on you: the Claude notification text passed to
   * `ft activity attention --message`. Cleared when the session goes back to work.
   */
  attentionMessage?: string
  /** True for the session currently focused in its project window. */
  isActive?: boolean
  /** Live Claude context, read from its transcript. */
  contextTokens?: number
  contextWindow?: number
  /** True while a live Claude runs in the session (Baton applies). */
  isClaude?: boolean
  baton?: import('./baton').SessionBatonState
}

export interface DashboardProject {
  path: string
  name: string
  isOpen: boolean
  emoji?: string
  accentColor?: string
  sessions: DashboardSession[]
  /** Owning workspace name, so a flat project row can still show where it belongs. */
  workspace?: string
  /** Epoch ms this project was last opened (used to order closed projects). */
  lastOpened?: number
}

export interface DashboardWorkspace {
  name: string
  emoji?: string
  accentColor?: string
  description?: string
  projects: DashboardProject[]
}

export interface DashboardState {
  workspaces: DashboardWorkspace[]
  standaloneProjects: DashboardProject[]
  /** Epoch ms this snapshot was built, so the panel can show its own freshness. */
  generatedAt: number
}

/** Small, app-wide UI preferences that aren't tied to a project. */
export interface UiPrefs {
  /** How the Control Panel lays projects out. */
  dashboardView?: 'list' | 'cards'
  /**
   * Label/color of the Claude identity chip on session rows, keyed by identity:
   * "default" for ~/.claude, "<name>" for ~/.claude-<name>. Edit ui-prefs.json
   * by hand; picked up within 30s. Example: { "hsp": { "label": "WORK", "color": "#008700" } }
   */
  claudeIdentityBadges?: import('./claudeBadge').ClaudeIdentityBadgeOverrides
  /**
   * Context window (tokens) the context % is measured against. Keys, most
   * specific first: a Claude conversation id, an identity key ("default",
   * "hsp"), then "default" doubles as the fallback. Unset = 1,000,000.
   * Example: { "default": 1000000, "codama": 200000 }
   */
  claudeContextWindows?: Record<string, number>
}

export interface ForgeTermNotification {
  message: string
  title?: string
  sound?: boolean
  projectPath?: string
  sessionId?: string
  sessionName?: string
}

export interface RemoteStatus {
  running: boolean
  port: number | null
  tunnelUrl: string | null
  pin: string | null
  sessionPath: string | null
  tunnelError: string | null
  tunnelLogs: string[]
}

export type CliStatus = 'not-setup' | 'connected' | 'error'

export interface ClaudeConnectionStatus {
  connected: boolean
  currentVersion: string
  promptedVersion: string | null
  needsUpdate: boolean
}

export type SessionActivityStatus = 'idle' | 'working' | 'unread'

// Signals reported by the CLI / Claude hooks. Mapped to SessionActivityStatus
// in the renderer: 'done' clears to idle if the session is being viewed,
// otherwise becomes 'unread'; 'attention' always becomes 'unread'.
export type SessionActivitySignal = 'working' | 'done' | 'attention' | 'idle'

export interface SessionStatusReport {
  sessionId: string
  sessionName: string
  status: SessionActivityStatus
  /** Epoch ms the status last changed, stamped by the renderer that owns it. */
  statusChangedAt?: number
}

// A live session requested via the `ft start` CLI command, queued by the main
// process until the target window's renderer picks it up.
export interface PendingSessionStart {
  name: string
  command?: string
  idle?: boolean
  /** Handed back to main with the new session id, so `ft start` can return it. */
  token?: string
  /** Resume this conversation with this Claude CLI (a clicked search result). */
  resume?: { conversationId: string; cliName: string }
}

export interface ForgeTermAPI {
  // `info` re-seeds a restored session's title / summary / activity timeline in main,
  // so the next persist does not write the session back without it.
  createSession: (name: string, command?: string, idle?: boolean, nameLocked?: boolean, info?: SessionContext, batonFrom?: import('./baton').BatonLink, startToken?: string, times?: { startedAt?: number; lastInputAt?: number }) => Promise<string>
  killSession: (id: string) => Promise<void>
  restartSession: (id: string) => Promise<string>
  writeToSession: (id: string, data: string) => void
  resizeSession: (id: string, cols: number, rows: number) => void
  onSessionData: (callback: (id: string, data: string) => void) => () => void
  onSessionExit: (callback: (id: string, exitCode: number) => void) => () => void
  getProjectConfig: () => Promise<ForgeTermConfig | null>
  getProjectPath: () => Promise<string | null>
  hasProject: () => Promise<boolean>
  onProjectOpened: (callback: () => void) => () => void
  onConfigChanged: (callback: () => void) => () => void
  openFolder: () => Promise<string | null>
  renameSession: (id: string, name: string) => Promise<void>
  // Pushes the sidebar's new session order (all ids, top to bottom) to main.
  reorderSessions: (ids: string[]) => Promise<void>
  onMenuNewSession: (callback: () => void) => () => void
  createAndOpenConfig: () => Promise<void>
  saveConfig: (config: ForgeTermConfig) => Promise<void>
  onOpenThemeEditor: (callback: () => void) => () => void
  /** View > Usage menu item. */
  onOpenUsage: (callback: () => void) => () => void
  /** Plan usage for every Claude identity on this Mac (fetched in main, no tokens). */
  getClaudeUsage: () => Promise<import('./claudeUsage').ClaudeIdentityUsage[]>
  onOpenProjectSettings: (callback: () => void) => () => void
  onOpenProjectSwitcher: (callback: () => void) => () => void
  onReopenLastClosed: (callback: () => void) => () => void
  getRecentProjects: () => Promise<RecentProject[]>
  openProject: (projectPath: string) => Promise<void>
  getWorkspaces: () => Promise<Workspace[]>
  /** The workspace owning this window's project theme, if any. */
  getProjectWorkspace: () => Promise<{ name: string; projectCount: number } | null>
  setProjectWorkspace: (projectPath: string, workspaceName: string) => Promise<void>
  removeProjectFromWorkspace: (projectPath: string) => Promise<void>
  openWorkspace: (workspaceName: string, arrange: boolean) => Promise<void>
  setWorkspaceArrange: (workspaceName: string, arrange: boolean) => Promise<void>
  setWorkspaceScreenPrefs: (workspaceName: string, displayCount: number, indices: number[]) => Promise<void>
  getDisplays: () => Promise<DisplayInfo[]>
  highlightDisplay: (displayIndex: number, color: string) => Promise<void>
  clearHighlightDisplay: (displayIndex: number) => Promise<void>
  toggleWorkspaceProject: (workspaceName: string, projectPath: string) => Promise<void>
  reorderWorkspaceProjects: (workspaceName: string, newOrder: string[]) => Promise<void>
  getSidebarMode: () => Promise<'full' | 'compact' | 'hidden' | undefined>
  saveSidebarMode: (mode: 'full' | 'compact' | 'hidden') => Promise<void>
  getSidebarWidth: () => Promise<number | undefined>
  saveSidebarWidth: (width: number) => Promise<void>
  importVSCodeProjects: () => Promise<ImportResult | null>
  removeRecentProject: (projectPath: string) => Promise<void>
  getSessionHistory: (projectPath?: string) => Promise<HistoricalSession[]>
  searchSessionHistory: (filter: SessionHistoryFilter) => Promise<HistoricalSession[]>
  deleteOldSessions: (maxAgeDays: number) => Promise<number>
  searchTranscripts: (targets: TranscriptSearchTarget[], query: string, perTargetLimit?: number) => Promise<TranscriptSearchResult[]>
  /** Search every session open in any window (Claude transcripts + other windows' shells). */
  searchActiveSessions: (query: string, perTargetLimit?: number) => Promise<SearchHitGroup[]>
  /** Scan every Claude transcript on the machine; results arrive via onHistorySearchBatch. */
  startHistorySearch: (token: string, query: string, perTargetLimit?: number) => void
  cancelHistorySearch: (token: string) => void
  onHistorySearchBatch: (callback: (batch: HistorySearchBatch) => void) => () => void
  /** Go to a search result: focus its live session, or open its project and resume it. */
  openSearchResult: (target: SearchOpenTarget) => Promise<{ ok: boolean; cliName?: string; error?: string }>
  getSessionTimes: (sessionId: string) => Promise<SessionTimes>
  /** Validate a conversation id for `--resume` in this window's project (validate-then-fallback). */
  resolveResume: (conversationId: string, exclude?: string[]) => Promise<ResumeResolution>
  getDashboardState: () => Promise<DashboardState>
  openDashboard: () => Promise<void>
  getUiPrefs: () => Promise<UiPrefs>
  setUiPrefs: (patch: Partial<UiPrefs>) => Promise<UiPrefs>
  /** Raise a project window and activate one specific session inside it. */
  focusSessionInProject: (projectPath: string, sessionId: string) => Promise<boolean>
  sessionAction: (projectPath: string, sessionId: string, action: 'stop' | 'restart' | 'baton' | 'baton-cancel' | 'baton-force') => Promise<boolean>
  newSessionInProject: (projectPath: string) => Promise<boolean>
  closeProjectWindow: (projectPath: string) => Promise<boolean>
  onDashboardStateChanged: (callback: (state: DashboardState) => void) => () => void
  deleteWorkspace: (workspaceName: string) => Promise<void>
  openDataFile: (which: 'workspaces' | 'recent-projects') => Promise<void>
  revealInFinder: () => Promise<void>
  getRepoUrl: () => Promise<string | null>
  openExternal: (url: string) => Promise<void>
  detectProjectManagerFiles: () => Promise<DetectedEditor[]>
  importFromPath: (filePath: string) => Promise<ImportResult | null>
  dismissImportSuggestion: () => Promise<void>
  shouldShowImportSuggestion: () => Promise<boolean>
  isCliInstalled: () => Promise<boolean>
  installCli: () => Promise<{ success: boolean; error?: string }>
  dismissCliPrompt: () => Promise<void>
  shouldShowCliPrompt: () => Promise<boolean>
  getCliStatus: () => Promise<CliStatus>
  restartCliServer: () => Promise<boolean>
  isFinderIntegrationInstalled: () => Promise<boolean>
  installFinderIntegration: () => Promise<{ success: boolean; error?: string }>
  uninstallFinderIntegration: () => Promise<{ success: boolean; error?: string }>
  checkForUpdate: () => Promise<UpdateInfo>
  getLastUpdateCheck: () => Promise<UpdateInfo | null>
  applyUpdate: () => Promise<void>
  downloadUpdate: () => Promise<void>
  onDownloadProgress: (callback: (progress: { progress: number; receivedBytes: number; totalBytes: number }) => void) => () => void
  installUpdate: () => Promise<void>
  getUpdateCommand: () => Promise<string | null>
  onUpdateAvailable: (callback: (info: UpdateInfo) => void) => () => void
  onUpdateCheckResult: (callback: (info: UpdateInfo) => void) => () => void
  getFavoriteThemes: () => Promise<FavoriteTheme[]>
  saveFavoriteTheme: (theme: FavoriteTheme) => Promise<void>
  deleteFavoriteTheme: (name: string) => Promise<void>
  getAllSessionTemplates: () => Promise<SessionTemplate[]>
  onFocusSession: (callback: (sessionId: string) => void) => () => void
  readFileContent: (filePath: string) => Promise<{ content: string; isBinary: boolean }>
  copyFileToProject: (filePath: string) => Promise<{ newPath: string; relativePath: string }>
  renameWorkspace: (oldName: string, newName: string) => Promise<void>
  updateWorkspace: (name: string, updates: Partial<Workspace>) => Promise<void>
  addProjectToWorkspace: (workspaceName: string, projectPath: string) => Promise<void>
  startRemoteAccess: () => Promise<RemoteStatus>
  stopRemoteAccess: () => Promise<RemoteStatus>
  getRemoteStatus: () => Promise<RemoteStatus>
  onRemoteStatusChanged: (callback: (status: RemoteStatus) => void) => () => void
  reportSessionStatuses: (statuses: SessionStatusReport[], activeSessionId: string | null) => void
  onSessionRenamed: (callback: (sessionId: string, name: string) => void) => () => void
  onSessionClosed: (callback: (sessionId: string) => void) => () => void
  onSessionInfoUpdated: (callback: (sessionId: string, info: SessionContext) => void) => () => void
  onContextUpdated: (callback: (sessionId: string, percent: number) => void) => () => void
  onConversationUpdated: (callback: (sessionId: string, conversationId: string) => void) => () => void
  /** Full sessionId -> Claude peer name map for this window; sessions not in it have none. */
  onPeerNamesUpdated: (callback: (names: Record<string, string>) => void) => () => void
  /** Identity + model of every live Claude session in the window, with the badge overrides. */
  onClaudeInfoUpdated: (callback: (
    info: Record<string, import('./claudeBadge').ClaudeSessionInfo>,
    badges: import('./claudeBadge').ClaudeIdentityBadgeOverrides,
  ) => void) => () => void
  onSessionActivityUpdated: (callback: (sessionId: string, signal: SessionActivitySignal) => void) => () => void
  installClaudeHooks: () => Promise<{ success: boolean; error?: string }>
  areClaudeHooksInstalled: () => Promise<boolean>
  getSavedSessions: () => Promise<SavedWindowState | null>
  clearSavedSessions: () => Promise<void>
  deleteSession: (id: string) => Promise<void>
  checkClaudeConnection: () => Promise<ClaudeConnectionStatus>
  getClaudeSetupPrompt: () => Promise<string>
  getClaudeLaunch: () => Promise<ClaudeLaunch>
  closeWindow: () => void
  takePendingStarts: () => Promise<PendingSessionStart[]>
  /** Type BATON into a Claude session and wait for its `ft close` to open the successor. */
  startBaton: (sessionId: string) => Promise<{ ok: boolean; error?: string }>
  cancelBaton: (sessionId: string) => Promise<void>
  /** Open the successor now from whatever handoff exists (stalled baton). */
  forceBatonSuccessor: (sessionId: string) => Promise<{ ok: boolean; error?: string }>
  /** Baton state of a session changed; null clears it. */
  onBatonUpdated: (callback: (sessionId: string, state: import('./baton').SessionBatonState | null) => void) => () => void
  /** Main created a session in this window (baton successor); add it to the sidebar. */
  onSessionAdopted: (callback: (session: { id: string; name: string; command?: string; focus: boolean }) => void) => () => void
  onFlushPendingStarts: (callback: () => void) => () => void
  /** `ft send` typed into a session of this window; `from` names the sender. */
  onRemoteInput: (callback: (sessionId: string, from: string) => void) => () => void
}

/**
 * The one register of external AI development tools: every product entry, what it offers for reading sessions, and what it does not.
 * It records what a tool gives, not what Molis has connected (whether an adapter exists is reported at run time), so a row that says
 * `via: "command"` is not a promise that Molis reads it. Plain data: no function values, so a resume is a template, not a closure.
 * Pages never import this file: the host hands them names. The order is a contract, because the runtime lists are derived from it and
 * the interface shows them in this order.
 */
export type ExternalToolSurface = "cli" | "ide" | "desktop" | "cloud";
export type ExternalToolRegion = "global" | "cn" | "unspecified";
export type ExternalToolTrust = "official" | "help" | "repository" | "third_party" | "unverified";
export type ExternalToolGap = "not_offered" | "private_store" | "interactive_only" | "needs_account" | "unverified";
export type ExternalSessionCapability = "discover" | "list" | "read" | "search" | "running" | "resume" | "send" | "stop" | "export";

/** A way in counts only on these three sources: a third party's word, or anything unchecked, can only be a gap. */
export type ExternalToolReachedTrust = "official" | "help" | "repository";

/**
 * A path as a base plus relative segments, expanded by the host for the current user. `env`, when set to an absolute path, is the whole
 * path instead: `CODEX_HOME` is the directory itself, not a parent of `.codex`.
 */
export interface ExternalToolPath {
  base: "home" | "xdg_config";
  segments: readonly string[];
  env?: string;
}

/**
 * How one capability is reached: one of four ways, or a gap with its reason. `argv` holds the arguments after the program, which is
 * `terminal.command`, else the first of `detect.commands`; `{session_id}` and `{query}` are the only placeholders, each a whole element.
 */
export type ExternalToolAccess =
  | { via: "command"; argv: readonly string[]; output: "json" | "jsonl" | "text" | "interactive"; trust: ExternalToolReachedTrust;
      /** How a version before `before` is asked, where the tool changed its commands and both are still in use. */ older?: { before: string; argv: readonly string[] } }
  | { via: "protocol"; protocol: string; method: string; trust: ExternalToolReachedTrust }
  | { via: "service"; service_id: string; trust: ExternalToolReachedTrust }
  | { via: "local_record"; root: ExternalToolPath; format: "documented" | "internal"; trust: ExternalToolReachedTrust }
  | { via: "gap"; gap: ExternalToolGap; note: string; fallback: "return_to_tool" | "export" | "none"; trust: ExternalToolTrust };

export interface ExternalToolProjectInstructions {
  /** Project-relative instruction/rule file paths (e.g. `"AGENTS.md"`, `".github/copilot-instructions.md"`). */
  readonly files?: readonly string[];
  /** Project-relative rule directories and the file extensions they hold (e.g. `".cursor/rules"` with `[".mdc", ".md"]`). */
  readonly rule_directories?: ReadonlyArray<{ readonly path: string; readonly extensions: readonly string[] }>;
}

export interface ExternalToolEntry {
  id: string;
  display_name: string;
  display_name_en?: string;
  /** Optional placement on the first-read screen. The client owns the drawing, not the list of tools. */
  readonly session_feature?: {
    readonly rank: number;
    readonly glyph: "burst" | "terminal-cloud" | "sparkle" | "monogram-k" | "magnifier";
  };
  vendor: string;
  surface: ExternalToolSurface;
  region: ExternalToolRegion;
  /** Written only once a test on real installs shows two entries share one native session; the value is the main entry's id. */
  shares_sessions_with?: string;
  /**
   * How to confirm a command on this machine is this tool. A command name several tools ship (`agent`) is never enough: its real path
   * must match `real_path_pattern`, a case-insensitive regular expression.
   */
  detect?: { commands: readonly string[]; real_path_pattern?: string; version_argv: readonly string[]; version_pattern: string };
  /** Required on a local entry: where this tool keeps sessions, `null` when public sources do not say. A cloud entry has none. */
  data_root?: ExternalToolPath | null;
  mcp_integration?: true;
  /** The resume arguments live in `sessions.resume` alone; this is only the command name. */
  terminal?: { command: string };
  /** R8 catalog data: environment names in precedence order, and a display-only login remedy. */
  session_env?: readonly string[];
  login_command?: string;
  /** Implementation bound by the sessions service, when one exists. */
  session_adapter?: string;
  character_import?: {
    config_root: ExternalToolPath;
    argv_template: readonly string[];
    plugin_index?: { format: "installed-json" | "enabled-toml"; manifest: string; include_default_skills: boolean };
  };
  /** Where a project keeps instruction/rule files for this tool, relative to a project root (R8 catalog data). */
  project_instructions?: ExternalToolProjectInstructions;
  sessions: Readonly<Record<ExternalSessionCapability, ExternalToolAccess>>;
  /** When this row was last checked, and against which version. */
  checked: { on: string; version?: string };
  /** A real install whose sessions an adapter read on a computer, and when. Without it the row goes by what is written about the tool. */
  tried?: { on: string; versions: readonly string[] };
}

/**
 * A native session id: one argument of a command, so letters, digits and `._:-` only (no space, quote or shell character) and not
 * starting with `-`, which a tool would read as an option (`--dangerously-…`). The one rule for an id a page names, a tool reports or
 * a record holds (S-103 ⑤ ⑧).
 */
export const EXTERNAL_SESSION_NATIVE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

const gap = <Kind extends ExternalToolGap, Trust extends ExternalToolTrust>(kind: Kind, note: string, trust: Trust, fallback: "return_to_tool" | "export" = "return_to_tool") =>
  ({ via: "gap", gap: kind, note, fallback, trust }) as const;

/** Not found, or found and not checked. Never the same as "does not exist". */
const pending = (note = "公开资料未查到") => gap("unverified", note, "unverified");
/** A lead only a third party gives: it stays a gap, and the lead stays in the note. */
const lead = (note: string) => gap("unverified", `线索：${note}`, "third_party");
const inApp = (note = "只在产品界面里有，程序调不了", trust: "official" | "third_party" = "official") => gap("interactive_only", note, trust);
const hidden = (note = "私有或加密的存储，不解析") => gap("private_store", note, "third_party");

const ALL_PENDING = { discover: pending(), list: pending(), read: pending(), search: pending(), running: pending(), resume: pending(), send: pending(), stop: pending(), export: pending() } as const;
const APP_ONLY = { discover: inApp(), list: inApp(), read: inApp(), search: inApp(), running: pending(), resume: inApp(), send: inApp(), stop: inApp(), export: pending() } as const;
const thirdPartyApp = inApp("只在产品界面里有（第三方说法）", "third_party");
const PRIVATE_APP = { discover: hidden(), list: thirdPartyApp, read: hidden(), search: thirdPartyApp, running: pending(), resume: thirdPartyApp, send: thirdPartyApp, stop: thirdPartyApp,
  export: gap("not_offered", "没有导出（第三方说法）", "third_party") } as const;

/** Not checked tool by tool: nothing runs these yet (S-sessions-read-only-commands). A tool's adapter confirms them when it lands. */
const VERSION_PROBE = { version_argv: ["--version"], version_pattern: "\\d+\\.\\d+" } as const;
const CHECKED = { on: "2026-11-05" } as const;
const CODEX_HOME = { base: "home", segments: [".codex"], env: "CODEX_HOME" } as const;
const CLAUDE_PROJECTS = { base: "home", segments: [".claude", "projects"] } as const;
const PI_SESSIONS = { base: "home", segments: [".pi", "agent", "sessions"] } as const;
const QODER_PROJECTS = { base: "home", segments: [".qoder", "projects"] } as const;
const QWEN_PROJECTS = { base: "home", segments: [".qwen", "projects"] } as const;
const CODEBUDDY_PROJECTS = { base: "home", segments: [".codebuddy", "projects"] } as const;
const COPILOT_SESSIONS = { base: "home", segments: [".copilot", "session-state"] } as const;
const QODER_CN_PROJECTS = { base: "home", segments: [".qoder-cn", "projects"] } as const;
const KIMI_SESSIONS = { base: "home", segments: [".kimi-code", "sessions"] } as const;
const MINIMAX_HOME = { base: "home", segments: [".minimax"] } as const;
const GEMINI_CHATS = { base: "home", segments: [".gemini", "tmp"] } as const;

/**
 * Fixed in full: nothing of the person's is put in. Neither goes on with a session that was under way. 2.x gives 50 when it is not told how many;
 * the number is only there to ask for all, and what bounds the answer is the size a command's output may have.
 */
const OPENCODE_LIST = { via: "command", argv: ["--standalone", "api", "session.list", "--param", "limit=100000", "--param", "archived=false"], output: "json", trust: "help", older: { before: "2.0",
  argv: ["db", "--format", "json", "select id, title, directory, parent_id, time_updated from session where time_archived is null order by time_updated desc"] } } as const;
const OPENCODE_EXPORT = { via: "command", argv: ["--standalone", "session", "export", "{session_id}"], output: "json", trust: "help", older: { before: "2.0", argv: ["export", "{session_id}"] } } as const;

/**
 * The register's rows with their literal values, kept inside this module: the public API is the entry shape and the types
 * derived from it, so the 3,600-line literal no longer stands in every caller's API snapshot.
 */
// R8 catalog data: tool IDs, paths, command arguments, environment keys and index layouts are the external tools’ contracts.
const REGISTER = [
  // These six stay first, in this order: SUPPORTED_RUNTIME_IDS, TERMINAL_RUNTIMES and CHARACTER_IMPORT_RUNTIMES take their order from here.
  { id: "codex", session_feature: { rank: 2, glyph: "terminal-cloud" }, session_adapter: "codexAdapter", display_name: "Codex", vendor: "OpenAI", surface: "cli", region: "global", detect: { commands: ["codex"], ...VERSION_PROBE }, data_root: CODEX_HOME,
    mcp_integration: true, terminal: { command: "codex" }, session_env: ["CODEX_THREAD_ID"], character_import: { config_root: CODEX_HOME, argv_template: ["{prompt}"],
      plugin_index: { format: "enabled-toml", manifest: ".codex-plugin/plugin.json", include_default_skills: false } },
    project_instructions: { files: ["AGENTS.md", "AGENTS.override.md"] },
    sessions: { ...ALL_PENDING,
      discover: { via: "protocol", protocol: "codex app-server", method: "thread/list", trust: "official" },
      list: { via: "protocol", protocol: "codex app-server", method: "thread/list", trust: "official" },
      read: { via: "protocol", protocol: "codex app-server", method: "thread/turns/list", trust: "official" },
      running: gap("not_offered", "只有开着它的进程知道；别的 `codex app-server` 一律回 `notLoaded`", "help"),
      resume: { via: "command", argv: ["resume", "{session_id}"], output: "interactive", trust: "help" },
      send: { via: "protocol", protocol: "codex app-server", method: "turn/start", trust: "official" },
      stop: { via: "protocol", protocol: "codex app-server", method: "turn/interrupt", trust: "official" } },
    checked: { on: "2026-12-21", version: "0.177.3" }, tried: { on: "2026-12-30", versions: ["0.177.3"] } },
  { id: "claude-code", session_feature: { rank: 1, glyph: "burst" }, session_adapter: "claudeCodeAdapter", display_name: "Claude Code", vendor: "Anthropic", surface: "cli", region: "global", detect: { commands: ["claude"], ...VERSION_PROBE },
    data_root: CLAUDE_PROJECTS, mcp_integration: true, terminal: { command: "claude" },
    session_env: ["CLAUDE_CODE_SESSION_ID", "CLAUDE_SESSION_ID"], character_import: { config_root: { base: "home", segments: [".claude"] }, argv_template: ["{prompt}"],
      plugin_index: { format: "installed-json", manifest: ".claude-plugin/plugin.json", include_default_skills: true } },
    project_instructions: { files: ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"], rule_directories: [{ path: ".claude/rules", extensions: [".md"] }] },
    sessions: { ...ALL_PENDING,
      discover: { via: "local_record", root: CLAUDE_PROJECTS, format: "internal", trust: "official" },
      list: inApp("只在 `/resume` 选择器里有；Agent SDK 需额外安装外部包"),
      read: { via: "local_record", root: CLAUDE_PROJECTS, format: "internal", trust: "official" },
      search: inApp("只在会话选择器里有"),
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "official" },
      running: { via: "command", argv: ["agents", "--json"], output: "json", trust: "help" },
      send: { via: "protocol", protocol: "claude stream-json", method: "user", trust: "official" },
      stop: { via: "protocol", protocol: "claude stream-json", method: "interrupt", trust: "official" } },
    checked: { on: "2026-12-21", version: "2.1.295" }, tried: { on: "2026-12-30", versions: ["2.1.295"] } },
  // The Agent CLI. `~/.cursor` is shared with the editor, which is `cursor-editor` and imports nothing.
  { id: "cursor", display_name: "Cursor", vendor: "Cursor", surface: "cli", region: "global",
    detect: { commands: ["cursor-agent", "agent"], real_path_pattern: "(?:^|[/\\\\])\\.cursor(?:-agent)?[/\\\\]|cursor-agent", ...VERSION_PROBE },
    data_root: null, character_import: { config_root: { base: "home", segments: [".cursor"] }, argv_template: ["{prompt}"] },
    project_instructions: { files: [".cursorrules", "AGENTS.md", "CLAUDE.md"], rule_directories: [{ path: ".cursor/rules", extensions: [".mdc", ".md"] }] },
    sessions: { ...ALL_PENDING,
      discover: hidden("`~/.cursor/chats` 是私有库（第三方说法）"), list: inApp("`agent ls` 不支持无头，官方人员确认过（2026-01 版）"), read: hidden("`~/.cursor/chats` 是私有库（第三方说法）"),
      // The official form is `--resume [chatId]`, so two elements. Not tried on this machine: `cursor-agent` is not installed here.
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "official" } },
    checked: CHECKED },
  // Both lines are in use: 2.x from its own installer, 1.x as the npm package. `session list` of either tells only the project it is run in.
  { id: "opencode", session_adapter: "opencodeAdapter", display_name: "OpenCode", vendor: "OpenCode", surface: "cli", region: "unspecified", detect: { commands: ["opencode"], ...VERSION_PROBE }, data_root: null,
    mcp_integration: true, terminal: { command: "opencode" }, character_import: { config_root: { base: "xdg_config", segments: ["opencode"] }, argv_template: ["{cwd}", "--prompt", "{prompt}"] },
    project_instructions: { files: ["AGENTS.md", "CLAUDE.md"] },
    sessions: { ...ALL_PENDING, discover: OPENCODE_LIST, list: OPENCODE_LIST, read: OPENCODE_EXPORT, export: OPENCODE_EXPORT,
      resume: { via: "command", argv: ["--session", "{session_id}"], output: "interactive", trust: "help" } },
    checked: { on: "2026-12-31", version: "2.7.0" }, tried: { on: "2026-12-31", versions: ["2.7.0", "1.19.6"] } },
  { id: "pi-agent", session_adapter: "piAgentAdapter", display_name: "Pi Agent", vendor: "Pi", surface: "cli", region: "unspecified", data_root: PI_SESSIONS, mcp_integration: true, terminal: { command: "pi" },
    project_instructions: { files: ["AGENTS.md", "CLAUDE.md"] },
    sessions: { ...ALL_PENDING,
      discover: { via: "local_record", root: PI_SESSIONS, format: "internal", trust: "help" }, list: inApp("只有 `--resume` 选择器"),
      read: { via: "local_record", root: PI_SESSIONS, format: "internal", trust: "help" },
      resume: { via: "command", argv: ["--session", "{session_id}"], output: "interactive", trust: "help" },
      send: pending("`--mode rpc` 未核"),
      export: pending("`--export <file>` 存在（HTML），参数是文件不是会话号，占位符写不下") },
    checked: { on: "2026-11-05", version: "1.5.0" } },
  { id: "grok-build", display_name: "Grok Build", vendor: "xAI", surface: "cli", region: "global",
    detect: { commands: ["grok", "agent"], real_path_pattern: "(?:^|[/\\\\])\\.grok[/\\\\]|grok", ...VERSION_PROBE }, data_root: { base: "home", segments: [".grok"] },
    mcp_integration: true, terminal: { command: "grok" }, character_import: { config_root: { base: "home", segments: [".grok"] }, argv_template: ["{prompt}"] },
    project_instructions: { files: ["GROK.md", "AGENTS.md", "Agents.md", "AGENT.md", "CLAUDE.md", "Claude.md", "CLAUDE.local.md"], rule_directories: [{ path: ".grok/rules", extensions: [".md"] }] },
    sessions: {
      discover: gap("unverified", "`grok sessions list` 无 `--json` 标志，输出格式未核", "help", "export"),
      list: gap("unverified", "`grok sessions list` 无 `--json` 标志，输出格式未核", "help", "export"),
      read: { via: "command", argv: ["export", "{session_id}"], output: "text", trust: "help" },
      search: gap("unverified", "`grok sessions search` 无 `--json` 标志，输出格式未核", "help", "export"),
      running: gap("unverified", "公开资料未查到", "unverified", "export"),
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "help" },
      send: gap("unverified", "公开资料未查到", "unverified", "export"),
      stop: gap("unverified", "公开资料未查到", "unverified", "export"),
      export: { via: "command", argv: ["export", "{session_id}"], output: "text", trust: "help" } },
    checked: { on: "2026-11-15", version: "1.0.62" } },

  { id: "codex-ide", display_name: "Codex IDE 扩展", display_name_en: "Codex IDE Extension", vendor: "OpenAI", surface: "ide", region: "global", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "codex-desktop", display_name: "Codex 桌面", display_name_en: "Codex Desktop", vendor: "OpenAI", surface: "desktop", region: "global", data_root: null, sessions: ALL_PENDING, checked: { on: "2026-11-05", version: "0.166.0" } },
  { id: "codex-cloud", display_name: "Codex 云端任务", display_name_en: "Codex Cloud Tasks", vendor: "OpenAI", surface: "cloud", region: "global",
    sessions: { ...ALL_PENDING, discover: pending("`codex cloud list` 存在，输出格式未核"), list: pending("`codex cloud list` 存在，输出格式未核"),
      read: gap("not_offered", "`status`、`diff` 只有状态和差异，不是对话", "help"), resume: gap("not_offered", "只有把差异应用到本地", "help"),
      send: gap("not_offered", "`codex cloud exec` 是新任务，不算续接", "help") },
    checked: { on: "2026-11-05", version: "0.166.0" } },
  { id: "claude-code-desktop", display_name: "Claude Code 桌面", display_name_en: "Claude Code Desktop", vendor: "Anthropic", surface: "desktop", region: "global", data_root: null,
    sessions: { ...APP_ONLY, resume: inApp("官方说能恢复 CLI 会话，是否共用未实测") }, checked: CHECKED },
  { id: "claude-code-ide", display_name: "Claude Code VS Code", vendor: "Anthropic", surface: "ide", region: "global", data_root: null, sessions: APP_ONLY, checked: CHECKED },
  { id: "claude-code-web", display_name: "Claude Code 网页", display_name_en: "Claude Code Web", vendor: "Anthropic", surface: "cloud", region: "global", sessions: ALL_PENDING, checked: CHECKED },
  { id: "gemini-cli", session_feature: { rank: 3, glyph: "sparkle" }, session_adapter: "geminiCliAdapter", display_name: "Gemini CLI", vendor: "Google", surface: "cli", region: "global", detect: { commands: ["gemini"], ...VERSION_PROBE }, data_root: GEMINI_CHATS,
    project_instructions: { files: ["GEMINI.md", ".gemini/GEMINI.md"] },
    sessions: { ...ALL_PENDING, discover: { via: "local_record", root: GEMINI_CHATS, format: "internal", trust: "official" }, list: pending("`gemini --list-sessions` 存在，输出格式未查到"),
      read: { via: "local_record", root: GEMINI_CHATS, format: "internal", trust: "official" },
      // The UUID only: the list numbers change.
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "official" } },
    checked: { on: "2026-12-31", version: "0.74.1" } },
  { id: "antigravity-cli", display_name: "Antigravity 终端", display_name_en: "Antigravity CLI", vendor: "Google", surface: "cli", region: "global", data_root: null,
    sessions: { ...ALL_PENDING, discover: hidden(), list: inApp("`/resume`（第三方说法）", "third_party"), read: hidden(), resume: inApp("`/resume`（第三方说法）", "third_party") }, checked: CHECKED },
  { id: "antigravity-desktop", display_name: "Antigravity 桌面", display_name_en: "Antigravity Desktop", vendor: "Google", surface: "desktop", region: "global", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "copilot-cli", session_adapter: "copilotCliAdapter", display_name: "Copilot CLI", vendor: "GitHub", surface: "cli", region: "global", detect: { commands: ["copilot"], ...VERSION_PROBE }, data_root: COPILOT_SESSIONS,
    project_instructions: { files: [".github/copilot-instructions.md"], rule_directories: [{ path: ".github/instructions", extensions: [".md"] }] },
    sessions: { ...ALL_PENDING, discover: { via: "local_record", root: COPILOT_SESSIONS, format: "internal", trust: "official" }, list: inApp("只有 `--resume` 选择器"),
      read: { via: "local_record", root: COPILOT_SESSIONS, format: "internal", trust: "official" },
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "official" } },
    checked: { on: "2026-12-31", version: "1.0.129" }, tried: { on: "2026-12-31", versions: ["1.0.129"] } },
  { id: "copilot-ide", display_name: "Copilot IDE 会话", display_name_en: "Copilot IDE Sessions", vendor: "GitHub", surface: "ide", region: "global", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "copilot-coding-agent", session_adapter: "copilotCodingAgentAdapter", login_command: "gh auth refresh -h github.com -s repo", display_name: "Copilot 编码 Agent", display_name_en: "Copilot Coding Agent", vendor: "GitHub", surface: "cloud", region: "global", detect: { commands: ["gh"], ...VERSION_PROBE },
    sessions: { ...ALL_PENDING,
      discover: { via: "command", argv: ["agent-task", "list", "--json", "completedAt,createdAt,id,name,pullRequestNumber,pullRequestState,pullRequestTitle,pullRequestUrl,repository,state,updatedAt,user", "-L", "100"], output: "json", trust: "help" },
      list: { via: "command", argv: ["agent-task", "list", "--json", "completedAt,createdAt,id,name,pullRequestNumber,pullRequestState,pullRequestTitle,pullRequestUrl,repository,state,updatedAt,user", "-L", "100"], output: "json", trust: "help" },
      read: { via: "command", argv: ["agent-task", "view", "{session_id}", "--log"], output: "text", trust: "help" },
      resume: gap("not_offered", "官方没有续接云端任务的入口", "official") },
    checked: { on: "2026-11-15", version: "2.96.0" } },
  { id: "cursor-editor", display_name: "Cursor 编辑器", display_name_en: "Cursor Editor", vendor: "Cursor", surface: "ide", region: "global", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "cursor-cloud", display_name: "Cursor 云端 Agent", display_name_en: "Cursor Cloud Agent", vendor: "Cursor", surface: "cloud", region: "global",
    sessions: { ...ALL_PENDING, discover: lead("`GET /v0/agents`"), list: lead("`GET /v0/agents`"), read: lead("`/conversation`"), send: lead("followup"), stop: lead("stop") }, checked: CHECKED },
  { id: "kiro-cli", display_name: "Kiro CLI", vendor: "AWS", surface: "cli", region: "global", detect: { commands: ["kiro-cli"], ...VERSION_PROBE }, data_root: null,
    project_instructions: { rule_directories: [{ path: ".kiro/steering", extensions: [".md"] }] },
    sessions: { ...ALL_PENDING, discover: pending("`--list-sessions` 存在，输出格式未核"), list: pending("`--list-sessions` 存在，输出格式未核"), read: lead("`~/.kiro/sessions/`"),
      resume: { via: "command", argv: ["--resume-id", "{session_id}"], output: "interactive", trust: "official" }, send: pending("无头模式拿不到会话 ID（问题单）") },
    checked: CHECKED },
  { id: "kiro-ide", display_name: "Kiro IDE", vendor: "AWS", surface: "ide", region: "global", data_root: null, sessions: { ...PRIVATE_APP, export: pending() }, checked: CHECKED },
  { id: "devin-cloud", display_name: "Devin 云端", display_name_en: "Devin Cloud", vendor: "Cognition", surface: "cloud", region: "global",
    sessions: { ...ALL_PENDING, discover: gap("needs_account", "企业 API，接口没核完", "official"), list: gap("needs_account", "企业 API，接口没核完", "official"),
      read: gap("needs_account", "会话消息接口，要服务账号", "official"), resume: inApp("只在网页里") },
    checked: CHECKED },
  { id: "devin-desktop", display_name: "Devin Desktop", vendor: "Cognition", surface: "desktop", region: "global", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  // Cascade reportedly stopped on 2026-07-01; old records may still be on people's machines, so the row stays.
  { id: "windsurf-cascade", display_name: "Windsurf／Cascade（旧版）", display_name_en: "Windsurf / Cascade", vendor: "Cognition", surface: "ide", region: "global", data_root: null,
    project_instructions: { files: [".windsurfrules"], rule_directories: [{ path: ".windsurf/rules", extensions: [".md"] }] },
    sessions: { ...PRIVATE_APP, discover: hidden("加密 `.pb`（第三方说法）"), read: hidden("加密 `.pb`（第三方说法）") }, checked: CHECKED },
  { id: "junie-cli", display_name: "Junie CLI", vendor: "JetBrains", surface: "cli", region: "global", data_root: null,
    project_instructions: { files: [".junie/guidelines.md"] },
    sessions: { ...ALL_PENDING, discover: pending("`transcript.md`、`events.jsonl` 的根目录未写"), list: inApp("`/history`"), read: pending("`transcript.md`、`events.jsonl` 的根目录未写"),
      search: inApp("`/history`"), resume: inApp("`/history`") },
    checked: CHECKED },
  { id: "junie-ide", display_name: "Junie IDE", vendor: "JetBrains", surface: "ide", region: "global", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "droid", session_adapter: "droidAdapter", display_name: "Droid", vendor: "Factory", surface: "cli", region: "global", detect: { commands: ["droid"], ...VERSION_PROBE }, data_root: null,
    project_instructions: { files: ["AGENTS.md"] },
    sessions: { ...ALL_PENDING,
      discover: { via: "command", argv: ["search", "--json"], output: "json", trust: "official" }, list: inApp("`/sessions`"), read: pending("`-o json` 是运行输出"),
      search: { via: "command", argv: ["search", "--json", "{query}"], output: "json", trust: "official" },
      resume: { via: "command", argv: ["resume", "{session_id}"], output: "interactive", trust: "official" },
      send: { via: "command", argv: ["exec", "-s", "{session_id}"], output: "text", trust: "official" } },
    checked: CHECKED },
  { id: "amp", display_name: "Amp CLI", vendor: "Amp", surface: "cli", region: "global", detect: { commands: ["amp"], ...VERSION_PROBE }, data_root: null,
    project_instructions: { files: ["AGENTS.md"] },
    sessions: {
      discover: gap("unverified", "`amp threads list` 存在，输出格式未核", "unverified", "export"), list: gap("unverified", "`amp threads list` 存在，输出格式未核", "unverified", "export"),
      read: { via: "command", argv: ["threads", "markdown", "{session_id}"], output: "text", trust: "official" },
      search: gap("unverified", "`amp threads search` 存在，输出格式未核", "unverified", "export"), running: gap("unverified", "公开资料未查到", "unverified", "export"), resume: gap("unverified", "公开资料未查到", "unverified", "export"),
      send: gap("unverified", "公开资料未查到", "unverified", "export"), stop: gap("unverified", "公开资料未查到", "unverified", "export"),
      // The JSON goes to the thread's creator only.
      export: { via: "command", argv: ["threads", "export", "{session_id}"], output: "json", trust: "official" } },
    checked: CHECKED },
  { id: "amp-web", display_name: "Amp 网页", display_name_en: "Amp Web", vendor: "Amp", surface: "cloud", region: "global", sessions: { ...ALL_PENDING, export: inApp("网页里的导出") }, checked: CHECKED },

  { id: "qwen-code", session_adapter: "qwenCodeAdapter", display_name: "Qwen Code", vendor: "Alibaba", surface: "cli", region: "unspecified", detect: { commands: ["qwen"], ...VERSION_PROBE }, data_root: QWEN_PROJECTS,
    project_instructions: { files: ["QWEN.md"] },
    sessions: { ...ALL_PENDING,
      discover: { via: "local_record", root: QWEN_PROJECTS, format: "internal", trust: "repository" },
      list: gap("not_offered", "`qwen sessions list` 只列当前文件夹的会话", "official"),
      read: { via: "local_record", root: QWEN_PROJECTS, format: "internal", trust: "repository" },
      resume: { via: "command", argv: ["--resume", "{session_id}"], output: "interactive", trust: "help" }, export: inApp("`/export`") },
    checked: { on: "2026-12-31", version: "0.35.1" }, tried: { on: "2026-12-31", versions: ["0.35.1"] } },
  { id: "lingma", display_name: "通义灵码", display_name_en: "Tongyi Lingma", vendor: "Alibaba", surface: "ide", region: "unspecified", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "qoder", session_adapter: "qoderAdapter", display_name: "Qoder CLI（国际）", display_name_en: "Qoder CLI (Global)", vendor: "Qoder", surface: "cli", region: "global", detect: { commands: ["qodercli"], ...VERSION_PROBE }, data_root: QODER_PROJECTS,
    sessions: { ...ALL_PENDING, discover: { via: "local_record", root: QODER_PROJECTS, format: "internal", trust: "official" }, list: pending("`--list-sessions` 存在，输出格式未核"),
      read: { via: "local_record", root: QODER_PROJECTS, format: "internal", trust: "official" },
      resume: { via: "command", argv: ["-r", "{session_id}"], output: "interactive", trust: "official" } },
    checked: CHECKED },
  { id: "qoder-ide", display_name: "Qoder IDE（国际）", display_name_en: "Qoder IDE (Global)", vendor: "Qoder", surface: "ide", region: "global", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  // Whether it shares sessions with the international build is not written anywhere; taken as not shared.
  { id: "qoder-cn", session_feature: { rank: 5, glyph: "magnifier" }, session_adapter: "qoderAdapter", display_name: "Qoder CLI（国内）", display_name_en: "Qoder CLI (CN)", vendor: "Qoder", surface: "cli", region: "cn", detect: { commands: ["qodercn"], ...VERSION_PROBE }, data_root: QODER_CN_PROJECTS,
    sessions: { ...ALL_PENDING, discover: { via: "local_record", root: QODER_CN_PROJECTS, format: "internal", trust: "official" }, list: pending("`qodercn --list-sessions` 存在，JSON 输出未写"),
      read: { via: "local_record", root: QODER_CN_PROJECTS, format: "internal", trust: "official" },
      resume: { via: "command", argv: ["-r", "{session_id}"], output: "interactive", trust: "official" } },
    checked: { on: "2026-11-15" } },
  { id: "qoder-cn-ide", display_name: "Qoder IDE（国内）", display_name_en: "Qoder IDE (CN)", vendor: "Qoder", surface: "ide", region: "cn", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "codebuddy", session_adapter: "codebuddyAdapter", display_name: "CodeBuddy Code（国际）", display_name_en: "CodeBuddy Code (Global)", vendor: "Tencent", surface: "cli", region: "global", detect: { commands: ["codebuddy"], ...VERSION_PROBE }, data_root: CODEBUDDY_PROJECTS,
    sessions: { ...ALL_PENDING, discover: { via: "local_record", root: CODEBUDDY_PROJECTS, format: "internal", trust: "official" }, list: pending("列表命令未查到"),
      read: { via: "local_record", root: CODEBUDDY_PROJECTS, format: "internal", trust: "official" },
      resume: { via: "command", argv: ["-r", "{session_id}"], output: "interactive", trust: "official" } },
    checked: { on: "2026-12-31", version: "2.192.0" }, tried: { on: "2026-12-31", versions: ["2.192.0"] } },
  { id: "codebuddy-cn", display_name: "CodeBuddy（国内）", display_name_en: "CodeBuddy (CN)", vendor: "Tencent", surface: "cli", region: "cn", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "codebuddy-ide", display_name: "CodeBuddy IDE", vendor: "Tencent", surface: "ide", region: "unspecified", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "trae", display_name: "TRAE（国际）", display_name_en: "TRAE (Global)", vendor: "ByteDance", surface: "ide", region: "global", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "trae-cn", display_name: "TRAE（国内）", display_name_en: "TRAE (CN)", vendor: "ByteDance", surface: "ide", region: "cn", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "solo", display_name: "SOLO（国际）", display_name_en: "SOLO (Global)", vendor: "ByteDance", surface: "desktop", region: "global", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "solo-cn", display_name: "SOLO（国内）", display_name_en: "SOLO (CN)", vendor: "ByteDance", surface: "desktop", region: "cn", data_root: null, sessions: PRIVATE_APP, checked: CHECKED },
  { id: "kimi-code", session_feature: { rank: 4, glyph: "monogram-k" }, session_adapter: "kimiCodeAdapter", display_name: "Kimi Code", vendor: "Moonshot", surface: "cli", region: "unspecified", detect: { commands: ["kimi"], ...VERSION_PROBE }, data_root: KIMI_SESSIONS,
    sessions: { ...ALL_PENDING,
      discover: { via: "local_record", root: KIMI_SESSIONS, format: "internal", trust: "official" },
      list: inApp("`/sessions`"), read: { via: "local_record", root: KIMI_SESSIONS, format: "internal", trust: "official" },
      resume: { via: "command", argv: ["--session", "{session_id}"], output: "interactive", trust: "official" },
      send: pending("`kimi acp`、Server API 未核"), export: pending("`kimi export <id>` 给的是 ZIP") },
    checked: { on: "2026-12-31", version: "2.12.0" }, tried: { on: "2026-12-31", versions: ["2.12.0"] } },
  // Its app carries a stdio service that lists sessions. It gives what was said only in a session it has opened, and opening one starts the project's own plugins and hooks.
  { id: "zcode", display_name: "ZCode", vendor: "Z.ai", surface: "desktop", region: "unspecified", data_root: null,
    sessions: { ...PRIVATE_APP, read: gap("interactive_only", "要先打开会话才给内容，打开会启动项目里的插件和钩子", "help"), export: pending() }, checked: { on: "2026-12-31", version: "4.2.4" } },
  { id: "minimax-code", session_adapter: "minimaxCodeAdapter", display_name: "MiniMax Code", vendor: "MiniMax", surface: "cli", region: "unspecified", detect: { commands: ["mcode"], ...VERSION_PROBE }, data_root: MINIMAX_HOME,
    sessions: { ...ALL_PENDING,
      discover: { via: "local_record", root: MINIMAX_HOME, format: "internal", trust: "official" }, list: inApp("`/sessions`"),
      read: { via: "local_record", root: MINIMAX_HOME, format: "internal", trust: "official" }, search: inApp("`/sessions`"),
      resume: { via: "command", argv: ["--session", "{session_id}"], output: "interactive", trust: "official" } },
    checked: CHECKED },
  { id: "minimax-agent", display_name: "MiniMax 开发 Agent", display_name_en: "MiniMax Agent", vendor: "MiniMax", surface: "cloud", region: "unspecified", sessions: ALL_PENDING, checked: CHECKED },
  { id: "comate", display_name: "文心快码 Comate", display_name_en: "Wenxin Comate", vendor: "Baidu", surface: "ide", region: "unspecified", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "zulu", display_name: "Zulu", vendor: "Baidu", surface: "ide", region: "unspecified", data_root: null, sessions: ALL_PENDING, checked: CHECKED },
  { id: "codearts-agent", display_name: "CodeArts 代码智能体", display_name_en: "CodeArts Agent", vendor: "Huawei", surface: "cli", region: "unspecified", data_root: null,
    sessions: { ...ALL_PENDING, resume: pending("有 `codearts run`，会话命令未查到") }, checked: CHECKED },
] as const satisfies readonly (ExternalToolEntry & ({ terminal?: undefined } | ResumedByCommand))[];

/** Expose only the literal identifiers; the tool descriptions and format examples stay out of public .d.ts files. */
type CatalogEntry<Id extends string, Adapter extends string> = ExternalToolEntry & { id: Id; session_adapter?: Adapter };
function catalogEntries<const Id extends string, const Adapter extends string>(rows: readonly CatalogEntry<Id, Adapter>[]): readonly CatalogEntry<Id, Adapter>[] {
  return rows;
}
export const EXTERNAL_TOOLS = catalogEntries(REGISTER);
export type ExternalToolId = (typeof EXTERNAL_TOOLS)[number]["id"];
export type ExternalSessionAdapterName = NonNullable<(typeof EXTERNAL_TOOLS)[number]["session_adapter"]>;

function idsOf<Id extends string>(rows: readonly { id: Id }[]): readonly Id[] {
  return rows.map(row => row.id);
}
const idsByField = {
  detect: idsOf(REGISTER.filter(tool => "detect" in tool)),
  terminal: idsOf(REGISTER.filter(tool => "terminal" in tool)),
  character_import: idsOf(REGISTER.filter(tool => "character_import" in tool)),
  mcp_integration: idsOf(REGISTER.filter(tool => "mcp_integration" in tool)),
};
type ExternalToolField = keyof typeof idsByField;
type IdsWith<Key extends ExternalToolField> = (typeof idsByField)[Key][number];

type ResumedByCommand = { sessions: { resume: Extract<ExternalToolAccess, { via: "command" }> } };
export type ExternalToolRow<Id extends ExternalToolId = ExternalToolId> = ExternalToolEntry & { id: Id; session_adapter?: ExternalSessionAdapterName }
  & { [Field in ExternalToolField as [Id] extends [IdsWith<Field>] ? Field : never]-?: NonNullable<ExternalToolEntry[Field]> }
  & ([Id] extends [IdsWith<"terminal">] ? ResumedByCommand : unknown);

/** The ids of the rows that have the field, in register order. */
export const externalToolIdsWith = <Key extends ExternalToolField>(key: Key): (typeof idsByField)[Key] => idsByField[key];

/**
 * One row by id; the fields its id is known to have come typed as present. An id that is not
 * in the register (a runtime named in a grant or a stored row, read as an id) finds nothing, as before: callers holding such a string check.
 */
export function externalTool<Id extends ExternalToolId>(id: Id): ExternalToolRow<Id>;
export function externalTool(id: string): ExternalToolRow | undefined;
export function externalTool(id: string): ExternalToolRow | undefined {
  return EXTERNAL_TOOLS.find(tool => tool.id === id);
}

#!/usr/bin/env node
// Agent Token & Time Efficiency Audit (Decision 85).
// Inspects local Claude Code / agent JSONL session logs (Node built-ins only, zero deps, <1s)
// to report cost-weighted token share, tool wall-clock time across 12 categories, and 6 concrete
// Waste Red-Flag Detectors calibrated from Batch 113's forensic audit.
//
//   node scripts/dev-efficiency-audit.mjs [--hours <n>] [--dir <path>] [--json] [--strict] [--help]
//
// Exit codes:
//   0  completed (default non-blocking even when red flags trigger; also 0 when no local logs exist)
//   1  red flags detected AND --strict was passed
//   2  invalid CLI arguments
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { isMainScript } from "./script-paths.mjs";

export const CATEGORIES = [
  "code_edit",
  "code_read",
  "test_run",
  "test_read",
  "test_edit",
  "build_gate",
  "git_sync_pr",
  "git_inspect",
  "ci_pr_wait",
  "docs_coord",
  "agent_coord",
  "other",
];

export const DIRECT_DEV_CATEGORIES = ["code_edit", "code_read"];
export const TEST_BUILD_CATEGORIES = ["test_edit", "test_read", "test_run", "build_gate"];
export const NON_DEV_CATEGORIES = ["git_sync_pr", "git_inspect", "ci_pr_wait", "docs_coord", "agent_coord"];

export const TOKEN_WEIGHTS = {
  input: 1,
  cacheCreate: 1.25,
  cacheRead: 0.1,
  output: 5,
};

export const WALL_CLAMP_MAX_SEC = 3600;

export const THRESHOLDS = {
  heavyTestRunCalls: 15,
  machineSlotWallSec: 1800,
  fullPnpmBuildCalls: 5,
  ghPollCalls: 10,
  bashSleepSec: 120,
  gitMutCalls: 20,
  gitInspectCalls: 80,
  coordMsgCalls: 20,
  issue1743Edits: 2,
  nonDevRatioPct: 40,
  nonDevMinToolCalls: 10,
};

const SINK_ADVICE = {
  ci_pr_wait: "stop polling CI/PRs and sleep loops; push/enqueue and fire-and-switch",
  git_sync_pr: "check hub-file locks upfront and batch changes into cohesive lane PRs",
  git_inspect: "stop repetitive git status/diff/log polling; inspect once per milestone",
  agent_coord: "assign disjoint directories with a <=50-line lane brief; cut chatty messages",
  docs_coord: "keep coordination notes minimal and eliminate #1743 double-entry",
};

const USAGE = [
  "usage: dev-efficiency-audit.mjs [--hours <n>] [--dir <path>] [--json] [--strict] [--help]",
  "",
  "Options:",
  "  --hours <n>   Lookback window in hours (default: 24)",
  "  --dir <path>  Log directory or JSONL file (default: ~/.claude/projects filtered to *molis-work*)",
  "  --json        Emit structured JSON report",
  "  --strict      Exit 1 if any red flag is triggered (default exits 0)",
  "  --help, -h    Show this help message",
].join("\n");

// ---- CLI argument parsing --------------------------------------------------------------------------------------------------

export function parseCliArgs(argv) {
  const options = {
    hours: 24,
    dir: null,
    explicitDir: false,
    json: false,
    strict: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (raw === "--help" || raw === "-h") {
      options.help = true;
      return options;
    }
    const [flag, inline] = raw.split(/=(.*)/s);
    if (flag === "--json" && inline === undefined) {
      options.json = true;
    } else if (flag === "--strict" && inline === undefined) {
      options.strict = true;
    } else if (flag === "--hours") {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--hours requires a positive number\n${USAGE}`);
      }
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`--hours must be a positive number, got "${value}"\n${USAGE}`);
      }
      options.hours = parsed;
    } else if (flag === "--dir") {
      const value = inline ?? argv[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`--dir requires a path\n${USAGE}`);
      }
      options.dir = value;
      options.explicitDir = true;
    } else {
      throw new Error(`unknown argument "${raw}"\n${USAGE}`);
    }
  }
  return options;
}

// ---- Tool classification & signal extraction -------------------------------------------------------------------------------

const TEST_PATH_RE = /(?:^|[/\\\s"'=])(?:tests?[/\\]|__tests__[/\\])|\.(?:test|spec)\.[cm]?[jt]sx?(?:$|["'\s:])|tests\/ci-product-subset\.txt/i;
const DOC_PATH_RE = /(?:^|[/\\\s"'=])(?:docs|specs)[/\\]|\.(?:md|mdx)(?:$|["'\s:])|MEMORY\.md|scratchpad\/handoff|side-session-notes/i;
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "replace_file_content", "write_to_file"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "Find", "View", "view_file", "grep_search", "find_by_name"]);
const COORD_MSG_TOOLS = new Set([
  "SendMessage",
  "update_plan",
  "mcp__ccd_session_mgmt__send_message",
  "mcp__ccd_turn__update_plan",
]);
const AGENT_COORD_TOOLS = new Set([
  ...COORD_MSG_TOOLS,
  "Agent",
  "Task",
  "TaskCreate",
  "TaskUpdate",
  "TaskList",
  "TaskGet",
  "TaskOutput",
  "TaskStop",
  "TodoWrite",
  "TodoRead",
  "TeamCreate",
  "TeamDelete",
  "SubagentHandback",
  "AskUserQuestion",
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
  "ToolSearch",
  "Monitor",
  "Skill",
  "SlashCommand",
]);

const GH_POLL_RE = /\bgh\s+(?:pr\s+(?:view|checks)|run\s+(?:view|list|watch))\b/g;
const CI_WAIT_RE = /\bgh\s+(?:pr\s+(?:view|checks|list|status)|run\s+(?:view|list|watch))\b|\bgh\s+api\b[^\n;|&]*(?:\/actions\/|\/check-runs|\/statuses)/;
const SLEEP_ARG_RE = /\bsleep\s+(\d+(?:\.\d+)?)\b/g;
const LOOP_RE = /\b(?:while|until|for)\b/;
const ISSUE_1743_EDIT_RE = /\bgh\s+issue\s+(?:edit|comment)\s+(?:#)?1743\b|\bgh\s+api\b[^\n;|&]*\/issues\/1743(?:\/comments|\b[^\n;|&]*(?:-X\s*(?:PATCH|POST)|--method\s*(?:PATCH|POST)|-[fF]\s|--input\b))/;
const GH_ISSUE_RE = /\bgh\s+issue\b|\bgh\s+api\b[^\n;|&]*\/issues\//;
const TEST_RUN_RE = /\b(?:node\s+--test\b|scripts\/run-tests\.mjs\b|scripts\/ci-product-subset\.mjs\b|scripts\/affected-tests\.mjs\b[^\n;|&]*--run\b|scripts\/machine-slot\.mjs\s+run\s+test\b|pnpm\s+(?:run\s+)?test(?::[\w:-]+)?(?:\s|$|&|;|\|)|pnpm\s+--filter\b[^\n;|&]*\btest(?::[\w:-]+)?(?:\s|$|&|;|\|)|cargo\s+test\b|vitest\b|jest\b|pytest\b|playwright\b)/;
const BUILD_GATE_RE = /\b(?:pnpm\s+(?:run\s+)?(?:build(?::[\w:-]+)?|workspace:(?:build|typecheck|verify|check|clean)|typecheck(?::[\w:-]+)?|lint|boundary:(?:check|test)(?::[\w:-]+)?|health:check|secrets:check|page-assets:check|install|i)(?:\s|$|&|;|\|)|pnpm\s+--filter\b[^\n;|&]*\b(?:build|typecheck|lint)\b|scripts\/(?:check-health-gates|check-package-boundaries|check-secrets|affected-tests|build-workspace|generate-plugin-registry|gates\/|machine-slot\.mjs\s+run\s+(?:build|health))|tsc\b|biome\b|esbuild\b|cargo\s+(?:build|check|clippy)\b)/;
const FULL_PNPM_BUILD_RE = /(?:^|[;&|\n]\s*|\$\(\s*)(?:[A-Z_][A-Z0-9_]*=[^\s]+\s+)*pnpm\s+(?:run\s+)?(?:build(?::(?:all|clean|run))?|workspace:build)(?:\s|$|[;&|)])/g;
const BUILD_WORKSPACE_SCRIPT_RE = /\bnode\s+scripts\/build-workspace\.mjs\b/g;
const GIT_MUT_SUBCMD_RE = /(?:^|[;&|\n]\s*|\$\(\s*)git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:no-pager|git-dir=\S+|work-tree=\S+)))*\s+(merge|rebase|fetch|push)\b/g;
const GIT_INSP_SUBCMD_RE = /(?:^|[;&|\n]\s*|\$\(\s*)git(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:no-pager|git-dir=\S+|work-tree=\S+)))*\s+(status|diff|log)\b/g;
const GIT_ANY_MUT_RE = /\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager))*\s+(?:merge|rebase|fetch|pull|push|commit|cherry-pick|checkout|switch|branch|worktree|stash|reset|add|restore|rm|clean|tag|clone)\b|\bgh\s+pr\s+(?:create|merge|edit|close|reopen|ready|review|comment)\b/;
const GIT_ANY_INSP_RE = /\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager))*\s+(?:status|diff|log|show|rev-parse|rev-list|merge-base|ls-files|blame|shortlog|describe|remote|config)\b/;
const GIT_GREP_RE = /\bgit(?:\s+(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--no-pager))*\s+grep\b/;
const BASH_EDIT_RE = /\bsed\s+-i\b|write_text\(|open\([^)]*,\s*['"]w['"]\)|\btee\s+|\bcat\s+>{1,2}\s*\S/;
const BASH_READ_RE = /\b(?:rg|grep|cat|head|tail|sed\s+-n|awk|ls|find|wc|nl)\b/;
const TMP_TASK_READ_RE = /\/(?:private\/)?tmp\/claude-[^/\s]+\/(?:tasks|-[^\s]+)\b/;

function countMatches(text, regex) {
  regex.lastIndex = 0;
  let n = 0;
  while (regex.exec(text) !== null) n++;
  return n;
}

/** True when a Bash command runs a fast single-file `node --test <one-file>` (T0 fast path). */
export function isFastSingleNodeTest(cmd) {
  if (!cmd || !/\bnode\s+--test\b/.test(cmd)) return false;
  if (/scripts\/(?:run-tests|machine-slot|ci-product-subset)\.mjs|\bpnpm\s+(?:run\s+)?test\b/.test(cmd)) return false;
  const match = /\bnode\s+--test\b([^\n;|&]*)/.exec(cmd);
  if (!match) return false;
  const tail = match[1].trim();
  if (!tail || tail.includes("*")) return false;
  const tokens = tail.split(/\s+/).filter(Boolean);
  const fileArgs = [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.startsWith("-")) {
      // Flags like --test-name-pattern <val> take a value argument; skip it if separate.
      if (/^--(?:test-name-pattern|test-reporter|test-reporter-destination|test-concurrency|test-shard|import|loader|conditions|require)$/.test(tok)) {
        i++;
      }
      continue;
    }
    fileArgs.push(tok);
  }
  return fileArgs.length === 1;
}

/** Extract parsed sleep seconds from a Bash command (plus loop marker). */
function extractSleepInfo(cmd) {
  SLEEP_ARG_RE.lastIndex = 0;
  let parsedSec = 0;
  let match;
  while ((match = SLEEP_ARG_RE.exec(cmd)) !== null) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0) parsedSec += n;
  }
  return { parsedSec, isLoop: parsedSec > 0 && LOOP_RE.test(cmd) };
}

/**
 * Classify a single tool_use invocation into one of the 12 categories and extract waste signals.
 */
export function classifyToolCall(name, input = {}) {
  const toolName = typeof name === "string" ? name : "";
  const fp = String(input.file_path ?? input.path ?? input.notebook_path ?? input.pattern ?? "");
  const signals = {
    isHeavyTestRun: false,
    isFastSingleNodeTest: false,
    isMachineSlot: false,
    fullPnpmBuilds: 0,
    ghPollCalls: 0,
    sleepParsedSec: 0,
    sleepIsLoop: false,
    gitMutCalls: 0,
    gitInspectCalls: 0,
    coordMsgCalls: 0,
    issue1743Edits: 0,
  };

  if (EDIT_TOOLS.has(toolName)) {
    if (TEST_PATH_RE.test(fp)) return { category: "test_edit", signals };
    if (DOC_PATH_RE.test(fp)) return { category: "docs_coord", signals };
    return { category: "code_edit", signals };
  }

  if (READ_TOOLS.has(toolName)) {
    if (TEST_PATH_RE.test(fp)) return { category: "test_read", signals };
    if (DOC_PATH_RE.test(fp)) return { category: "docs_coord", signals };
    return { category: "code_read", signals };
  }

  if (toolName.startsWith("mcp__ccd_pr__")) {
    if (toolName === "mcp__ccd_pr__get_status") signals.ghPollCalls = 1;
    return { category: "ci_pr_wait", signals };
  }

  if (COORD_MSG_TOOLS.has(toolName)) {
    signals.coordMsgCalls = 1;
    return { category: "agent_coord", signals };
  }

  if (
    AGENT_COORD_TOOLS.has(toolName) ||
    toolName.startsWith("mcp__ccd_session") ||
    toolName.startsWith("mcp__ccd_turn__") ||
    toolName.startsWith("mcp__claude-artifacts__")
  ) {
    return { category: "agent_coord", signals };
  }

  // GitHub MCP issue mutation on #1743
  if (/issue/i.test(toolName) && /(?:edit|update|comment)/i.test(toolName)) {
    if (String(input.issue_number ?? input.number ?? "") === "1743") {
      signals.issue1743Edits = 1;
    }
    return { category: "docs_coord", signals };
  }

  if (toolName === "Bash" || toolName === "run_command" || toolName === "shell") {
    const cmd = String(input.command ?? input.CommandLine ?? "");

    // Signals are measured across the whole command string so chained commands never hide waste.
    signals.ghPollCalls = countMatches(cmd, GH_POLL_RE);
    const sleepInfo = extractSleepInfo(cmd);
    signals.sleepParsedSec = sleepInfo.parsedSec;
    signals.sleepIsLoop = sleepInfo.isLoop;
    signals.fullPnpmBuilds =
      countMatches(cmd, FULL_PNPM_BUILD_RE) + countMatches(cmd, BUILD_WORKSPACE_SCRIPT_RE);
    signals.gitMutCalls = countMatches(cmd, GIT_MUT_SUBCMD_RE);
    signals.gitInspectCalls = countMatches(cmd, GIT_INSP_SUBCMD_RE);
    if (ISSUE_1743_EDIT_RE.test(cmd)) signals.issue1743Edits = 1;
    if (
      /scripts\/machine-slot\.mjs\b|\bmachine-slot\b/.test(cmd) ||
      (/scripts\/run-tests\.mjs\b/.test(cmd) && !/MOLIS_WORK_SLOT\s*=\s*off\b/.test(cmd))
    ) {
      signals.isMachineSlot = true;
    }

    // Category priority order.
    if (CI_WAIT_RE.test(cmd) || (sleepInfo.parsedSec > 0 && (sleepInfo.isLoop || sleepInfo.parsedSec >= 5 || /^\s*sleep\s+\d+/.test(cmd)))) {
      return { category: "ci_pr_wait", signals };
    }
    if (GH_ISSUE_RE.test(cmd)) {
      return { category: "docs_coord", signals };
    }
    if (TEST_RUN_RE.test(cmd)) {
      if (isFastSingleNodeTest(cmd)) {
        signals.isFastSingleNodeTest = true;
      } else {
        signals.isHeavyTestRun = true;
      }
      return { category: "test_run", signals };
    }
    if (BUILD_GATE_RE.test(cmd)) {
      return { category: "build_gate", signals };
    }
    if (GIT_ANY_MUT_RE.test(cmd)) {
      return { category: "git_sync_pr", signals };
    }
    if (GIT_GREP_RE.test(cmd)) {
      if (TEST_PATH_RE.test(cmd)) return { category: "test_read", signals };
      if (DOC_PATH_RE.test(cmd)) return { category: "docs_coord", signals };
      return { category: "code_read", signals };
    }
    if (GIT_ANY_INSP_RE.test(cmd)) {
      return { category: "git_inspect", signals };
    }
    if (BASH_EDIT_RE.test(cmd)) {
      if (TEST_PATH_RE.test(cmd)) return { category: "test_edit", signals };
      if (DOC_PATH_RE.test(cmd)) return { category: "docs_coord", signals };
      return { category: "code_edit", signals };
    }
    if (BASH_READ_RE.test(cmd)) {
      if (TMP_TASK_READ_RE.test(cmd)) return { category: "other", signals };
      if (TEST_PATH_RE.test(cmd)) return { category: "test_read", signals };
      if (DOC_PATH_RE.test(cmd)) return { category: "docs_coord", signals };
      return { category: "code_read", signals };
    }
    if (DOC_PATH_RE.test(cmd)) {
      return { category: "docs_coord", signals };
    }
    return { category: "other", signals };
  }

  return { category: "other", signals };
}

// ---- Fast buffer-level JSONL line extraction (for multi-hundred-MB Claude Code logs) ---------------------------------------

const B_PARENT_PREFIX = Buffer.from('{"parentUuid":');
const B_TYPE_ASST = Buffer.from('"type":"assistant"');
const B_TYPE_USER = Buffer.from('"type":"user"');
const B_TYPE_KEY = Buffer.from('"type":"');
const B_MSG_KEY = Buffer.from('"message":{');
const B_TS = Buffer.from('"timestamp"');
const B_TOOL_UID = Buffer.from('"tool_use_id"');
const B_TOOL_USE = Buffer.from('"type":"tool_use"');
const B_USAGE = Buffer.from('"usage":{');
const B_WIRE = Buffer.from('"wireToolInputs"');
const B_K_ID = Buffer.from('"id":"');
const B_K_NAME = Buffer.from('"name":"');
const B_K_CMD = Buffer.from('"command":');
const B_K_FP = Buffer.from('"file_path":');
const B_K_PATH = Buffer.from('"path":');
const B_K_NB = Buffer.from('"notebook_path":');
const B_K_PAT = Buffer.from('"pattern":');
const B_K_ISSUE_NUM = Buffer.from('"issue_number":');

function readJsonStringAt(buf, quoteIdx, maxEnd) {
  let i = quoteIdx + 1;
  let hasEscape = false;
  while (i < maxEnd) {
    const b = buf[i];
    if (b === 34) {
      const raw = buf.subarray(quoteIdx, i + 1).toString("utf8");
      if (!hasEscape) return raw.slice(1, -1);
      try {
        return JSON.parse(raw);
      } catch {
        return raw.slice(1, -1);
      }
    }
    if (b === 92) {
      hasEscape = true;
      i += 2;
      continue;
    }
    i++;
  }
  return null;
}

function readNamedJsonString(buf, from, to, keyBuf) {
  const idx = buf.indexOf(keyBuf, from);
  if (idx === -1 || idx >= to) return null;
  let p = idx + keyBuf.length;
  while (p < to && (buf[p] === 32 || buf[p] === 9)) p++;
  if (p < to && buf[p] === 34) return readJsonStringAt(buf, p, to);
  return null;
}

function readIntField(str, key) {
  const idx = str.indexOf(key);
  if (idx === -1) return 0;
  let p = idx + key.length;
  while (p < str.length && (str.charCodeAt(p) === 32 || str.charCodeAt(p) === 58)) p++;
  let end = p;
  while (end < str.length) {
    const c = str.charCodeAt(end);
    if (c < 48 || c > 57) break;
    end++;
  }
  return end > p ? Number(str.slice(p, end)) : 0;
}

function extractIsoTimestampFromRange(buf, from, to) {
  const rel = buf.subarray(from, to).indexOf(B_TS);
  if (rel === -1) return null;
  const tsIdx = from + rel;
  const sub = buf.subarray(tsIdx, Math.min(to, tsIdx + 52)).toString("latin1");
  const match = /"timestamp"\s*:\s*"([^"]+)"/.exec(sub);
  return match ? match[1] : null;
}

const B_START_TYPE_ASST = Buffer.from('{"type":"assistant"');
const B_START_TYPE_USER = Buffer.from('{"type":"user"');
const B_START_TYPE_KEY = Buffer.from('{"type":"');

function bufferStartsWith(buf, offset, end, prefix) {
  if (end - offset < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (buf[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function startsWithNonConversationType(buf, start, end) {
  // Fast O(1) skip for lines starting with {"type":"<anything except assistant or user>"}
  if (!bufferStartsWith(buf, start, end, B_START_TYPE_KEY)) return false;
  return !bufferStartsWith(buf, start, end, B_START_TYPE_ASST) && !bufferStartsWith(buf, start, end, B_START_TYPE_USER);
}

function isCompactClaudeLine(buf, start, end) {
  if (end - start < B_PARENT_PREFIX.length + 10) return false;
  for (let i = 0; i < B_PARENT_PREFIX.length; i++) {
    if (buf[start + i] !== B_PARENT_PREFIX[i]) return false;
  }
  // Ensure line ends with '}' (ignoring trailing CR/spaces) so truncated JSON falls back to JSON.parse -> malformed
  let last = end - 1;
  while (last > start && (buf[last] === 13 || buf[last] === 32 || buf[last] === 9)) last--;
  return buf[last] === 125;
}

// ---- Log discovery ---------------------------------------------------------------------------------------------------------

export function defaultProjectsDir() {
  return path.join(homedir(), ".claude", "projects");
}

function discoverJsonlFiles(targetPath, { cutoffMs, filterProject }) {
  if (!targetPath || !existsSync(targetPath)) return [];
  let st;
  try {
    st = statSync(targetPath);
  } catch {
    return [];
  }
  if (st.isFile()) {
    return targetPath.endsWith(".jsonl") && st.mtimeMs >= cutoffMs ? [targetPath] : [];
  }
  if (!st.isDirectory()) return [];

  const files = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth === 0 && filterProject && !entry.name.toLowerCase().includes(filterProject)) continue;
        if (depth < 6) walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
        try {
          if (statSync(fullPath).mtimeMs >= cutoffMs) files.push(fullPath);
        } catch {
          // Ignore raced/disappeared log files
        }
      }
    }
  };
  walk(targetPath, 0);
  return files;
}

// ---- Core analysis engine --------------------------------------------------------------------------------------------------

function createCollector(cutoffMs) {
  return {
    cutoffMs,
    cutoffIso: new Date(cutoffMs).toISOString(),
    messages: new Map(), // msgId -> { input, cacheCreate, cacheRead, output, seenToolIds: Set, tools: Array<{id, category, signals, tsMs}> }
    toolResults: new Map(), // toolUseId -> resultTsMs
    linesMalformed: 0,
  };
}

function recordAssistantObject(collector, obj, fallbackId) {
  if (!obj || obj.type !== "assistant" || !obj.message || typeof obj.message !== "object") return;
  const tsMs = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
  if (Number.isFinite(tsMs) && tsMs < collector.cutoffMs) return;

  const msg = obj.message;
  const msgId = typeof msg.id === "string" && msg.id ? msg.id : fallbackId;
  let rec = collector.messages.get(msgId);
  if (!rec) {
    rec = { input: 0, cacheCreate: 0, cacheRead: 0, output: 0, seenToolIds: new Set(), tools: [] };
    collector.messages.set(msgId, rec);
  }
  const usage = msg.usage && typeof msg.usage === "object" ? msg.usage : null;
  if (usage) {
    if (typeof usage.input_tokens === "number" && usage.input_tokens > rec.input) rec.input = usage.input_tokens;
    if (typeof usage.cache_creation_input_tokens === "number" && usage.cache_creation_input_tokens > rec.cacheCreate) {
      rec.cacheCreate = usage.cache_creation_input_tokens;
    }
    if (typeof usage.cache_read_input_tokens === "number" && usage.cache_read_input_tokens > rec.cacheRead) {
      rec.cacheRead = usage.cache_read_input_tokens;
    }
    if (typeof usage.output_tokens === "number" && usage.output_tokens > rec.output) rec.output = usage.output_tokens;
  }

  if (Array.isArray(msg.content)) {
    for (let i = 0; i < msg.content.length; i++) {
      const block = msg.content[i];
      if (!block || block.type !== "tool_use") continue;
      const toolId = typeof block.id === "string" && block.id ? block.id : `${msgId}#${rec.tools.length}`;
      if (rec.seenToolIds.has(toolId)) continue;
      rec.seenToolIds.add(toolId);
      const { category, signals } = classifyToolCall(block.name, block.input && typeof block.input === "object" ? block.input : {});
      rec.tools.push({ id: toolId, category, signals, tsMs });
    }
  }
}

function recordUserObject(collector, obj) {
  if (!obj || obj.type !== "user" || !obj.message || !Array.isArray(obj.message.content)) return;
  const tsMs = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
  if (!Number.isFinite(tsMs) || tsMs < collector.cutoffMs) return;
  for (const block of obj.message.content) {
    if (block && block.type === "tool_result" && typeof block.tool_use_id === "string" && block.tool_use_id) {
      const prev = collector.toolResults.get(block.tool_use_id);
      if (prev === undefined || tsMs < prev) collector.toolResults.set(block.tool_use_id, tsMs);
    }
  }
}

function processCompactClaudeLine(collector, buf, start, end, fallbackId) {
  const len = end - start;
  const headEnd = start + (len < 640 ? len : 640);
  const head = buf.subarray(start, headEnd);

  // 1. User tool_result line
  if (head.indexOf(B_TYPE_USER) !== -1) {
    if (head.indexOf(B_TOOL_UID) === -1) {
      if (len <= 640 || buf.subarray(headEnd, end).indexOf(B_TOOL_UID) === -1) return true;
    }
    const tailStart = len > 1600 ? end - 1600 : start;
    const slice = buf.subarray(start, end);
    let tsRel = slice.subarray(tailStart - start).indexOf(B_TS);
    if (tsRel !== -1) tsRel += tailStart - start;
    else tsRel = slice.lastIndexOf(B_TS);
    if (tsRel === -1) return false;
    const tsSub = slice.subarray(tsRel, Math.min(len, tsRel + 52)).toString("latin1");
    const tsMatch = /"timestamp"\s*:\s*"([^"]+)"/.exec(tsSub);
    if (!tsMatch) return false;
    if (tsMatch[1] < collector.cutoffIso) return true;
    const tsMs = Date.parse(tsMatch[1]);
    if (!Number.isFinite(tsMs)) return true;

    // In Claude user lines, message.content precedes top-level "timestamp"; cap scan there when possible.
    const uidScanEnd = tsRel > 0 ? tsRel : len;
    let pos = 0;
    while ((pos = slice.indexOf(B_TOOL_UID, pos)) !== -1 && pos < uidScanEnd) {
      const sub = slice.subarray(pos, Math.min(uidScanEnd, pos + 96)).toString("latin1");
      const m = /"tool_use_id"\s*:\s*"([^"]+)"/.exec(sub);
      if (m) {
        const prev = collector.toolResults.get(m[1]);
        if (prev === undefined || tsMs < prev) collector.toolResults.set(m[1], tsMs);
      }
      pos += 13;
    }
    return true;
  }

  // 2. Assistant line (skip non-message parentUuid lines like attachment/system/progress in O(1))
  const tailStart = len > 1600 ? end - 1600 : start;
  const tail = buf.subarray(tailStart, end);
  const isAsst = tail.indexOf(B_TYPE_ASST) !== -1 || head.indexOf(B_TYPE_ASST) !== -1;
  if (!isAsst) {
    // If head already has a non-assistant "type":"..." or no "message":{, it's attachment/system/progress: skip O(1).
    if (head.indexOf(B_TYPE_KEY) !== -1 || head.indexOf(B_MSG_KEY) === -1) return true;
    if (buf.subarray(start, end).indexOf(B_TYPE_ASST) === -1) return true;
  }

  let tsIso = extractIsoTimestampFromRange(buf, tailStart, end);
  if (!tsIso) tsIso = extractIsoTimestampFromRange(buf, start, headEnd);
  if (tsIso && tsIso < collector.cutoffIso) return true;
  const tsMs = tsIso ? Date.parse(tsIso) : NaN;

  const slice = buf.subarray(start, end);
  const msgIdIdx = head.indexOf(B_K_ID);
  const msgId = msgIdIdx !== -1 ? readJsonStringAt(head, msgIdIdx + 5, head.length) : fallbackId;
  if (!msgId) return false;

  const uIdx = slice.lastIndexOf(B_USAGE);
  if (uIdx === -1) return false;

  let rec = collector.messages.get(msgId);
  if (!rec) {
    rec = { input: 0, cacheCreate: 0, cacheRead: 0, output: 0, seenToolIds: new Set(), tools: [] };
    collector.messages.set(msgId, rec);
  }

  const uStr = slice.subarray(uIdx, Math.min(len, uIdx + 360)).toString("latin1");
  const inp = readIntField(uStr, '"input_tokens"');
  const cc = readIntField(uStr, '"cache_creation_input_tokens"');
  const cr = readIntField(uStr, '"cache_read_input_tokens"');
  const out = readIntField(uStr, '"output_tokens"');
  if (inp > rec.input) rec.input = inp;
  if (cc > rec.cacheCreate) rec.cacheCreate = cc;
  if (cr > rec.cacheRead) rec.cacheRead = cr;
  if (out > rec.output) rec.output = out;

  // Fast exit for thinking/text-only assistant lines with no tool_use blocks.
  let pos = slice.indexOf(B_TOOL_USE);
  if (pos === -1) return true;

  // Scan tool_use blocks strictly before wireToolInputs (which duplicates inputs in Claude Code logs).
  const wireIdx = slice.indexOf(B_WIRE, pos);
  const scanEnd = wireIdx !== -1 ? wireIdx : len;
  while (pos !== -1 && pos < scanEnd) {
    const nextPos = slice.indexOf(B_TOOL_USE, pos + 17);
    const blockEnd = nextPos !== -1 && nextPos < scanEnd ? nextPos : scanEnd;

    const idIdx = slice.indexOf(B_K_ID, pos);
    const rawToolId = idIdx !== -1 && idIdx < blockEnd ? readJsonStringAt(slice, idIdx + 5, blockEnd) : null;
    const toolId = rawToolId || `${msgId}#${rec.tools.length}`;

    if (!rec.seenToolIds.has(toolId)) {
      rec.seenToolIds.add(toolId);
      const nameIdx = slice.indexOf(B_K_NAME, pos);
      const name = nameIdx !== -1 && nameIdx < blockEnd ? readJsonStringAt(slice, nameIdx + 7, blockEnd) : "";
      const input = {};
      if (name === "Bash" || name === "run_command" || name === "shell") {
        const cmd = readNamedJsonString(slice, nameIdx !== -1 ? nameIdx : pos, blockEnd, B_K_CMD);
        if (cmd !== null) input.command = cmd;
      } else if (EDIT_TOOLS.has(name) || READ_TOOLS.has(name)) {
        const fp =
          readNamedJsonString(slice, nameIdx !== -1 ? nameIdx : pos, blockEnd, B_K_FP) ??
          readNamedJsonString(slice, nameIdx !== -1 ? nameIdx : pos, blockEnd, B_K_PATH) ??
          readNamedJsonString(slice, nameIdx !== -1 ? nameIdx : pos, blockEnd, B_K_NB) ??
          readNamedJsonString(slice, nameIdx !== -1 ? nameIdx : pos, blockEnd, B_K_PAT);
        if (fp !== null) input.file_path = fp;
      } else if (/issue/i.test(name)) {
        const issueIdx = slice.indexOf(B_K_ISSUE_NUM, pos);
        if (issueIdx !== -1 && issueIdx < blockEnd) {
          const sub = slice.subarray(issueIdx, Math.min(blockEnd, issueIdx + 32)).toString("latin1");
          const m = /"issue_number"\s*:\s*"?(\d+)"?/.exec(sub);
          if (m) input.issue_number = m[1];
        }
      }
      const { category, signals } = classifyToolCall(name, input);
      rec.tools.push({ id: toolId, category, signals, tsMs });
    }
    pos = slice.indexOf(B_TOOL_USE, pos + 17);
  }
  return true;
}

function processBuffer(collector, buf, sourceLabel) {
  let start = 0;
  let lineNo = 0;
  const bufLen = buf.length;
  while (start < bufLen) {
    let end = buf.indexOf(10, start);
    if (end === -1) end = bufLen;
    lineNo++;
    // Trim leading whitespace
    let s = start;
    while (s < end && (buf[s] === 32 || buf[s] === 9 || buf[s] === 13)) s++;
    let e = end;
    while (e > s && (buf[e - 1] === 32 || buf[e - 1] === 9 || buf[e - 1] === 13)) e--;

    if (e > s) {
      if (startsWithNonConversationType(buf, s, e)) {
        start = end + 1;
        continue;
      }
      if (isCompactClaudeLine(buf, s, e)) {
        const ok = processCompactClaudeLine(collector, buf, s, e, `${sourceLabel}:${lineNo}`);
        if (ok) {
          start = end + 1;
          continue;
        }
      }
      // Generic exact JSON.parse path (handles arbitrary JSON formatting, key ordering, and corrupt lines).
      try {
        const obj = JSON.parse(buf.subarray(s, e).toString("utf8"));
        if (obj && typeof obj === "object") {
          if (obj.type === "assistant") {
            recordAssistantObject(collector, obj, `${sourceLabel}:${lineNo}`);
          } else if (obj.type === "user") {
            recordUserObject(collector, obj);
          }
        }
      } catch {
        collector.linesMalformed++;
      }
    }
    start = end + 1;
  }
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

/**
 * Analyze local JSONL logs (directory path, single JSONL file path, or array of JSONL strings/objects).
 * Purely read-only; missing directories, empty logs, and malformed lines never throw.
 */
export function analyzeLogs(input, options = {}) {
  const t0 = performance.now();
  const hours = typeof options.hours === "number" && options.hours > 0 ? options.hours : 24;
  const nowMs = typeof options.nowMs === "number" && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const cutoffMs = nowMs - hours * 3600 * 1000;
  const filterProject = options.filterProject ?? null;

  const collector = createCollector(cutoffMs);
  let filesScanned = 0;
  let scannedDir = typeof input === "string" ? input : "<memory>";

  if (typeof input === "string") {
    const files = discoverJsonlFiles(input, { cutoffMs, filterProject });
    for (const file of files) {
      let buf;
      try {
        buf = readFileSync(file);
      } catch {
        continue;
      }
      filesScanned++;
      processBuffer(collector, buf, file);
    }
  } else if (Array.isArray(input)) {
    filesScanned = input.length > 0 ? 1 : 0;
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      if (typeof item === "string") {
        processBuffer(collector, Buffer.from(item, "utf8"), `mem:${i}`);
      } else if (Buffer.isBuffer(item)) {
        processBuffer(collector, item, `mem:${i}`);
      } else if (item && typeof item === "object") {
        if (item.type === "assistant") recordAssistantObject(collector, item, `mem:${i}`);
        else if (item.type === "user") recordUserObject(collector, item);
      }
    }
  }

  // Aggregate tokens & signals across deduplicated messages.
  const catTokens = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  const catWall = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  const catCalls = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));

  const signals = {
    heavy_test_run_calls: 0,
    fast_single_node_test_calls: 0,
    machine_slot_wall_sec: 0,
    full_pnpm_build_calls: 0,
    gh_poll_calls: 0,
    bash_sleep_sec: 0,
    git_mut_calls: 0,
    git_inspect_calls: 0,
    coord_msg_calls: 0,
    issue_1743_edits: 0,
  };

  let totalWeightedTokens = 0;
  let totalToolCalls = 0;
  let totalWallSec = 0;

  for (const rec of collector.messages.values()) {
    const weighted =
      rec.input * TOKEN_WEIGHTS.input +
      rec.cacheCreate * TOKEN_WEIGHTS.cacheCreate +
      rec.cacheRead * TOKEN_WEIGHTS.cacheRead +
      rec.output * TOKEN_WEIGHTS.output;
    totalWeightedTokens += weighted;

    if (rec.tools.length === 0) {
      catTokens.other += weighted;
      continue;
    }

    const share = weighted / rec.tools.length;
    for (const tool of rec.tools) {
      catTokens[tool.category] += share;
      catCalls[tool.category]++;
      totalToolCalls++;

      const sig = tool.signals;
      if (sig.isHeavyTestRun) signals.heavy_test_run_calls++;
      if (sig.isFastSingleNodeTest) signals.fast_single_node_test_calls++;
      signals.full_pnpm_build_calls += sig.fullPnpmBuilds;
      signals.gh_poll_calls += sig.ghPollCalls;
      signals.git_mut_calls += sig.gitMutCalls;
      signals.git_inspect_calls += sig.gitInspectCalls;
      signals.coord_msg_calls += sig.coordMsgCalls;
      signals.issue_1743_edits += sig.issue1743Edits;

      let toolWall = 0;
      const resultTs = collector.toolResults.get(tool.id);
      if (resultTs !== undefined && Number.isFinite(tool.tsMs)) {
        toolWall = Math.min(WALL_CLAMP_MAX_SEC, Math.max(0, (resultTs - tool.tsMs) / 1000));
        catWall[tool.category] += toolWall;
        totalWallSec += toolWall;
      }

      if (sig.isMachineSlot) {
        signals.machine_slot_wall_sec += toolWall;
      }
      if (sig.sleepParsedSec > 0) {
        signals.bash_sleep_sec += sig.sleepIsLoop ? Math.max(sig.sleepParsedSec, toolWall) : sig.sleepParsedSec;
      }
    }
  }

  signals.machine_slot_wall_sec = round1(signals.machine_slot_wall_sec);
  signals.bash_sleep_sec = round1(signals.bash_sleep_sec);

  const categories = {};
  for (const cat of CATEGORIES) {
    categories[cat] = {
      calls: catCalls[cat],
      weighted_tokens: Math.round(catTokens[cat]),
      token_pct: totalWeightedTokens > 0 ? round1((catTokens[cat] / totalWeightedTokens) * 100) : 0,
      wall_sec: round1(catWall[cat]),
      wall_pct: totalWallSec > 0 ? round1((catWall[cat] / totalWallSec) * 100) : 0,
    };
  }

  const sumTokenPct = (cats) =>
    totalWeightedTokens > 0
      ? round1((cats.reduce((acc, c) => acc + catTokens[c], 0) / totalWeightedTokens) * 100)
      : 0;
  const sumWallSec = (cats) => round1(cats.reduce((acc, c) => acc + catWall[c], 0));
  const sumWallPct = (cats) =>
    totalWallSec > 0 ? round1((cats.reduce((acc, c) => acc + catWall[c], 0) / totalWallSec) * 100) : 0;

  const direct_dev_token_pct = sumTokenPct(DIRECT_DEV_CATEGORIES);
  const direct_dev_wall_pct = sumWallPct(DIRECT_DEV_CATEGORIES);
  const direct_dev_wall_sec = sumWallSec(DIRECT_DEV_CATEGORIES);

  const test_build_token_pct = sumTokenPct(TEST_BUILD_CATEGORIES);
  const test_build_wall_pct = sumWallPct(TEST_BUILD_CATEGORIES);
  const test_build_wall_sec = sumWallSec(TEST_BUILD_CATEGORIES);

  const non_dev_token_pct = sumTokenPct(NON_DEV_CATEGORIES);
  const non_dev_wall_pct = sumWallPct(NON_DEV_CATEGORIES);
  const non_dev_wall_sec = sumWallSec(NON_DEV_CATEGORIES);

  const top_non_dev_sinks = NON_DEV_CATEGORIES.map((category) => ({
    category,
    calls: categories[category].calls,
    token_pct: categories[category].token_pct,
    wall_pct: categories[category].wall_pct,
    wall_sec: categories[category].wall_sec,
    advice: SINK_ADVICE[category],
  }))
    .filter((s) => s.calls > 0 || s.token_pct > 0 || s.wall_sec > 0)
    .sort((a, b) => Math.max(b.wall_pct, b.token_pct) - Math.max(a.wall_pct, a.token_pct) || b.wall_sec - a.wall_sec)
    .slice(0, 3);

  const analysis = {
    window_hours: hours,
    scanned_dir: scannedDir,
    filter_project: filterProject,
    files_scanned: filesScanned,
    lines_malformed: collector.linesMalformed,
    messages_deduped: collector.messages.size,
    total_tool_calls: totalToolCalls,
    total_weighted_tokens: Math.round(totalWeightedTokens),
    total_wall_sec: round1(totalWallSec),
    direct_dev_token_pct,
    direct_dev_wall_pct,
    direct_dev_wall_sec,
    test_build_token_pct,
    test_build_wall_pct,
    test_build_wall_sec,
    non_dev_token_pct,
    non_dev_wall_pct,
    non_dev_wall_sec,
    categories,
    signals,
    top_non_dev_sinks,
    elapsed_ms: Math.round(performance.now() - t0),
  };

  analysis.red_flags = detectRedFlags(analysis);
  return analysis;
}

// ---- 6 Waste Red-Flag Detectors --------------------------------------------------------------------------------------------

/**
 * Evaluate the 6 concrete Batch 113-calibrated Waste Red-Flag Detectors against an analysis result.
 */
export function detectRedFlags(analysis) {
  if (!analysis || !analysis.signals) return [];
  const s = analysis.signals;
  const flags = [];

  // 1. TEST_SPAM
  if (s.heavy_test_run_calls > THRESHOLDS.heavyTestRunCalls || s.machine_slot_wall_sec > THRESHOLDS.machineSlotWallSec) {
    const parts = [];
    if (s.heavy_test_run_calls > THRESHOLDS.heavyTestRunCalls) {
      parts.push(`${s.heavy_test_run_calls} heavy test_run calls (>${THRESHOLDS.heavyTestRunCalls})`);
    }
    if (s.machine_slot_wall_sec > THRESHOLDS.machineSlotWallSec) {
      parts.push(`machine-slot ${Math.round(s.machine_slot_wall_sec)}s (>${THRESHOLDS.machineSlotWallSec}s)`);
    }
    flags.push({
      code: "TEST_SPAM",
      severity: "warn",
      metric: parts.join(", "),
      advice: "Switch to T0 single-file `node --test` + `createIsolatedPluginHarness`.",
    });
  }

  // 2. BUILD_SPAM
  if (s.full_pnpm_build_calls > THRESHOLDS.fullPnpmBuildCalls) {
    flags.push({
      code: "BUILD_SPAM",
      severity: "warn",
      metric: `${s.full_pnpm_build_calls} full-repo pnpm build calls (>${THRESHOLDS.fullPnpmBuildCalls})`,
      advice: "Use targeted `pnpm --filter <pkg> run build` during iteration; run full `pnpm build` once at T1.",
    });
  }

  // 3. CI_POLL_LOOP
  if (s.gh_poll_calls > THRESHOLDS.ghPollCalls || s.bash_sleep_sec > THRESHOLDS.bashSleepSec) {
    const parts = [];
    if (s.gh_poll_calls > THRESHOLDS.ghPollCalls) {
      parts.push(`${s.gh_poll_calls} gh poll calls (>${THRESHOLDS.ghPollCalls})`);
    }
    if (s.bash_sleep_sec > THRESHOLDS.bashSleepSec) {
      parts.push(`${Math.round(s.bash_sleep_sec)}s bash sleep (>${THRESHOLDS.bashSleepSec}s)`);
    }
    flags.push({
      code: "CI_POLL_LOOP",
      severity: "warn",
      metric: parts.join(", "),
      advice: "Fire-and-switch instead of polling loops (zero `gh pr/run` polling or `sleep` loops).",
    });
  }

  // 4. GIT_CHURN
  if (s.git_mut_calls > THRESHOLDS.gitMutCalls || s.git_inspect_calls > THRESHOLDS.gitInspectCalls) {
    const parts = [];
    if (s.git_mut_calls > THRESHOLDS.gitMutCalls) {
      parts.push(`${s.git_mut_calls} git merge/rebase/fetch/push (>${THRESHOLDS.gitMutCalls})`);
    }
    if (s.git_inspect_calls > THRESHOLDS.gitInspectCalls) {
      parts.push(`${s.git_inspect_calls} git status/diff/log (>${THRESHOLDS.gitInspectCalls})`);
    }
    flags.push({
      code: "GIT_CHURN",
      severity: "warn",
      metric: parts.join(", "),
      advice: "Check hub-file locks upfront and batch changes into cohesive lane PRs.",
    });
  }

  // 5. COORD_SPAM
  if (s.coord_msg_calls > THRESHOLDS.coordMsgCalls || s.issue_1743_edits > THRESHOLDS.issue1743Edits) {
    const parts = [];
    if (s.coord_msg_calls > THRESHOLDS.coordMsgCalls) {
      parts.push(`${s.coord_msg_calls} SendMessage/update_plan calls (>${THRESHOLDS.coordMsgCalls})`);
    }
    if (s.issue_1743_edits > THRESHOLDS.issue1743Edits) {
      parts.push(`${s.issue_1743_edits} #1743 edits (>${THRESHOLDS.issue1743Edits})`);
    }
    flags.push({
      code: "COORD_SPAM",
      severity: "warn",
      metric: parts.join(", "),
      advice: "Use disjoint directories and a <=50-line lane brief; stop #1743 double-entry.",
    });
  }

  // 6. NON_DEV_RATIO_HIGH
  if (
    analysis.total_tool_calls >= THRESHOLDS.nonDevMinToolCalls &&
    (analysis.non_dev_token_pct > THRESHOLDS.nonDevRatioPct || analysis.non_dev_wall_pct > THRESHOLDS.nonDevRatioPct)
  ) {
    const parts = [];
    if (analysis.non_dev_token_pct > THRESHOLDS.nonDevRatioPct) {
      parts.push(`${analysis.non_dev_token_pct}% non-dev tokens (>${THRESHOLDS.nonDevRatioPct}%)`);
    }
    if (analysis.non_dev_wall_pct > THRESHOLDS.nonDevRatioPct) {
      parts.push(`${analysis.non_dev_wall_pct}% non-dev wall (>${THRESHOLDS.nonDevRatioPct}%)`);
    }
    const sinks = analysis.top_non_dev_sinks ?? [];
    const sinkSummary = sinks
      .map((sink) => `${sink.category} (${sink.token_pct}%t/${sink.wall_pct}%w)`)
      .join(", ");
    const topAction = sinks[0]?.advice ?? "eliminate git/CI/coordination waste and return to direct code/test edits";
    flags.push({
      code: "NON_DEV_RATIO_HIGH",
      severity: "warn",
      metric: `${parts.join(", ")}${sinkSummary ? ` | top sinks: ${sinkSummary}` : ""}`,
      advice: `Top fix: ${topAction}.`,
      sinks,
    });
  }

  return flags;
}

// ---- Compact 8-12 line human-readable scorecard ----------------------------------------------------------------------------

function formatDuration(sec) {
  if (sec >= 3600) return `${(sec / 3600).toFixed(1)}h`;
  if (sec >= 120) return `${(sec / 60).toFixed(1)}m`;
  return `${Math.round(sec)}s`;
}

/**
 * Format analysis into a compact 8-12 line scorecard (or a 1-line notice when no recent local logs exist).
 */
export function formatScorecard(analysis, redFlags = analysis?.red_flags ?? detectRedFlags(analysis)) {
  if (!analysis || analysis.files_scanned === 0 || (analysis.messages_deduped === 0 && analysis.total_tool_calls === 0)) {
    const hours = analysis?.window_hours ?? 24;
    const where = analysis?.scanned_dir
      ? `${analysis.scanned_dir}${analysis.filter_project ? `/*${analysis.filter_project}*` : ""}`
      : "~/.claude/projects/*molis-work*";
    return `dev:efficiency: no recent local logs (last ${hours}h in ${where}).`;
  }

  const topTok = Object.entries(analysis.categories)
    .filter(([, v]) => v.token_pct > 0)
    .sort((a, b) => b[1].token_pct - a[1].token_pct)
    .slice(0, 4)
    .map(([k, v]) => `${k} ${v.token_pct}%`)
    .join(", ") || "none";

  const topWall = Object.entries(analysis.categories)
    .filter(([, v]) => v.wall_sec > 0)
    .sort((a, b) => b[1].wall_sec - a[1].wall_sec)
    .slice(0, 3)
    .map(([k, v]) => `${k} ${formatDuration(v.wall_sec)} (${v.wall_pct}%)`)
    .join(", ") || "none";

  const s = analysis.signals;
  const lines = [
    `Dev Efficiency Audit (last ${analysis.window_hours}h | ${analysis.files_scanned} logs | ${analysis.messages_deduped} msgs | ${analysis.total_tool_calls} tools | ${analysis.elapsed_ms}ms)`,
    `  Direct dev:  ${analysis.direct_dev_token_pct}% tok | ${analysis.direct_dev_wall_pct}% wall (${formatDuration(analysis.direct_dev_wall_sec)})  [code_edit+code_read]`,
    `  Test/build:  ${analysis.test_build_token_pct}% tok | ${analysis.test_build_wall_pct}% wall (${formatDuration(analysis.test_build_wall_sec)})  [test_*+build_gate]`,
    `  Non-dev:     ${analysis.non_dev_token_pct}% tok | ${analysis.non_dev_wall_pct}% wall (${formatDuration(analysis.non_dev_wall_sec)})  [git/ci/docs/coord; target <30%]`,
    `  Top tok/wall: tok[${topTok}] | wall[${topWall}]`,
    `  Signals:     heavy_test=${s.heavy_test_run_calls} (t0=${s.fast_single_node_test_calls}) slot=${Math.round(s.machine_slot_wall_sec)}s build=${s.full_pnpm_build_calls} gh_poll=${s.gh_poll_calls} sleep=${Math.round(s.bash_sleep_sec)}s git=${s.git_mut_calls}/${s.git_inspect_calls} coord=${s.coord_msg_calls} #1743=${s.issue_1743_edits}`,
  ];

  if (redFlags.length === 0) {
    lines.push("  Red flags:   0 (OK — healthy T0/T1 efficiency)");
    lines.push("  Next check:  run `pnpm dev:efficiency --hours 4` mid-session or `--hours 24` pre-PR.");
  } else {
    for (const flag of redFlags) {
      lines.push(`  [FLAG] ${flag.code}: ${flag.metric} -> ${flag.advice}`);
    }
  }

  return lines.join("\n");
}

// ---- CLI entrypoint --------------------------------------------------------------------------------------------------------

function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`dev:efficiency: ${error.message}`);
    process.exit(2);
  }

  if (options.help) {
    console.log(USAGE);
    process.exit(0);
  }

  const targetDir = options.explicitDir ? path.resolve(options.dir) : defaultProjectsDir();
  const filterProject = options.explicitDir ? null : "molis-work";
  const analysis = analyzeLogs(targetDir, { hours: options.hours, filterProject });
  const redFlags = analysis.red_flags;

  if (options.json) {
    const payload =
      analysis.files_scanned === 0 || (analysis.messages_deduped === 0 && analysis.total_tool_calls === 0)
        ? { ...analysis, message: "no recent local logs" }
        : analysis;
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(formatScorecard(analysis, redFlags));
  }

  if (options.strict && redFlags.length > 0) {
    process.exit(1);
  }
}

if (isMainScript(import.meta.url)) {
  main();
}

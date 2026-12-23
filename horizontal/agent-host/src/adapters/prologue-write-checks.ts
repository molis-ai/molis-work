import { savedRefusal } from "./prologue-refusals.js";
import { GATEWAY_FEEDBACK, TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk/execution";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path, { dirname, isAbsolute, join, resolve } from "node:path";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { type ResolveCheck, type Runtime, type WriteCheckContext, isPrologueError } from "@prologue/sdk";
import type { AgentWriteCheckNote, AgentWriteCheckerStore, AgentWriteChecks, SavedAgentWriteChecker, AgentWriteCheckerList } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SelectPrompt } from "../model-dispatch.js";
import { isProtectedWorkspacePath, stripNtfsPathDecorations } from "./prologue-common.js";
import type { CodeIntelligence } from "@molis-ai/molis-work-service-code-intelligence";
import { agentErrors } from "../errors.js";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";

/**
 * The check before review of a round's writes (Coding A4-2): before a `write` or `edit` is proposed, the round's language server
 * formats the new text and reports the errors it brings. A formatted text replaces the call's input (F-1: the rewritten input is
 * the proposal the person reviews), and the facts are kept for the file card under the exact text they describe, so a card for
 * any other text gets none. A check that cannot run lets the write through unchanged; its card records the incomplete check.
 */

/** The facts the cards of a session can still ask for: a bounded memory, oldest first out. */
const KEPT = 200;

export function writeCheckKey(sessionId: string, file: string, text: string): string {
  return `${sessionId}\u0000${path.posix.normalize(file).replace(/^\.\//u, "")}\u0000${createHash("sha256").update(text).digest("hex")}`;
}

/** Keep `checks` for a card to find, forgetting the oldest beyond the bound. */
function keepWriteCheck(store: Map<string, AgentWriteChecks>, key: string, checks: AgentWriteChecks): void {
  store.delete(key); store.set(key, checks);
  for (const old of store.keys()) { if (store.size <= KEPT) break; store.delete(old); }
}

/** Whether the file (or, for a new one, the nearest folder that exists above it) is inside the directory and not protected (links resolved). */
async function resolveInspectableTarget(root: string, file: string): Promise<string | undefined> {
  if (isProtectedWorkspacePath(file)) return undefined;
  const base = await realpath(root).catch(() => null);
  if (!base) return undefined;
  let at = path.resolve(root, file);
  const missing: string[] = [];
  for (;;) {
    const real = await realpath(at).catch(() => null);
    if (real) {
      const resolved = missing.length ? path.join(real, ...missing.reverse()) : real;
      if (!(resolved === base || resolved.startsWith(base + path.sep))) return undefined;
      const resolvedRel = path.relative(base, resolved);
      if (isProtectedWorkspacePath(resolvedRel)) return undefined;
      return resolved;
    }
    const parent = path.dirname(at);
    if (parent === at) return undefined;
    missing.push(path.basename(at));
    at = parent;
  }
}

/** Register the session's hook; returns the way to take it off. Only `write` and `edit` inside the round's directory are touched. */
export function registerWriteChecks(runtime: Runtime, store: Map<string, AgentWriteChecks>, input: { readonly sessionId: string; readonly rootPath: string; readonly intelligence: CodeIntelligence; readonly signal?: AbortSignal }): () => void {
  const id = `molis-write-check-${input.sessionId}`;
  runtime.hooks.unregister(id);
  const lifetime = createExecutionLifetime({ signal: input.signal });
  runtime.hooks.register({ id, event: "tool-before", blocking: true, forSession: input.sessionId, handler: async context => {
    if (context.toolName !== "write" && context.toolName !== "edit") return { kind: "allow" as const };
    const args = context.input as { path?: unknown; text?: unknown; find?: unknown; replace?: unknown } | undefined;
    if (typeof args?.path !== "string") return { kind: "allow" as const };
    const file = args.path;
    // Outside the round's directory or protected (`.env`, `.ssh`, `.git`, `node_modules`), through `..` or a link: never read or send to LSP (P0-08).
    const inspectable = await resolveInspectableTarget(input.rootPath, file);
    if (!inspectable) return { kind: "allow" as const };
    const before = await readFile(inspectable, "utf8").catch(() => undefined);
    const after = proposedText(context.toolName, args, before);
    if (after === undefined) return { kind: "allow" as const };
    let checked: Awaited<ReturnType<CodeIntelligence["checkWrite"]>>;
    try {
      lifetime.assertActive();
      checked = await lifetime.wait(input.intelligence.checkWrite({ path: file, before, after }));
      lifetime.assertActive();
    } catch (error) {
      const reason = savedRefusal(error).code;
      keepWriteCheck(store, writeCheckKey(input.sessionId, file, after), {
        diagnostics: { state: "unchecked", cause: "incomplete", reason },
        formatting: { state: "unavailable", cause: "incomplete", reason },
      });
      return lifetime.signal.aborted ? { kind: "deny" as const, why: GATEWAY_FEEDBACK.closed.body } : { kind: "allow" as const };
    }
    keepWriteCheck(store, writeCheckKey(input.sessionId, file, checked.text), checked.checks);
    if (checked.text === after) return { kind: "allow" as const };
    // An edit becomes the whole-file replacement of the text it was checked against: if the file changes before it runs, the
    // find no longer matches and the edit fails as any stale edit does.
    const rewritten = context.toolName === "write" ? { path: file, text: checked.text } : { path: file, find: before!, replace: checked.text };
    return { kind: "rewrite" as const, input: rewritten, why: "Format before review" };
  } });
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    lifetime.dispose();
    runtime.hooks.unregister(id);
  };
}

/** The whole new text a call proposes; undefined when it cannot be worked out exactly (an edit whose find is not there once). */
function proposedText(tool: "write" | "edit", args: { text?: unknown; find?: unknown; replace?: unknown }, before: string | undefined): string | undefined {
  if (tool === "write") return typeof args.text === "string" ? args.text : undefined;
  if (before === undefined || typeof args.find !== "string" || typeof args.replace !== "string" || !args.find) return undefined;
  const at = before.indexOf(args.find);
  if (at < 0 || before.indexOf(args.find, at + 1) >= 0) return undefined;
  return before.slice(0, at) + args.replace + before.slice(at + args.find.length);
}

/**
 * The after-write check of a Coding round (specs/prologue-adoption §6.0p): after each write or edit lands, the SDK asks which
 * command checks the file (`resolveCheck`), and this answers with the first of the person's checkers that applies, or why
 * nothing is checked. It runs nothing: the SDK checks the answer and runs the command through the same review, effect chain
 * and receipt as any other command, under the key it gives (`operationKey`).
 *
 * The command comes only from what the person saved in Coding's settings, read at this moment, for the workspace the project
 * authorizes now; the file is the path from the SDK's write receipt, as one whole argument. Nothing the model writes, and
 * nothing in the repository, shapes it.
 */

/** At most this many checks in one round (§6.0p.3); the next round counts from zero. */
const CHECKS_PER_ROUND = 10;

const FILE = "{file}";

/** One Coding round's after-write checks. */
interface AfterWriteRound {
  readonly projectId: string;
  /** The round's authorized directory. */
  readonly rootPath: string;
  /** The project's workspace at this directory, authorized with its real path verified now; none when it is not (any more). */
  workspaceAt(projectId: string, path: string): Promise<string | undefined>;
  readonly store: AgentWriteCheckerStore;
  /** Children inherit the resolver. Charge only the run that wrote. */
  selectPrompt(runId?: string): SelectPrompt | undefined;
  /** The round's own check before anything leaves for it (its plugin instance, its Character); absent for a trusted Host start. */
  readonly beforeDispatch?: () => void | Promise<void>;
  /**
   * Keeps which checker answered, under the SDK's key for this check, before the command goes up for review; nothing is kept
   * for a `signal` that has aborted by the time it is written. `about` names the Session and Run that wrote, so a child's
   * check is recorded against the child's attempt rather than the parent's (K-1/BL-302).
   */
  note(about: WriteCheckContext, note: AgentWriteCheckNote, signal?: AbortSignal): Promise<void>;
}

/** Whether a checker whose commands run in `cwd` checks this path: a checker checks only files in its own directory. */
const inside = (cwd: string, file: string) => cwd === "." || file.startsWith(`${cwd}/`);

/** The round's resolver. A reason it gives is written into the write's observation by the SDK as `not checked: <reason>`. */
export function afterWriteResolver(round: AfterWriteRound): ResolveCheck {
  let checks = 0;
  return async (about) => {
    const select = round.selectPrompt(about.run?.id);
    const unchecked = (why: string) => ({ unchecked: why });
    if (checks >= CHECKS_PER_ROUND) return unchecked(fillPrompt(toolReply(TOOL_PROMPTS.checksLimit, select), { limit: CHECKS_PER_ROUND }));
    try { await round.beforeDispatch?.(); } catch { return unchecked(toolReply(TOOL_PROMPTS.checksRound, select)); }
    const workspace = await round.workspaceAt(round.projectId, round.rootPath);
    if (!workspace) return unchecked(toolReply(TOOL_PROMPTS.checksWorkspace, select));
    const file = path.posix.normalize(about.path).replace(/^\.\//u, ""), extension = path.posix.extname(file);
    const { version, checkers } = await round.store.read(round.projectId, workspace);
    const checker = checkers.find(each => each.applies_to.includes(extension) && inside(each.cwd, file));
    if (!checker) return unchecked(`${toolReply(TOOL_PROMPTS.checksMissing, select)} ${JSON.stringify({ extension: extension || null })}`);
    // Relative to where the command runs, and never read as an option (`-rf.js` is `./-rf.js`).
    const relative = checker.cwd === "." ? file : path.posix.relative(checker.cwd, file), argument = relative.startsWith("-") ? `./${relative}` : relative;
    // Stopped or given up on by now: nothing is kept, and the SDK does not use this answer.
    about.signal.throwIfAborted();
    await round.note(about, { checker_id: checker.checker_id, display_name: checker.display_name, version, ...(about.writeCallId ? { write_call_id: about.writeCallId } : {}) }, about.signal);
    checks += 1;
    return { executable: checker.executable, argv: checker.args.map(arg => arg === FILE ? argument : arg), cwd: checker.cwd,
      ...(checker.timeout_ms === undefined ? {} : { timeoutMs: checker.timeout_ms }) };
  };
}

const KIND = "molis-write-checkers";

/** One record per project and workspace. */
const recordId = (projectId: string, workspaceId: string) => sha256Json([projectId, workspaceId]);

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");

const KEPT_FIELDS = new Set(["applies_to", "args", "checker_id", "cwd", "display_name", "executable", "timeout_ms"]);

function keptChecker(value: unknown): value is SavedAgentWriteChecker {
  if (typeof value !== "object" || value === null) return false;
  const row: Record<string, unknown> = { ...value };
  return Object.keys(row).every(key => KEPT_FIELDS.has(key)) && ["checker_id", "display_name", "executable", "cwd"].every(key => typeof row[key] === "string")
    && strings(row.args) && strings(row.applies_to) && (row.timeout_ms === undefined ||
      (typeof row.timeout_ms === "number" && Number.isSafeInteger(row.timeout_ms) && row.timeout_ms > 0));
}

/**
 * The person's after-write checkers, kept in an App collection beside the MCP configuration (specs/prologue-adoption §6.0p.2).
 * The collection's version counts saves from 1; single-user local saves apply directly (LWW) without blocking on a stale
 * `expectedVersion` (Decision 88 / P1-06).
 */
export function createPrologueWriteCheckers(runtime: Pick<Runtime, "collections">): AgentWriteCheckerStore {
  const collection = () => {
    if (!runtime.collections.list().some(one => one.id === KIND)) runtime.collections.register({ id: KIND, sensitivity: "header-only" });
    return runtime.collections.open(KIND);
  };
  const read = async (projectId: string, workspaceId: string): Promise<AgentWriteCheckerList> => {
    const record = await collection().get(recordId(projectId, workspaceId));
    if (!record) return { workspace_id: workspaceId, version: 0, checkers: [] };
    const { project_id, workspace_id, checkers } = record.header;
    if (project_id !== projectId || workspace_id !== workspaceId || !Array.isArray(checkers) || !checkers.every(keptChecker)) {
      throw agentErrors.write_checker_unreadable("Unsupported stored write-checker record", { key: "common.error.internal" });
    }
    return { workspace_id: workspaceId, version: record.version, checkers: structuredClone(checkers) };
  };
  return {
    read,
    async save(projectId, workspaceId, _expectedVersion, checkers) {
      const id = recordId(projectId, workspaceId);
      const snapshot = structuredClone(checkers);
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await read(projectId, workspaceId);
        try {
          const header = { project_id: projectId, workspace_id: workspaceId, checkers: structuredClone(snapshot) };
          const committed = current.version === 0 ? await collection().create({ id, header })
            : await collection().update({ id, expectedVersion: current.version, header });
          return { workspace_id: workspaceId, version: committed.version, checkers: structuredClone(snapshot) };
        } catch (error) {
          if (isPrologueError(error) && error.code === "APPDATA_COLLECTION_CONFLICT" && attempt < 4) continue;
          throw error;
        }
      }
      throw new Error("Unreachable write-checker save retry state");
    },
  };
}

/**
 * The package managers' caches every sandboxed command may write (decision 99): sandboxed commands read and run the whole disk and
 * write only their workspace, their own temporary directory and these caches. Only caches that exist now, and none the Host would
 * refuse (the home directory or anything above it, the Host's store, a `.git` or `node_modules` tree, a protected path). A cache
 * that is, holds or sits in a PATH entry is never writable: a command could plant a program the person later runs outside the
 * sandbox (pnpm's global bin lives in its home, so only its store is a cache).
 */
export function commandCaches(input: { readonly path: string | undefined; readonly storageRoot: string; readonly home?: string; readonly platform?: NodeJS.Platform }) {
  const realpathNative = realpathSync.native ?? realpathSync;
  const platform = input.platform ?? process.platform;
  const fold = (p: string) => {
    const slash = platform === "win32" ? p.replaceAll("\\", "/") : p;
    return platform === "darwin" || platform === "win32" ? slash.toLowerCase() : slash;
  };
  const realDir = (target: string) => { try { return statSync(target).isDirectory() ? realpathNative(target) : undefined; } catch { return undefined; } };
  const canonicalPath = (target: string): string | undefined => {
    let current = resolve(target);
    const missing: string[] = [];
    for (;;) {
      try {
        const resolved = realpathNative(current);
        return missing.length ? join(resolved, ...missing.reverse()) : resolved;
      } catch {
        const parent = dirname(current);
        if (parent === current) return undefined;
        missing.push(current.slice(parent.length + (parent.endsWith("/") || parent.endsWith("\\") ? 0 : 1)));
        current = parent;
      }
    }
  };
  const within = (candidate: string, root: string) => {
    const a = fold(candidate), b = fold(root);
    return a === b || a.startsWith(b.endsWith("/") ? b : `${b}/`);
  };
  const home = realDir(input.home ?? homedir());
  const store = canonicalPath(input.storageRoot) ?? input.storageRoot;
  const pathEntries = (input.path ?? "").split(platform === "win32" ? ";" : ":")
    .filter(entry => isAbsolute(entry))
    .flatMap(entry => canonicalPath(entry) ?? entry);
  const writable = (candidate: string | undefined): candidate is string => candidate !== undefined && home !== undefined && !within(home, candidate)
    && !within(candidate, store) && !within(store, candidate)
    && !isCredentialPath(candidate) && !isCredentialPath(stripNtfsPathDecorations(candidate.replaceAll("\\", "/")))
    && !segments(candidate).some(part => part === ".git" || part === "node_modules")
    && !pathEntries.some(dir => within(dir, candidate) || within(candidate, dir));
  const caches: string[] = [];
  if (home) for (const relative of PACKAGE_CACHES[platform] ?? PACKAGE_CACHES.linux!) {
    const cache = realDir(join(home, relative));
    if (writable(cache) && !caches.includes(cache)) caches.push(cache);
  }
  return { commandCaches: caches };
}

const segments = (path: string) => stripNtfsPathDecorations(path.replaceAll("\\", "/")).toLowerCase().split("/");

/** The package managers' caches under the home directory, as each platform keeps them. */
const PACKAGE_CACHES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  darwin: [".npm", "Library/pnpm/store", "Library/Caches/pnpm", "Library/Caches/pip", "Library/Caches/Yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", "Library/Caches/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
  linux: [".npm", ".local/share/pnpm/store", ".cache/pnpm", ".cache/pip", ".cache/yarn", ".cargo/registry", ".cargo/git",
    "go/pkg/mod", ".cache/go-build", ".bun/install/cache", ".gradle/caches", ".m2/repository"],
};

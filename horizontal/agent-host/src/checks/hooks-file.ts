import { isRecord, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { AgentCheck, AgentCheckInput, AgentCheckMoment, AgentCheckOrigin, AgentCheckProblem, AgentCheckSteps } from "@molis-ai/molis-work-contracts/services/agent-host";
import { fileInCode } from "./command-line.js";

/**
 * Hooks as a repository keeps them (115-3): Claude Code's form, in `.molis/hooks.json` and, to be taken over, in `.claude/settings.json`.
 * Three keys of a hook are Molis Work's own and mean nothing to Claude Code: `name`, `pace` and `files`. A hook that cannot be used here is
 * still listed, with why; nothing in the file is dropped or rewritten beyond the one hook a change is about.
 */

/** Where a hook stands in its file: the event, the group under it, and the hook in that group. */
export interface HookPlace { readonly event: string; readonly group: number; readonly hook: number }

export interface ReadHook {
  readonly place: HookPlace;
  readonly check: AgentCheck;
  readonly problem?: AgentCheckProblem;
}

export type ReadHooks = { readonly hooks: readonly ReadHook[] } | { readonly broken: { readonly line?: number } };

const EVENTS: Readonly<Record<string, { readonly when: AgentCheckMoment; readonly edge?: "start" | "end" }>> = {
  PreToolUse: { when: "before-step" },
  PostToolUse: { when: "after-changes" },
  PostToolUseFailure: { when: "step-failed" },
  SessionStart: { when: "conversation", edge: "start" },
  SessionEnd: { when: "conversation", edge: "end" },
  StopFailure: { when: "stopped" },
};

/** The name Claude Code's hooks know each of our tools by. One that is not here is no step a hook can name. */
const TOOLS: Readonly<Record<string, string>> = { write: "Write", edit: "Edit", apply_patch: "Edit", "run-command": "Bash", "start-command": "Bash" };
const EDITS = ["Write", "Edit"], COMMANDS = ["Bash"];

export const hookToolName = (tool: string | undefined): string | undefined => tool !== undefined && Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : undefined;

/** Claude Code's rule: nothing or `*` is every tool; otherwise the whole name has to match the pattern. */
export function matcherOf(pattern: string | undefined): ((name: string) => boolean) | undefined {
  if (pattern === undefined || pattern === "" || pattern === "*") return () => true;
  try { const match = new RegExp(`^(?:${pattern})$`, "u"); return name => match.test(name); } catch { return undefined; }
}

/** Whether a check before a step looks at this one. */
export function looksAtStep(check: Pick<AgentCheck, "steps" | "matcher">, tool: string): boolean {
  const name = hookToolName(tool);
  if (!name) return false;
  const steps = check.steps ?? "all";
  return (steps === "all" || (steps === "command") === COMMANDS.includes(name)) && matcherOf(check.matcher)?.(name) === true;
}

/**
 * What makes a check the one it is: everything that decides what runs and when. Its name does not count, so renaming one asks nothing again,
 * and any other change makes it another check, which nobody has turned on.
 */
export function checkId(origin: AgentCheckOrigin, check: AgentCheckInput): string {
  return sha256Json([origin, check.when, check.edge ?? null, check.command, check.timeout_ms ?? null, check.pace ?? null, [...check.files ?? []].sort(), check.steps ?? null, check.matcher ?? null]).slice(0, 32);
}

const NAME = 120;
const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, NAME);

/** A check of the person's or a file's own words, with only what its moment has a use for. */
export function checkOf(origin: AgentCheckOrigin, input: AgentCheckInput): AgentCheck {
  const command = input.command.trim(), { when } = input;
  const files = when === "after-changes" ? [...new Set(input.files ?? [])] : [];
  const check: AgentCheckInput = {
    display_name: oneLine(input.display_name) || oneLine(command), when, command,
    ...(when === "after-changes" ? { pace: input.pace ?? "batch" } : {}),
    ...(files.length ? { files } : {}),
    ...(when === "before-step" ? { steps: input.steps ?? "all" } : {}),
    ...(when === "conversation" && input.edge ? { edge: input.edge } : {}),
    ...(input.matcher ? { matcher: input.matcher } : {}),
    ...(input.timeout_ms === undefined ? {} : { timeout_ms: input.timeout_ms }),
  };
  return { ...check, origin, check_id: checkId(origin, check) };
}

const problem = (code: AgentCheckProblem["code"], args?: AgentCheckProblem["args"]): AgentCheckProblem => ({ code, ...(args ? { args } : {}) });
const text = (value: unknown) => typeof value === "string" && value.trim() ? value : undefined;

function stepsOf(matches: (name: string) => boolean): AgentCheckSteps | undefined {
  const edits = EDITS.some(matches), commands = COMMANDS.some(matches);
  return edits && commands ? "all" : edits ? "edit" : commands ? "command" : undefined;
}

function readHook(event: string, matcher: unknown, hook: Record<string, unknown>): Pick<ReadHook, "problem"> & { input: AgentCheckInput } {
  const at = Object.hasOwn(EVENTS, event) ? EVENTS[event]! : undefined, command = text(hook.command) ?? "";
  const pattern = typeof matcher === "string" ? matcher : undefined, matches = matcherOf(pattern);
  const base: AgentCheckInput = { display_name: text(hook.name) ?? command, when: at?.when ?? "stopped", command };
  if (!at) return { input: base, problem: problem(event === "Stop" || event === "SubagentStop" ? "stop" : "event", { event }) };
  if (hook.type !== undefined && hook.type !== "command") return { input: base, problem: problem("kind", { kind: String(hook.type) }) };
  if (!command) return { input: base, problem: problem("no-command") };
  // A condition of the hook's own would be ignored: it would run where its writer said it must not.
  if (hook.if !== undefined) return { input: base, problem: problem("condition") };
  if (!matches) return { input: base, problem: problem("matcher", { matcher: pattern! }) };
  const steps = stepsOf(matches), seconds = hook.timeout;
  const input: AgentCheckInput = { ...base,
    ...(at.edge ? { edge: at.edge } : {}),
    ...(pattern && pattern !== "*" ? { matcher: pattern } : {}),
    ...(typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? { timeout_ms: Math.max(1, Math.round(seconds * 1000)) } : {}),
    ...(at.when === "before-step" && steps ? { steps } : {}),
    // Claude Code's scripts read one file from their input, so one that does not say otherwise runs for each.
    ...(at.when === "after-changes" ? { pace: hook.pace === "batch" ? "batch" as const : "file" as const,
      files: Array.isArray(hook.files) ? hook.files.filter((ending): ending is string => typeof ending === "string" && FILE_ENDING.test(ending)) : [] } : {}) };
  if (at.edge === "start" && !matches("startup")) return { input, problem: problem("start", { matcher: pattern! }) };
  if ((at.when === "before-step" || at.when === "step-failed") && !steps) return { input, problem: problem("tools", { matcher: pattern! }) };
  if (at.when === "after-changes" && !EDITS.some(matches)) return { input, problem: problem("only-files", { matcher: pattern! }) };
  if (fileInCode({ command, when: at.when, ...(input.pace ? { pace: input.pace } : {}) })) return { input, problem: problem("file-in-code") };
  return { input };
}

export const FILE_ENDING = /^\.[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u;

/** The line V8 names when a JSON text stops making sense; the engine gives it only inside its own words. */
function brokenLine(source: string, error: unknown): number | undefined {
  const said = error instanceof Error ? error.message : "", line = /\(line (\d+) column \d+\)/u.exec(said)?.[1], position = /at position (\d+)/u.exec(said)?.[1];
  return line ? Number(line) : position ? source.slice(0, Number(position)).split("\n").length : undefined;
}

type HookGroup = Record<string, unknown> & { hooks: unknown[] };
type HooksRoot = Record<string, unknown> & { hooks?: Record<string, unknown> };

function parse(source: string): HooksRoot | { readonly broken: { readonly line?: number } } {
  let value: unknown;
  try { value = JSON.parse(source); }
  catch (error) { const line = brokenLine(source, error); return { broken: line === undefined ? {} : { line } }; }
  return isRecord(value) && (value.hooks === undefined || isRecord(value.hooks)) ? value as HooksRoot : { broken: {} };
}

export function readHooks(source: string, origin: AgentCheckOrigin): ReadHooks {
  const root = parse(source);
  if ("broken" in root) return root as { broken: { line?: number } };
  const hooks: ReadHook[] = [];
  for (const [event, groups] of Object.entries(root.hooks ?? {})) {
    if (!Array.isArray(groups)) return { broken: {} };
    for (const [group, held] of groups.entries()) {
      if (!isRecord(held) || !Array.isArray(held.hooks)) return { broken: {} };
      for (const [hook, one] of held.hooks.entries()) {
        if (!isRecord(one)) return { broken: {} };
        const { input, problem: why } = readHook(event, held.matcher, one);
        const check = checkOf(origin, input);
        // One that cannot be used is a row of its own, never the check it would be without what makes it unusable.
        hooks.push({ place: { event, group, hook }, check: why ? { ...check, check_id: sha256Json([check.check_id, event, why.code]).slice(0, 32) } : check, ...(why ? { problem: why } : {}) });
      }
    }
  }
  return { hooks };
}

const eventsOf = ({ when, edge }: AgentCheckInput): readonly string[] => Object.entries(EVENTS)
  .filter(([, at]) => at.when === when && (edge === undefined || at.edge === undefined || at.edge === edge)).map(([event]) => event);

const matcherFor = ({ when, matcher, steps }: AgentCheckInput): string | undefined =>
  matcher ?? (when === "after-changes" || when === "before-step" && steps === "edit" ? "Write|Edit" : when === "before-step" && steps === "command" ? "Bash" : undefined);

/** The hook as the file keeps it, over whatever else that hook already said there. */
const hookOf = (check: AgentCheckInput, before: Record<string, unknown> = {}): Record<string, unknown> => {
  const { name: _name, pace: _pace, files: _files, timeout: _timeout, ...kept } = before;
  return { ...kept, type: "command", command: check.command, ...(check.display_name === oneLine(check.command) ? {} : { name: check.display_name }),
    ...(check.pace === "batch" ? { pace: "batch" } : {}), ...(check.files?.length ? { files: [...check.files] } : {}),
    ...(check.timeout_ms === undefined ? {} : { timeout: check.timeout_ms / 1000 }) };
};

const indentOf = (source: string | undefined) => /^([ \t]+)"/mu.exec(source ?? "")?.[1] ?? "  ";
const written = (root: HooksRoot, source: string | undefined) => `${JSON.stringify(root, null, indentOf(source))}\n`;

function rootOf(source: string | undefined): HooksRoot {
  const root = source === undefined || !source.trim() ? {} : parse(source);
  // Held to all that reading it asks for, so what is written back is never a file nobody can read.
  const read = source === undefined || !source.trim() ? undefined : readHooks(source, "repository");
  if ("broken" in root || read && "broken" in read) throw new HooksFileBroken(("broken" in root ? root as { broken: { line?: number } } : read as { broken: { line?: number } }).broken.line);
  return structuredClone(root) as HooksRoot;
}

/** The file cannot be read, so nothing is written over it. */
export class HooksFileBroken extends Error {
  constructor(readonly line?: number) { super("The hooks file cannot be read"); }
}

/** A file with one hook written into it, and where it stands there: one hook for a conversation's start and its end stands in two places. */
export interface WrittenHook { readonly source: string; readonly places: readonly HookPlace[] }

export function addHook(source: string | undefined, check: AgentCheckInput): WrittenHook {
  const root = rootOf(source), hooks = root.hooks ??= {}, matcher = matcherFor(check), places: HookPlace[] = [];
  for (const event of eventsOf(check)) {
    const groups = (hooks[event] ??= []) as HookGroup[];
    let group = groups.findIndex(held => (held.matcher ?? undefined) === matcher);
    if (group < 0) group = groups.push({ ...(matcher === undefined ? {} : { matcher }), hooks: [] }) - 1;
    places.push({ event, group, hook: groups[group]!.hooks.push(hookOf(check)) - 1 });
  }
  return { source: written(root, source), places };
}

export function removeHook(source: string, places: readonly HookPlace[]): string {
  const root = rootOf(source), hooks = root.hooks ?? {};
  for (const { event, group, hook } of [...places].sort((a, b) => b.group - a.group || b.hook - a.hook)) {
    const groups = hooks[event] as HookGroup[] | undefined, held = groups?.[group];
    if (!groups || !held) continue;
    held.hooks.splice(hook, 1);
    if (!held.hooks.length) groups.splice(group, 1);
    if (!groups.length) delete hooks[event];
  }
  return written(root, source);
}

/** Changes one hook where it stands while its moment and tools stay; one that now belongs elsewhere moves there. */
export function replaceHook(source: string, places: readonly HookPlace[], check: AgentCheckInput): WrittenHook {
  const root = rootOf(source), events = eventsOf(check), matcher = matcherFor(check);
  const stays = places.length === events.length && places.every(({ event, group }) => events.includes(event)
    && matchesSame(((root.hooks?.[event] as HookGroup[] | undefined)?.[group])?.matcher, matcher));
  if (!stays) return addHook(removeHook(source, places), check);
  for (const { event, group, hook } of places) {
    const held = (root.hooks![event] as HookGroup[])[group]!;
    held.hooks[hook] = hookOf(check, held.hooks[hook] as Record<string, unknown>);
  }
  return { source: written(root, source), places };
}

const matchesSame = (kept: unknown, wanted: string | undefined) => (typeof kept === "string" && kept !== "" && kept !== "*" ? kept : undefined) === wanted;

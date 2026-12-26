import { ActionError, defineErrorCodes, pluginMayNameTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { t, tryUiText, t as uiText, type MwComposerAiLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { CodingSessionState } from "./projection.js";
import { STOPPED_ROUND_MATERIAL_PREFIX, type AgentFrozenSkill, type AgentRunUsage, type AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import { skillSelectionKey } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { WORKSPACE_FILE_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { MaterialNotices, MaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";

export const codingErrors = defineErrorCodes("coding", { invalid: "invalid", cooperation_ended: "invalid" });
export const codingText = t.text;
export type CodingText = typeof codingText;

/** What each role is called where the page names a round's or a subtask's role. */
export function roleNames(): Record<string, string> {
  return {
    planner: t.text("coding.role.planner"), reader: t.text("coding.role.reader"), reviewer: t.text("coding.role.reviewer"), writers: t.text("coding.role.writers"),
    builder: t.text("coding.role.builder"), writer: t.text("coding.role.writer"), "coding-reviewer": t.text("coding.role.coding-reviewer"),
    "coding-builder": t.text("coding.role.coding-builder"),
  };
}

/** A finished round can lack a child receipt. Only the live timeline knows when to show work in progress. */
export function childStepLabel(step: { state: string; error_code?: string }): string {
  return t.text(step.state === "completed" ? "coding.delegation-state.completed"
    : step.state !== "failed" ? "coding.timeline.no-result"
    : step.error_code === "CANCELLED" ? "coding.state.cancelled" : "coding.timeline.failed");
}

/** Some successful replies include a refusal (for example, an accepted answer whose next round could not start). */
export function codingRefusalText(error: unknown, fallback: string): string {
  if (error instanceof ActionError && error.text_key && pluginMayNameTextKey(error.text_key, "coding")) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  return tryUiText(fallback) ?? (error instanceof ActionError ? error.code : "actions.execution_failed");
}

// Merged from session-title.ts
/** What a session's title is shown from: the stored title, whether it is untitled, and whether it was made for a delegation. */
export interface SessionTitleSource { readonly title?: string | null; readonly untitled?: boolean; readonly delegated?: boolean }

/**
 * A session title for a reader, the one rule the server and the page share: an untitled session renders its localized
 * placeholder (`coding.session.new-title`), and a session made for a delegation carries the delegation mark beside its title.
 * Storage keeps `untitled: true` with an empty `title` rather than a localized string; the label and delegation mark are drawn
 * here at display time.
 */
export const sessionTitleText = (session: SessionTitleSource | null | undefined, untitled: string): string => {
  const title = session?.untitled ? uiText.text("coding.session.new-title") : session?.title || untitled;
  return session?.delegated && title ? uiText.text("coding.session.delegated-title", { title }) : title;
};

/** A session title for a reader on the server: a session with no title at all reads as untitled. */
export const sessionTitleFor = (session: SessionTitleSource): string => {
  const title = session.untitled ? uiText.text("coding.session.new-title") : session.title || uiText.text("coding.session.untitled");
  return session.delegated && title ? uiText.text("coding.session.delegated-title", { title }) : title;
};

// Merged from session-marks.ts
const SESSION_WORD = {
  idle: "coding.state.idle",
  running: "coding.state.running",
  paused: "coding.state.paused",
  "waiting-answer": "coding.state.waiting-answer",
  "waiting-approval": "coding.state.waiting-approval",
  failed: "coding.state.failed",
  stopped: "coding.phase.stopped",
  cancelled: "coding.state.cancelled",
  "reconcile-required": "coding.session.reconcile",
  queued: "coding.state.queued",
  done: "coding.state.done",
} as const;
export const sessionLabel = (state: CodingSessionState) => t.text(SESSION_WORD[state]);

/**
 * How a session's state reads in the directory: its words (a message key) and its state ring (`data-mw-state`). One table for
 * the Host's first paint (ui.ts) and the page's live list (client.ts), so the row the page draws over the first paint is the
 * same row (specs/visual-ui-experience VUX-31, VUX-39).
 */
export const CODING_SESSION_MARKS: Record<CodingSessionState, { readonly label: string; readonly ring: string }> = {
  "idle": { label: SESSION_WORD.idle, ring: "idle" },
  "running": { label: SESSION_WORD.running, ring: "running" },
  "paused": { label: SESSION_WORD.paused, ring: "paused" },
  "waiting-answer": { label: SESSION_WORD["waiting-answer"], ring: "answer" },
  "waiting-approval": { label: SESSION_WORD["waiting-approval"], ring: "approval" },
  "failed": { label: SESSION_WORD.failed, ring: "failed" },
  "stopped": { label: SESSION_WORD.stopped, ring: "stopped" },
  "cancelled": { label: SESSION_WORD.cancelled, ring: "cancelled" },
  "reconcile-required": { label: SESSION_WORD["reconcile-required"], ring: "verify" },
  "queued": { label: SESSION_WORD.queued, ring: "idle" },
  "done": { label: SESSION_WORD.done, ring: "idle" },
};

/**
 * The states that ask something of the person: waiting on them, or failed. In the directory only these say so, in the short
 * word given here (a message key); every other state is its ring alone, so the session's name has the line (screen-polish
 * §6.1, POLISH-23). The state's full words stay the chip's title and what a screen reader hears.
 */
export const CODING_SESSION_ASKS: Readonly<Record<string, string>> = {
  "paused": "coding.session.short.paused",
  "waiting-answer": "coding.session.short.waiting",
  "waiting-approval": "coding.session.short.waiting",
  "failed": "coding.session.short.failed",
  "reconcile-required": "coding.session.short.reconcile",
};

export const sessionAsk = (state: CodingSessionState) => CODING_SESSION_ASKS[state] ? t.text(CODING_SESSION_ASKS[state]!) : "";

// Merged from goal-versions.ts
/**
 * The Goal's working agreement version; the Goal's own description has no separate version. Injected into the browser
 * with `toString()`; `readText` is the page's translator, or `codingText` where the words stay Chinese data.
 */
export function codingGoalVersionLabel(value: { agreement_version: number }, readText: (text: string, values?: Record<string, string | number>) => string = uiText.text): string {
  return value.agreement_version === 0 ? readText("coding.goal-version.none") : readText("coding.goal-version.label", { version: value.agreement_version });
}

// Merged from composer-labels.ts
/**
 * Coding's words for the unified input (unified-input-voice K4): one set for the first screen (ui.ts, the Host's `p.text`) and the
 * page's `molisComposer` (browser, `host.translate`), so the two never say it differently. The keys are Coding's own
 * (`coding.composer.*` in messages.ts); `{name}` and the like stay in them for the composer to fill. Send and 补充 are the plain
 * Enter (user 2026-12-03); 下一轮再做 is ⌘⇧↵ on a Mac and Ctrl+Shift+↵ elsewhere.
 */
export function codingComposerLabels(readText: (key: string) => string, mac: boolean): MwComposerAiLabels {
  const keys = (text: string) => mac ? text : text.replace("⌘⇧↵", "Ctrl+Shift+↵");
  return {
    input: readText("coding.composer.task-label"), send: readText("coding.composer.send"), sendTitle: keys(readText("coding.composer.send-title")), add: readText("coding.attach.title"),
    more: readText("coding.composer.more"), files: readText("coding.composer.files"), filesHint: readText("coding.composer.files-hint"), dropRefused: readText("coding.composer.drop-refused"),
    commands: readText("coding.slash.label"), adding: readText("coding.composer.adding"), searching: readText("coding.composer.searching"), nothing: readText("coding.composer.nothing"), unavailable: readText("coding.composer.unavailable"),
    reading: readText("coding.composer.reading"), remove: readText("coding.composer.remove"), retryFile: readText("coding.composer.retry-file"), blocked: readText("coding.composer.blocked"),
    restored: readText("coding.composer.restored"), clear: readText("coding.composer.clear"), unsaved: readText("coding.composer.draft-unsaved-short"),
    notice: readText("coding.composer.notice"),
    sending: readText("coding.composer.sending-caption"), sendingText: readText("coding.composer.sending"), failed: readText("coding.composer.failed"), retry: readText("coding.composer.retry"),
    unknown: readText("coding.composer.unknown"), unknownText: readText("coding.composer.unknown-text"), check: readText("coding.composer.check"), notSent: readText("coding.composer.not-sent"),
    to: readText("coding.composer.to"), stop: readText("coding.run.stop"), stopTitle: readText("coding.run.stop-title"), delivery: readText("coding.send-mode.label"), deliveryGroup: readText("coding.send-mode.group"),
    modes: {
      "next-boundary": { name: readText("coding.send-mode.next-boundary"), title: keys(readText("coding.send-mode.next-boundary-title")), description: readText("coding.send-mode.next-boundary-hint") },
      interrupt: { name: readText("coding.send-mode.interrupt"), title: readText("coding.send-mode.interrupt"), description: readText("coding.send-mode.interrupt-hint") },
      "after-run": { name: readText("coding.send-mode.after-run"), title: keys(readText("coding.send-mode.after-run-title")), description: readText("coding.send-mode.after-run-hint") },
    },
    unsupported: readText("coding.send-mode.unsupported"),
    queued: readText("coding.sent.just-ended"), replayed: readText("coding.sent.again"),
  };
}

/** The ways of working, in the bar's order, with their words (and, for writing and running, the words while they are not there yet). */
const INTENT_WORDS: Record<string, string> = {
  discuss: "coding.intent.discuss",
  plan: "coding.intent.plan",
  parallel: "coding.intent.parallel",
  edit: "coding.intent.edit",
  execute: "coding.intent.execute",
  review: "coding.intent.review",
};
const PENDING_WORDS: Record<string, string> = { edit: "coding.intent.edit-pending", execute: "coding.intent.execute-pending" };

/**
 * The ways of working as the bar's select lists them: one this session's runtime has no role for (`offered` false) is listed and
 * cannot be chosen, writing and running saying they are not there yet. The first screen offers what every runtime has.
 */
export function codingIntentOptions(readText: (key: string) => string, offered: (intent: string) => boolean): { value: string; label: string; disabled?: boolean }[] {
  return Object.keys(INTENT_WORDS).map(value => {
    const on = offered(value);
    return { value, label: readText(!on && PENDING_WORDS[value] ? PENDING_WORDS[value]! : INTENT_WORDS[value]!), ...(on ? {} : { disabled: true }) };
  });
}

// Merged from material-labels.ts
export const knowledgeCatalogId = "knowledge-catalog";

/** What the platform opens every round with (`rounds/catalogue.ts` in agent-host), by the id the round reads it with. */
const ROUND_DIRECTORY_WORDS: Readonly<Record<string, string>> = {
  "round-catalogue": "coding.material.space-overview",
  capabilities: "coding.material.capability-directory",
  readers: "coding.material.reader-directory",
  methods: "coding.material.method-directory",
};
/** The word of one of those directories, a part the Host split it into included; undefined for anything else. */
const directoryWord = (material_id: string): string | undefined => {
  const id = material_id.replace(/\.\d+$/u, "");
  return Object.hasOwn(ROUND_DIRECTORY_WORDS, id) ? ROUND_DIRECTORY_WORDS[id] : undefined;
};
/** A directory every round is given, or the word that one could not be read, not a material of this one: the materials card leaves it out. */
export const isRoundDirectory = (item: { material_id: string }): boolean => directoryWord(item.material_id) !== undefined || item.material_id.endsWith(":unread");

/** Restore the current display language from the resource identity. */
export function materialLabel(item: { material_id: string; title?: string }): string | undefined {
  const directory = directoryWord(item.material_id);
  if (directory) return t.text(directory);
  if (item.material_id.startsWith("coding-earlier-words-")) return t.text("coding.material.earlier-words");
  if (item.material_id.startsWith("reask-")) return t.text("common.question.reask-draft");
  if (item.material_id.startsWith(STOPPED_ROUND_MATERIAL_PREFIX)) return t.text("common.material.stopped-round");
  if (item.material_id === "rerun-check") return t.text("coding.agent-prompt.rerun-check.title");
  if (item.material_id === knowledgeCatalogId) return t.text("coding.material.knowledge-catalog");
  return item.title;
}

type Labelled = { material_id: string; title?: string; subject?: { readonly kind: string; readonly id: string } };

/**
 * The labels of one round's materials together (CUI-11): a label another of them shares gains the end of its folder path, as far as tells
 * them apart; where no path can, its place among those of the same name. Undefined where `materialLabel` has none.
 */
export function materialLabels(items: readonly Labelled[]): (string | undefined)[] {
  const labels = items.map(materialLabel);
  const paths = items.map(item => item.subject?.kind === WORKSPACE_FILE_SUBJECT_KIND ? item.subject.id.slice(item.subject.id.indexOf(":") + 1).split("/") : null);
  return labels.map((label, index) => {
    const peers = label === undefined ? [] : labels.flatMap((other, at) => other === label ? [at] : []);
    if (peers.length < 2) return label;
    const path = paths[index];
    if (path && peers.every(at => paths[at])) for (let depth = 2; depth <= path.length; depth++) {
      const end = path.slice(-depth).join("/");
      if (peers.every(at => at === index || paths[at]!.slice(-depth).join("/") !== end)) return end;
    }
    return t.text("coding.material.nth", { name: label!, n: peers.indexOf(index) + 1 });
  });
}

export const BUILTIN_METHOD_WORDS: Readonly<Record<string, { name: string; description: string }>> = {
  "coding-review-change": { name: "coding.skill.coding-review-change.name", description: "coding.skill.coding-review-change.description" },
  "coding-diagnose-fix": { name: "coding.skill.coding-diagnose-fix.name", description: "coding.skill.coding-diagnose-fix.description" },
  "coding-implement-change": { name: "coding.skill.coding-implement-change.name", description: "coding.skill.coding-implement-change.description" },
  "coding-git-delivery": { name: "coding.skill.coding-git-delivery.name", description: "coding.skill.coding-git-delivery.description" },
};

export function ownMethodText(id: string, field: "name" | "description", original: string): string {
  const words = BUILTIN_METHOD_WORDS[id];
  return words ? tryUiText(words[field]) ?? original : original;
}

/** Another plugin can reuse a method ID. Resolve display words only for methods of this installation. */
export function methodLabel(skill: Pick<AgentFrozenSkill, "name" | "origin" | "ref">): string {
  return skill.origin === "own" ? ownMethodText(skill.ref.skill_id, "name", skill.name) : skill.name;
}

type DisplaySkill = Pick<AgentFrozenSkill, "name" | "ref">;

/** Project the current menu's words onto the Host's picks. Never infer a match from an ID alone or write them back to a run. */
export function catalogLabels(choices: readonly DisplaySkill[]) {
  const names = new Map(choices.map(item => [skillSelectionKey(item.ref), item.name]));
  return (pick: DisplaySkill) => names.get(skillSelectionKey(pick.ref)) ?? pick.name;
}

// Merged from usage.ts
/**
 * Shared by the browser, report and HTML projection. No store or inferred billing. `readText` is the page's translator, or `codingText` where the words stay Chinese data.
 */
export function codingUsageSummary(usage: AgentRunUsage, readText: (text: string, values?: Record<string, string | number>) => string = uiText.text): string {
  const fields = [
    ["input", readText("coding.usage-line.input"), usage.tokens.input], ["output", readText("coding.usage-line.output"), usage.tokens.output],
    ["cached_input", readText("coding.usage-line.cached_input"), usage.tokens.cached_input], ["cache_creation", readText("coding.usage-line.cache_creation"), usage.tokens.cache_creation],
    ["cost_usd", readText("coding.usage-line.cost_usd"), usage.cost_usd],
  ] as const;
  const rows = fields.map(([key, label, value]) => {
    // A runtime that reports no per-field provenance and gives a warning does not tell placeholders from known values.
    const coverage = usage.coverage?.[key] ?? (usage.unavailable_reason || value === undefined ? "unknown" : "reported");
    if (coverage === "unknown" || value === undefined || !Number.isFinite(value) || value < 0) return readText("coding.usage-line.unknown", { label });
    const qualifier = coverage === "partial-estimated" ? readText("coding.usage-line.partial-estimated") : coverage === "partial" ? readText("coding.usage-line.partial")
      : coverage === "estimated" ? readText("coding.usage-line.estimated") : usage.unavailable_reason ? readText("coding.usage-line.recorded") : "";
    return `${label} ${key === "cost_usd" ? `$${value.toFixed(4)}` : value}${qualifier}`;
  });
  if (usage.unavailable_reason) {
    const reasons = { unreported: "common.agent.usage.unreported", partial: "common.agent.usage.partial",
      estimated: "common.agent.usage.estimated", interrupted: "common.agent.usage.interrupted" };
    rows.unshift(readText("coding.usage-line.incomplete", { reason: readText(reasons[usage.unavailable_reason]) }));
  }
  if (usage.compaction) rows.push(readText(usage.compaction.incomplete
    ? "coding.usage-line.compaction-incomplete" : "coding.usage-line.compaction", { count: usage.compaction.recorded_calls }));
  return rows.join("\n");
}

/** Only pass the coordinates, never other fields from a saved round or an incoming action. The Host checks the actual text. */
export function noticeFields(offsets: unknown): MaterialNotices {
  if (offsets === undefined) return {};
  if (!Array.isArray(offsets) || offsets.some(at => !Number.isSafeInteger(at) || at < 0)) throw new TypeError("Invalid material notice offsets");
  return offsets.length ? { material_notice_offsets: offsets } : {};
}

/** A checked, marked task starts with the request, followed by evidence. Never scan its contents. */
export function requestWords(input: MaterialText): string {
  const end = input.material_notice_offsets?.[0];
  return end === undefined ? input.text : input.text.slice(0, end).trimEnd();
}

export type CodingTask = MaterialNotices & { readonly task: string };
export function taskFields(value: MaterialText): CodingTask {
  return { task: value.text, ...noticeFields(value.material_notice_offsets) };
}

// Merged from session-window-sizes.ts
/** Rounds a refresh carries in full. */
export const SESSION_WINDOW = 6;
/** Rounds one page back carries. */
export const SESSION_PAGE = 10;

// Merged from failure-words.ts
/** What a run or subagent says about its failure, all structured: the explanation is read from these and nothing else. */
export interface FailureFacts {
  readonly error_code?: string;
  readonly stop_category?: AgentStopCategory;
  readonly model_failure?: ModelProviderCheckReason;
  readonly phase?: string;
}

const FAILURE_KEYS = {
  "not-authorized": ["coding.failure.not-authorized", "coding.failure.not-authorized.hint"],
  room: ["coding.failure.room", "coding.failure.room.hint"],
  "too-large": ["coding.failure.too-large", "coding.failure.too-large.hint"],
  compaction: ["coding.failure.compaction", "coding.failure.compaction.hint"],
  context: ["coding.failure.context", "coding.failure.context.hint"],
  credential: ["coding.failure.credential", "coding.failure.credential.hint"],
  denied: ["coding.failure.denied", "coding.failure.denied.hint"],
  permission: ["coding.failure.permission", "coding.failure.permission.hint"],
  quota: ["coding.failure.quota", "coding.failure.quota.hint"],
  "rate-limit": ["coding.failure.rate-limit", "coding.failure.rate-limit.hint"],
  server: ["coding.failure.server", "coding.failure.server.hint"],
  provider: ["coding.failure.provider", "coding.failure.provider.hint"],
  quiet: ["coding.failure.quiet", "coding.failure.quiet.hint"],
  timeout: ["coding.failure.timeout", "coding.failure.timeout.hint"],
  network: ["coding.failure.network", "coding.failure.network.hint"],
  budget: ["coding.failure.budget", "coding.failure.budget.hint"],
  turns: ["coding.failure.turns", "coding.failure.turns.hint"],
  response: ["coding.failure.response", "coding.failure.response.hint"],
  refused: ["coding.failure.refused", "coding.failure.refused.hint"],
  truncated: ["coding.failure.truncated", "coding.failure.truncated.hint"],
  guardrail: ["coding.failure.guardrail", "coding.failure.guardrail.hint"],
  "guardrail-error": ["coding.failure.guardrail-error", "coding.failure.guardrail-error.hint"],
  protected: ["coding.failure.protected", "coding.failure.protected.hint"],
  storage: ["coding.failure.storage", "coding.failure.storage.hint"],
  memory: ["coding.failure.memory", "coding.failure.memory.hint"],
  "compaction-cancelled": ["coding.failure.compaction-cancelled", "coding.failure.compaction-cancelled.hint"],
  unconfirmed: ["coding.failure.unconfirmed", "coding.failure.unconfirmed.hint"],
  confirmed: ["coding.failure.confirmed", "coding.failure.confirmed.hint"],
  question: ["coding.failure.question", "coding.failure.question.hint"],
  suggestion: ["coding.failure.suggestion", "coding.failure.suggestion.hint"],
  supplement: ["coding.failure.supplement", "coding.failure.supplement.hint"],
  "no-progress": ["coding.failure.no-progress", "coding.failure.no-progress.hint"],
  interrupted: ["coding.failure.interrupted", "coding.failure.interrupted.hint"],
} as const;
type FailureKind = keyof typeof FAILURE_KEYS;
// Why the provider failed a model call is the platform's reading (`model_failure`, the same for a single call); Coding only says it.
const MODEL_FAILURE: Readonly<Record<ModelProviderCheckReason, FailureKind>> = {
  key_rejected: "denied", permission_denied: "permission", quota_exhausted: "quota", rate_limited: "rate-limit",
  request_refused: "provider", provider_failed: "server", unreachable: "network", keyless_remote: "provider", timed_out: "timeout",
  response_invalid: "response", context_overflow: "context", content_refused: "refused", output_truncated: "truncated", check_failed: "provider",
};
// Runtime codes that are not the provider's and say more than `stop_category` does.
const SPECIFIC_ERROR_CODE: Readonly<Record<string, FailureKind>> = {
  EFFECT_NOT_AUTHORIZED: "not-authorized",
  RESOURCE_CAPACITY_FULL: "room",
  RESOURCE_LIMIT_EXCEEDED: "too-large",
  CONTEXT_COMPACTION_INVALID: "compaction",
};
// Every end that is not a plain stop or cancel has its words (those two only restate the round's title).
const STOP_CATEGORY_FAILURE: Readonly<Record<Exclude<AgentStopCategory, "stopped" | "cancelled">, FailureKind>> = {
  "model-idle": "quiet",
  "time-limit": "timeout",
  "compaction-failed": "compaction",
  "compaction-cancelled": "compaction-cancelled",
  "room-full": "room",
  "turn-limit": "turns",
  budget: "budget",
  "model-error": "provider",
  "model-failed": "provider",
  "memory-permission": "memory",
  interrupted: "interrupted",
  guardrail: "guardrail",
  "guardrail-error": "guardrail-error",
  "outcome-unknown": "unconfirmed",
  "path-protected": "protected",
  "storage-unavailable": "storage",
  "question-unreadable": "question",
  "suggestion-unreadable": "suggestion",
  "supplement-unavailable": "supplement",
  "no-progress": "no-progress",
};
/**
 * Explain a failed run or subagent strictly from its structured fields: the provider's reason, the runtime's code, the stop's
 * category (decisions 90 & 97); free-text stop reasons are never read.
 */
const failureKindOf = (input: FailureFacts): FailureKind | null => {
  if (input.model_failure) return MODEL_FAILURE[input.model_failure];
  const code = input.error_code;
  if (code) {
    if (SPECIFIC_ERROR_CODE[code]) return SPECIFIC_ERROR_CODE[code]!;
    if (code.startsWith("CREDENTIAL_")) return "credential";
    if (code.startsWith("CONTEXT_COMPACTION")) return "compaction";
  }
  const category = input.stop_category;
  // The runtime ends such a round only once nothing of it is unknown any more (`reconcile-required` until then).
  if (category === "outcome-unknown" && input.phase === "failed") return "confirmed";
  return category && category !== "stopped" && category !== "cancelled" ? STOP_CATEGORY_FAILURE[category] : null;
};
export function explainCodingFailure(input: FailureFacts, readText: (key: string) => string) {
  const kind = failureKindOf(input);
  if (!kind) return null;
  return {
    titleKey: FAILURE_KEYS[kind][0],
    hintKey: FAILURE_KEYS[kind][1],
    title: readText(FAILURE_KEYS[kind][0]),
    hint: readText(FAILURE_KEYS[kind][1]),
  };
}

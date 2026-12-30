import type { ActionRecovery } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ComposerDraftAdapter, ComposerOptions, InteractionClient, InteractionClientHost, InteractionValues } from "../page-globals.js";
import type { MwSubtaskAction, MwSubtaskContent, MwSubtaskConversationLabels, MwSubtaskConversationView, MwSubtaskDetail, MwSubtaskLink } from "../ui/boards.js";
import type { UiPageDrafts, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { agentHostNoticeText, isAgentHostNotice, type AgentPeerNotice, type AgentSubagentCommand, type AgentSubagentConversation, type AgentSubagentRequestResult, type AgentSubagentView, type AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MwComposerAiLabels } from "../ui/composer.js";
import { runStateText } from "../ui/run-state.js";
import { t } from "#ui-text";
import type { StateRingState } from "../ui.js";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer } from "../question-rules.js";
import { renderRichText } from "./rich-text.js";

export type SubtaskConversationRead = { readonly state: "available"; readonly view: MwSubtaskConversationView }
  | { readonly state: "denied"; readonly reason: string };

export type SubtaskActionOutcome = { readonly state: "applied" }
  | { readonly state: "not-applied"; readonly reason: string; readonly recovery?: ActionRecovery; readonly errors?: Readonly<Record<string, string>> }
  | { readonly state: "unknown"; readonly check: () => Promise<SubtaskActionOutcome> };

export type SubtaskComposerOptions = Omit<Extract<ComposerOptions, { kind: "ai" }>, "draft" | "placement" | "stop" | "pause">
  & { readonly draft: { readonly adapter: ComposerDraftAdapter } };

/** UI ports, not a substitute for the owner's trusted identity, permission and execution-generation checks. */
export interface SubtaskConversationSource {
  read(target: string, signal: AbortSignal): Promise<SubtaskConversationRead>;
  /** Resolve only when listening is ready. Invalidate again after a reconnect. Omit for a source without live updates. */
  subscribe?(target: string, invalidate: () => void, signal: AbortSignal): Promise<() => void>;
  /**
   * Reuse the draft adapter for a logical target. Submit is bound to this exact view, including its execution generation.
   * Return unknown with an original-request check when an interrupted wait cannot prove non-acceptance; never turn that into failed.
   * Receipt checks use the original request id and current read permission, even if the execution generation has advanced.
   */
  composer(view: MwSubtaskConversationView): SubtaskComposerOptions;
  /** Query the original persisted receipt under current read permission, including after pending removal or execution changes. Never retries the effect. */
  check(target: string, requestId: string, signal: AbortSignal): Promise<SubtaskActionOutcome>;
  /**
   * The entire view, action reference and requestId are frozen at the click. Persist unresolved operations before acting.
   * A pending.check action reports the original operation's outcome. A rejected Promise is unconfirmed, never proof of non-acceptance.
   */
  act(view: MwSubtaskConversationView, action: MwSubtaskAction, requestId: string, signal: AbortSignal): Promise<SubtaskActionOutcome>;
}

export interface SubtaskConversationOptions {
  /** Already translated. A getter can return the page's current language; call refresh after its language changes. */
  readonly labels: MwSubtaskConversationLabels;
  readonly source: SubtaskConversationSource;
  /** The owner mounts its existing question/review widget. Model HTML never becomes a form or an action handler. */
  mountDetail?(root: HTMLElement, view: MwSubtaskConversationView, detail: MwSubtaskDetail, submit: (action: MwSubtaskAction) => Promise<SubtaskActionOutcome | undefined>): {
    update?(view: MwSubtaskConversationView, detail: MwSubtaskDetail): void;
    destroy(): void;
  } | undefined;
  /**
   * Whose box takes the words for the subtask. Absent: its own, inside the part. `bar`: the workbench bar's, as a page's own composer does;
   * the page mounts its composer again once the subtask leaves.
   */
  readonly input?: "bar";
  /** The shell owns the existing task card / parent float. This component never touches the conversation in front or its input. */
  onBack(parent: MwSubtaskLink | undefined): void;
  onClose(): void;
}

export interface SubtaskConversationHandle {
  /** Reads only; does not start or resume any task. Every open, including A→B→A, has its own lifetime. */
  open(target: string): Promise<void>;
  refresh(): Promise<void>;
  /** Releases the subscription and input handle, retaining this instance's reading state and the same composer root. */
  close(): void;
  destroy(): void;
}

/** Browser draft and an unresolved original request reference, never a message or execution ledger. */
export interface SubtaskPending {
  readonly requestId: string; readonly kind: "input" | "action"; readonly binding: string;
  /** The draft revision this request may clear. Zero means it owns no saved text. */
  readonly revision: number;
  readonly action?: { readonly id: string; readonly ref: string };
}

type SavedRequest = SubtaskPending & { readonly unsent?: true };

interface Saved { text: string; revision: number; pending?: SavedRequest; unresolved?: SavedRequest[] }

const requests = (saved: Saved) => [...(saved.unresolved ?? []), ...(saved.pending ? [saved.pending] : [])];

const REDO_LIMIT = 3;

function parseSaved(raw: string | null): Saved {
  if (raw === null) return { text: "", revision: 0 };
  try {
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const row = value as Partial<Saved>;
      if (typeof row.text === "string" && typeof row.revision === "number" && Number.isSafeInteger(row.revision) && row.revision >= 0) {
        return row as Saved;
      }
    }
  } catch {
    // Corrupted stored draft reads as empty so the next write replaces it (matches page-drafts.ts).
  }
  return { text: "", revision: 0 };
}

export function subtaskDraft(store: UiPageDrafts, target: string) {
  const key = crypto.subtle.digest("SHA-256", new TextEncoder().encode(target)).then(bytes => "subtask:" + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join(""));
  const unsent = new Set<string>();
  let serial = Promise.resolve(), latest = serial;
  let editor: Pick<Saved, "text" | "revision"> | undefined;
  const read = async (): Promise<Saved> => parseSaved(await store.read(await key));
  const update = (change: (saved: Saved) => Saved, applied?: (saved: Saved) => void) => {
    const next = serial.then(async () => {
      const name = await key;
      for (let attempt = 0; attempt <= REDO_LIMIT; attempt += 1) {
        const expected = await store.read(name), previous = parseSaved(expected);
        const saved = change(previous);
        if (saved === previous || await store.compareAndSwap(name, expected, JSON.stringify(saved))) {
          applied?.(saved);
          return;
        }
      }
      throw new Error("Subtask draft changed elsewhere");
    });
    latest = next; serial = next.catch(() => {}); return next;
  };
  const remember = ({ text, revision }: Saved) => { editor = { text, revision }; };
  const adapter: ComposerDraftAdapter = {
    async read(signal) {
      const writing = serial;
      await writing;
      const saved = await read();
      if (!signal.aborted && writing === serial) remember(saved);
      return saved.text;
    },
    serializesWrites: true,
    write: text => update(saved => text === saved.text ? saved : { ...saved, text, revision: saved.revision + 1 }, remember),
    // The original request settles only its own draft revision, including after this composer has been replaced.
    sent: async () => {},
  };
  const settle = (requestId: string, accepted: boolean) => update(saved => {
    const pending = saved.pending?.requestId === requestId ? saved.pending : saved.unresolved?.find(one => one.requestId === requestId);
    if (!pending) return saved;
    const rest = { ...saved, unresolved: saved.unresolved?.filter(one => one.requestId !== requestId) };
    if (saved.pending?.requestId === requestId) delete rest.pending;
    return accepted && pending.kind === "input" && pending.revision > 0 && pending.revision === saved.revision ? { ...rest, text: "", revision: saved.revision + 1 } : rest;
  });
  const markUnsent = (requestId: string) => update(saved => {
    const pending = requests(saved).find(one => one.requestId === requestId);
    if (!pending || pending.unsent) return saved;
    const cancelled: SavedRequest = { ...pending, unsent: true };
    return saved.pending === pending ? { ...saved, pending: cancelled }
      : { ...saved, unresolved: saved.unresolved?.map(one => one === pending ? cancelled : one) };
  });
  function cancelUnsent(requestId: string, reason: string): Promise<SubtaskActionOutcome> {
    unsent.add(requestId);
    const finish = async (): Promise<SubtaskActionOutcome> => {
      try { await settle(requestId, false); }
      catch {
        // A retained marker can be retired locally after the source is rebuilt.
        await markUnsent(requestId).catch(() => { /* If storage is unavailable, this source still knows it did not dispatch. */ });
        return { state: "unknown", check: finish };
      }
      unsent.delete(requestId);
      return { state: "not-applied", reason };
    };
    return finish();
  }
  return {
    adapter,
    flush: () => latest,
    async pendings(): Promise<SubtaskPending[]> { await serial; return requests(await read()); },
    async pending(): Promise<SubtaskPending | undefined> { await serial; const saved = await read(); return saved.pending ?? saved.unresolved?.at(-1); },
    async begin(requestId: string, kind: SubtaskPending["kind"], binding: string, text?: string, options?: { action?: SubtaskPending["action"]; alongside?(pending: SubtaskPending): boolean; signal?: AbortSignal }) {
      await serial;
      const frozen = text !== undefined && editor?.text === text ? editor.revision : 0;
      await update(saved => {
        options?.signal?.throwIfAborted();
        const held = requests(saved);
        if (held.some(one => one.requestId === requestId)) return saved;
        if (held.some(one => !options?.alongside?.(one))) throw Object.assign(new Error("Original request remains unconfirmed"), { name: "SubtaskPendingConflict" });
        // An older submit can carry its text to the owner without writing it over another editor's draft.
        const next = text !== undefined && saved.revision === 0 ? { ...saved, text, revision: 1 } : saved;
        const revision = next !== saved ? next.revision : frozen;
        return { ...next, ...(held.length ? { unresolved: held } : {}), pending: { requestId, kind, binding, revision, ...(options?.action ? { action: options.action } : {}) } };
      });
    },
    settle,
    cancelUnsent,
    async checkUnsent(requestId: string, reason: string) {
      if (unsent.has(requestId)) return cancelUnsent(requestId, reason);
      await serial;
      const pending = requests(await read()).find(one => one.requestId === requestId);
      return pending?.unsent ? cancelUnsent(requestId, reason) : undefined;
    },
  };
}

/** Versioned owner wait: establish a version before the first snapshot, and invalidate after reconnect as well as changes. */
export async function subscribeSubtask<Update extends { version: string }>(
  read: (since: string | null, signal: AbortSignal) => Promise<Update>,
  invalidate: (update?: Update) => void,
  signal: AbortSignal,
  first?: (update: Update) => void,
): Promise<() => void> {
  const controller = new AbortController(), abort = () => controller.abort();
  if (signal.aborted) throw new DOMException("View closed", "AbortError");
  signal.addEventListener("abort", abort, { once: true });
  const close = () => { signal.removeEventListener("abort", abort); controller.abort(); };
  let version: string, reconnect = false;
  try {
    const initial = await read(null, controller.signal);
    controller.signal.throwIfAborted();
    version = initial.version;
    first?.(initial);
  } catch (error) { close(); throw error; }
  const delay = () => new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, 1000); controller.signal.addEventListener("abort", done, { once: true }); if (controller.signal.aborted) done();
  });
  void (async () => {
    while (!controller.signal.aborted) {
      try { const next = await read(version, controller.signal); if (controller.signal.aborted) break; if (reconnect || next.version !== version) invalidate(next); version = next.version; reconnect = false; }
      catch { if (controller.signal.aborted) break; if (!reconnect) invalidate(); reconnect = true; await delay(); }
    }
  })();
  return close;
}

/** What the view is made of. `parent`: whose sub-task it is; a conversation of its own has none, and says no task of its own (`task`). */
export type AgentSubtaskRead = { parent?: MwSubtaskLink; children?: MwSubtaskLink[]; details?: MwSubtaskDetail[];
  /** How it stands in the owner's words, where the platform's own word for it leaves out what the person needs: why it did not finish, what it waits for. */
  note?: string;
  /** What the owner lets the person do with it beside the platform's own: carried out by `own`, or by `action` for one that changes nothing there. */
  actions?: MwSubtaskAction[];
  /** `fresh`: no round of it has begun. `wait`: its last round is over and it waits for something of its own, to go on by itself or, `held`, by the person's word. `below`: something that works for it waits for the person's answer or approval. */
  conversation: Pick<AgentSubagentConversation, "messages" | "phase"> & Partial<Pick<AgentSubagentConversation, "queued_answer" | "input_unavailable" | "extend_budget_available">> & { fresh?: true; wait?: { held: boolean }; below?: "answer" | "approval" }
    & { child: Pick<AgentSubagentView, "role_id"> & Partial<Pick<AgentSubagentView, "child_run" | "role_name" | "task" | "queued" | "budget" | "activity" | "queue_unconfirmed">> } };

type AgentSubtaskWait = { version: string; snapshot?: AgentSubtaskRead };

type WatchedSubtask = { target: string; readEpoch: number; snapshot?: AgentSubtaskRead };

const NOTICE_KEYS = {
  "peer-update": "notice.peer-update",
  "subagent-input": "notice.subagent-input",
  "task-unavailable": "notice.task-unavailable",
} as const satisfies Record<AgentPeerNotice, string>;

/** A peer notice this source words from its owner's words; the platform's repeat and reminder notices (62-4B-1f) are left out here for now. */
const worded = (notice: AgentTurnView["notice"]): notice is AgentPeerNotice => notice !== undefined && Object.hasOwn(NOTICE_KEYS, notice);

/** An empty notice in words: a peer notice from the owner's words, a Host notice from the platform's own `common.agent.*` words. */
const noticeText = (message: AgentTurnView, text: AgentSubtaskSourcePorts["text"]): string =>
  message.kind !== "notice" || message.text ? message.text
    : worded(message.notice) ? text(NOTICE_KEYS[message.notice]) : agentHostNoticeText(message, t.text) ?? message.text;

/** What an AI says is drawn as everywhere else: with its headings, lists, tables, code and links. What a person or the platform says stays as it is written. */
const replyContent = (text: string): MwSubtaskContent => { const html = renderRichText(text); return html ? { html } : { text }; };

const RECEIPT_KEYS = {
  applied: "receipt.applied",
  read: "receipt.read",
  received: "receipt.received",
  unread: "receipt.unread",
  withdrawn: "receipt.withdrawn",
} as const satisfies Record<NonNullable<AgentTurnView["steer"]>["state"], string>;

export interface AgentSubtaskSourcePorts {
  drafts: UiPageDrafts;
  labels: MwComposerAiLabels;
  /** Owner-localized words. Receipt and empty notice names use `receipt.<value>` / `notice.<value>`; how it stands is the platform's own word (`runStateText`). */
  text: UiTextTool["text"];
  read(target: string, signal: AbortSignal): Promise<AgentSubtaskRead>;
  command(target: string, command: AgentSubagentCommand, signal: AbortSignal): Promise<AgentSubagentRequestResult & { details?: { errors?: Record<string, string> } }>;
  check(target: string, requestId: string, signal: AbortSignal): Promise<AgentSubagentRequestResult>;
  subscribe?: SubtaskConversationSource["subscribe"];
  /** A versioned wait may include the read projection. An unchanged heartbeat can return only its version. */
  wait?(target: string, since: string | null, signal: AbortSignal): Promise<AgentSubtaskWait>;
  /** The owner keeps what is typed for this one itself, with the conversation; `undefined`: the page's own drafts do. */
  draft?(target: string): (ComposerDraftAdapter & { flush(): Promise<unknown> }) | undefined;
  /** One of the owner's own `actions` that changes something there: kept as a request until its outcome is known, as the platform's own are. */
  own?(view: MwSubtaskConversationView, action: MwSubtaskAction): ((requestId: string, signal: AbortSignal) => Promise<AgentSubagentRequestResult>) | undefined;
  /** Questions, approvals and result tools remain the owner's existing actions. */
  action?: SubtaskConversationSource["act"];
}

/** Maps the public Host projection to the common UI. Original history, authority and execution admission remain with the Host. */
export function createAgentSubtaskSource(ports: AgentSubtaskSourcePorts): SubtaskConversationSource & { flush(): Promise<void> } {
  const drafts = new Map<string, ReturnType<typeof subtaskDraft>>(), armed = new Set<string>();
  const watches = new WeakMap<AbortSignal, WatchedSubtask>();
  const wait = ports.wait;
  const subscribe: SubtaskConversationSource["subscribe"] = wait ? (target, invalidate, signal) => {
    const watch: WatchedSubtask = { target, readEpoch: 0 };
    watches.set(signal, watch);
    const retain = (update?: AgentSubtaskWait & { readEpoch: number }) => {
      watch.snapshot = update?.readEpoch === watch.readEpoch ? update.snapshot : undefined;
    };
    return subscribeSubtask<AgentSubtaskWait & { readEpoch: number }>(async (since, current) => {
      const readEpoch = watch.readEpoch;
      return { ...await wait(target, since, current), readEpoch };
    }, update => {
      retain(update);
      invalidate();
    }, signal, retain);
  } : ports.subscribe;
  const readProjection = async (target: string, signal: AbortSignal) => {
    const watch = watches.get(signal);
    if (watch?.target !== target) return ports.read(target, signal);
    const snapshot = watch.snapshot;
    watch.snapshot = undefined;
    if (snapshot) return snapshot;
    // Opaque owner versions do not order a wait against a direct read that overlaps it.
    watch.readEpoch++;
    try { return await ports.read(target, signal); }
    finally { watch.readEpoch++; watch.snapshot = undefined; }
  };
  const draft = (target: string) => { let one = drafts.get(target); if (!one) { one = subtaskDraft(ports.drafts, target); drafts.set(target, one); } return one; };
  const check = async (target: string, requestId: string, signal: AbortSignal): Promise<SubtaskActionOutcome> => {
    const saved = draft(target), again = () => check(target, requestId, new AbortController().signal);
    let result: AgentSubagentRequestResult;
    try {
      const local = await saved.checkUnsent(requestId, ports.text("action-failed"));
      if (local) return local;
      result = await ports.check(target, requestId, signal);
      if (result.state === "unknown") return { state: "unknown", check: again };
      await saved.settle(requestId, result.state === "applied");
    } catch { return { state: "unknown", check: again }; }
    return result.state === "applied" ? { state: "applied" } : { state: "not-applied", reason: result.reason };
  };
  /** A request is noted before it leaves, and stands there until its owner said what became of it. */
  const carry = async (view: MwSubtaskConversationView, input: { readonly request_id: string; readonly text?: string; readonly action?: { readonly id: string; readonly ref: string } }, signal: AbortSignal,
    run: () => ReturnType<AgentSubtaskSourcePorts["command"]>): Promise<SubtaskActionOutcome & { readonly result?: AgentSubagentRequestResult }> => {
    const { action, text } = input, saved = draft(view.target);
    const cancel = () => saved.cancelUnsent(input.request_id, ports.text("action-failed"));
    try {
      await saved.begin(input.request_id, text === undefined ? "action" : "input", view.binding, ports.draft?.(view.target) ? undefined : text, {
        ...(action ? { action } : {}),
        alongside: pending => (pending.action?.id === "answer" || pending.action?.id === "resume-answer") && (pending.binding !== view.binding || pending.action.id === "answer" && action?.id === "resume-answer" && pending.action.ref === action.ref),
        signal,
      });
    } catch (error) {
      if (error instanceof Error && error.name === "SubtaskPendingConflict") return { state: "not-applied", reason: ports.text("unknown") };
      if (signal.aborted) return cancel();
      throw error;
    }
    if (signal.aborted) return cancel();
    let result: Awaited<ReturnType<AgentSubtaskSourcePorts["command"]>>;
    try { result = await run(); } catch { return check(view.target, input.request_id, new AbortController().signal); }
    if (result.state === "unknown") return { state: "unknown", check: () => check(view.target, input.request_id, new AbortController().signal) };
    try { await saved.settle(input.request_id, result.state === "applied"); } catch { return { state: "unknown", check: () => check(view.target, input.request_id, new AbortController().signal) }; }
    return result.state === "applied" ? { state: "applied", result } : { state: "not-applied", reason: result.reason, ...(result.recovery ? { recovery: result.recovery } : {}), ...(result.details?.errors ? { errors: result.details.errors } : {}) };
  };
  const command = async (view: MwSubtaskConversationView, input: AgentSubagentCommand, signal: AbortSignal): Promise<SubtaskActionOutcome> => {
    const { result, ...outcome } = await carry(view, { request_id: input.request_id, ...("text" in input && (input.kind === "send" || input.kind === "continue") ? { text: input.text } : {}),
      ...("pending_id" in input ? { action: { id: input.kind, ref: JSON.stringify([input.pending_id, input.pending_revision]) } } : {}) }, signal, () => ports.command(view.target, input, signal));
    if (input.kind === "answer" && result?.state === "applied" && result.answer_delivery === "queued" && !signal.aborted) {
      const next = await command(view, { kind: "resume-answer", request_id: crypto.randomUUID(), child_run: input.child_run, pending_id: input.pending_id, pending_revision: input.pending_revision }, signal);
      return next.state === "not-applied" ? { ...next, reason: ports.text("answer-accepted") + " " + next.reason } : next;
    }
    return outcome;
  };
  // The page is read again with every change, and a long conversation has many replies that stay as they were.
  let drawn = new Map<string, MwSubtaskContent>();
  const source: SubtaskConversationSource & { flush(): Promise<void> } = {
    async flush() { await Promise.all([...drafts.values()].map(one => one.flush())); },
    ...(subscribe ? { subscribe } : {}), check,
    async read(target, signal) {
      let found: AgentSubtaskRead;
      try { found = await readProjection(target, signal); }
      catch (error) {
        if (error && typeof error === "object" && "status" in error && [401, 403, 404].includes(Number(error.status))) return { state: "denied", reason: ports.text("unavailable") };
        throw error;
      }
      const { conversation: data, parent, children, details, note, actions = [] } = found, child = data.child;
      const binding = JSON.stringify(child.child_run ?? null), running = !!child.queued || !data.fresh && ["starting", "running", "compacting", "awaiting-input", "awaiting-review", "pausing", "paused"].includes(data.phase);
      const held = !child.queued && ["failed", "stopped", "cancelled"].includes(data.phase) && !armed.has(target + binding);
      const cappedBudget = child.child_run && data.extend_budget_available ? child.budget : undefined;
      const unavailable = cappedBudget ? ports.text("budget-exhausted", { attempt: cappedBudget.attempt, max: cappedBudget.max_attempts, pct: 100 })
        : data.input_unavailable ?? (!child.child_run && !data.fresh ? ports.text("unavailable") : data.phase === "reconcile-required" ? ports.text("reconcile") : held ? ports.text("continue-note") : undefined);
      // What stands when no round is on: nothing yet, or what it waits for after its last one.
      const between = data.fresh ? "idle" : data.wait ? data.wait.held ? "held" : "waiting" : undefined;
      // A question of its own, or something to look at first, comes before what waits below it.
      const asked = data.phase === "awaiting-input" || data.phase === "reconcile-required" ? undefined : data.below;
      const state: StateRingState = asked ? asked : between === "held" ? "answer" : between ? between : child.queued ? "queued" : data.phase === "completed" ? "round-ended" : data.phase === "awaiting-input" ? "answer" : data.phase === "awaiting-review" ? "approval" : data.phase === "reconcile-required" ? "interrupted" : data.phase === "failed" ? "failed" : data.phase === "stopped" || data.phase === "cancelled" ? "stopped" : "running";
      const pending = await draft(target).pending(), before = drawn, reply = (words: string) => { const content = before.get(words) ?? replyContent(words); drawn.set(words, content); return content; };
      drawn = new Map();
      return { state: "available", view: {
        target, binding, ...(parent ? { parent } : {}), title: child.role_name ?? child.role_id, ...(child.task === undefined ? {} : { summary: child.task || ports.text("notice.task-unavailable") }), status: { state, label: note ?? runStateText(asked ? asked === "answer" ? "awaiting-input" : "awaiting-review" : between ?? (child.queued ? "queued" : data.phase)) }, running,
        ...(unavailable ? { inputUnavailable: unavailable } : {}),
        messages: data.messages.filter(message => message.notice === undefined || worded(message.notice) || isAgentHostNotice(message.notice)).map(message => ({ id: `${message.run.run_id}:${message.turn_id}`, role: message.kind === "user" ? "user" : message.kind === "assistant" ? "assistant" : "notice", content: message.kind === "assistant" ? reply(message.text) : { text: noticeText(message, ports.text) },
          ...(message.steer ? { receipt: ports.text(RECEIPT_KEYS[message.steer.state]) } : {}) })),
        details: [...(child.activity?.length ? [{ id: "process", title: ports.text("process"), content: { text: child.activity.map(activity => [activity.name, activity.target, activity.summary, activity.output].filter(Boolean).join("\n")).join("\n\n") } }] : []), ...(details ?? [])], children,
        actions: [...data.wait ? [{ id: "stop", ref: binding, label: ports.text("stop") }] : child.child_run && child.queue_unconfirmed ? [{ id: "stop", ref: binding, label: ports.text("stop") }]
          : cappedBudget ? [{ id: "extend-budget", ref: binding, label: ports.text("extend-budget") }]
          : !child.child_run || data.input_unavailable || data.phase === "reconcile-required" ? [] : data.queued_answer ? [{ id: "resume-answer", ref: JSON.stringify(data.queued_answer), label: ports.text("continue"), pendingSafe: true }] : running ? [{ id: "stop", ref: binding, label: ports.text("stop") }]
          : held ? [{ id: "continue", ref: binding, label: ports.text("continue"), title: ports.text("continue-note") }] : [], ...actions],
        ...(pending ? { pending: { blocking: !((pending.action?.id === "answer" || pending.action?.id === "resume-answer") && pending.binding !== binding), kind: pending.kind, requestId: pending.requestId, message: ports.text("unknown"), check: { id: "pending.check", ref: pending.requestId, label: ports.text("check") } } } : {}),
      } };
    },
    composer: view => ({ kind: "ai", entry: `subtask:${view.target}`, labels: ports.labels, sources: false, draft: { adapter: ports.draft?.(view.target) ?? draft(view.target).adapter },
      receiver: () => ({ label: view.title, icon: "user" }),
      delivery: () => ({ "next-boundary": { available: true }, interrupt: { available: false, reason: ports.labels.unsupported }, "after-run": { available: false, reason: ports.labels.unsupported } }),
      async submit(input, signal) {
        const result = await command(view, { kind: view.running ? "send" : "continue", request_id: input.request_id, child_run: JSON.parse(view.binding), text: input.text }, signal);
        return result.state === "applied" ? { state: "sent" } : result.state === "not-applied" ? { state: "failed", message: result.reason, ...(result.recovery ? { recovery: result.recovery } : {}) }
          : { state: "unknown", check: async () => { const found = await result.check(); return found.state === "applied" ? "sent" : found.state === "not-applied" ? "not-sent" : "unknown"; } };
      },
    }),
    async act(view, action, requestId, signal) {
      if (action.id === "pending.check") {
        const pending = await draft(view.target).pendings();
        if (pending.some(one => one.requestId === action.ref) || view.pending?.requestId === action.ref) return check(view.target, action.ref, signal);
        return { state: "not-applied", reason: ports.text("unavailable") };
      }
      if (action.id === "answer" || action.id === "resume-answer") {
        const answer = JSON.parse(action.ref) as { pending_id: string; pending_revision: number; text?: string; answers?: Extract<AgentSubagentCommand, { kind: "answer" }>["answers"] };
        return command(view, { ...answer, kind: action.id, request_id: requestId, child_run: JSON.parse(view.binding) }, signal);
      }
      if (action.id === "continue") { armed.add(view.target + view.binding); return { state: "applied" }; }
      if (action.id === "extend-budget") return command(view, { kind: "extend-budget", attempts: 3, request_id: requestId, child_run: JSON.parse(view.binding) }, signal);
      if (action.id === "stop") return command(view, { kind: "stop", request_id: requestId, child_run: JSON.parse(view.binding) }, signal);
      const own = ports.own?.(view, action);
      if (own) {
        const { result: _, ...outcome } = await carry(view, { request_id: requestId, action: { id: action.id, ref: requestId } }, signal, () => own(requestId, signal));
        return outcome;
      }
      if (ports.action) return ports.action(view, action, requestId, signal);
      return { state: "not-applied", reason: ports.text("unavailable") };
    },
  };
  return source;
}

type DrawnQuestion = AgentPendingQuestion & { unsaved?: InteractionValues };

interface SavedDraft {
  target: string;
  binding: string;
  id: string;
  adapter: ComposerDraftAdapter;
  flush(): Promise<unknown>;
  writing?: Promise<unknown>;
  failed?: { question: DrawnQuestion; values: InteractionValues };
}

/** The owner's original question renderer and interaction client inside the existing detail. No question is rebuilt from prose. */
export function createSubtaskQuestions(ports: {
  drafts: UiPageDrafts;
  render(question: AgentPendingQuestion): string | undefined;
  interaction(root: HTMLElement, host: InteractionClientHost): InteractionClient;
  /** A product with an existing question draft owner supplies it here. Otherwise use the page's draft store. */
  draft?(target: string, binding: string, question: AgentPendingQuestion): (ComposerDraftAdapter & { flush(): Promise<unknown> }) | undefined;
  /** Refresh the original target if a save fails after its controls have left. */
  refresh?(target: string): void;
  text(key: string): string;
}) {
  const questions = new Map<string, { binding: string; entries: Map<string, DrawnQuestion> }>(), drafts = new Map<string, SavedDraft>();
  const find = (target: string, binding: string, id: string) => {
    const list = questions.get(target);
    return list?.binding === binding ? list.entries.get(id) : undefined;
  };
  const draft = (target: string, binding: string, id: string, question: AgentPendingQuestion) => {
    const name = JSON.stringify([target, binding, id]); let saved = drafts.get(name);
    if (!saved) {
      const adapter = ports.draft?.(target, binding, question);
      const owner = adapter ? { adapter, flush: () => adapter.flush() } : subtaskDraft(ports.drafts, name);
      saved = { target, binding, id, adapter: owner.adapter, flush: owner.flush };
      drafts.set(name, saved);
    }
    return saved;
  };
  const mount: NonNullable<SubtaskConversationOptions["mountDetail"]> = (root, view, detail, submit) => {
    let question = find(view.target, view.binding, detail.id);
    if (!question) return;
    let release: (() => void) | undefined;
    const bind = (item: DrawnQuestion) => {
      release?.(); release = undefined;
      const html = ports.render(item);
      if (!html) return;
      root.innerHTML = html;
      if (item.answerable === false || !item.pending_revision) {
        // A history entry has no live draft owner. Keep its original values
        // and reason, without binding the current run to an older question.
        const fields = root.querySelector<HTMLFieldSetElement>("[data-ix-fields]");
        root.querySelector(".mw-ix-kicker")?.remove();
        if (fields) fields.disabled = !item.unsaved;
        if (item.unsaved) {
          const preview = ports.interaction(root, {});
          preview.write(item.unsaved);
          preview.destroy();
          const note = root.querySelector<HTMLElement>("[data-ix-note]");
          if (note) {
            note.textContent = ports.text("draft-unsaved");
            note.dataset.tone = "error";
            root.querySelector(".mw-ix-foot")?.replaceChildren(note);
          }
          // A local copy is selectable. It cannot submit, including on Enter.
          fields?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach(control => { control.readOnly = true; });
          fields?.querySelectorAll<HTMLButtonElement>("button").forEach(button => { button.disabled = true; });
          const form = root.querySelector<HTMLFormElement>("[data-ix-form]");
          if (form) form.onsubmit = event => event.preventDefault();
        } else root.querySelector(".mw-ix-foot")?.remove();
        root.querySelectorAll("[data-ix-action]").forEach(button => button.remove());
        return;
      }
      const saved = draft(view.target, view.binding, detail.id, item);
      const life = new AbortController();
      let edited = false, submitting = false;
      const problem = (text: string) => {
        const note = root.querySelector<HTMLElement>("[data-ix-note]");
        if (!life.signal.aborted && note) note.textContent = text;
      };
      const save = (values: InteractionValues) => {
        const writing = saved.adapter.write(JSON.stringify(values));
        saved.writing = writing;
        void writing.then(() => {
          if (saved.writing !== writing) return;
          saved.writing = undefined;
          if (saved.failed) { saved.failed = undefined; problem(""); }
        }, () => {
          if (saved.writing !== writing) return;
          saved.writing = undefined;
          saved.failed = { question: item, values };
          if (life.signal.aborted) ports.refresh?.(view.target);
          else problem(ports.text("draft-unsaved"));
        });
        return writing;
      };
      const editor: InteractionClient = ports.interaction(root, {
        onChange: () => {
          if (life.signal.aborted) return;
          edited = true;
          save(editor.read());
        },
        onSubmit: () => {
          if (life.signal.aborted || root.inert || submitting || editor.composing) return;
          const values = editor.read(), answer = questionAnswer(values);
          if (!answer) { problem(ports.text("answer-needed")); return; }
          // Keep this click bound to the same owner even if the card changes during the save.
          const action = { id: "answer", ref: JSON.stringify({ pending_id: item.pending_id, pending_revision: item.pending_revision, ...answer }), label: item.prompt };
          editor.showErrors({});
          submitting = true;
          void save(values).then(async () => {
            if (life.signal.aborted) return;
            const outcome = await submit(action);
            if (!life.signal.aborted && outcome?.state === "not-applied" && outcome.errors) editor.showErrors({ ...outcome.errors }, { focus: true });
          }).catch(() => problem(ports.text("draft-unsaved"))).finally(() => { submitting = false; });
        },
      });
      release = () => { life.abort(); editor.destroy(); };
      if (saved.failed) { editor.write(saved.failed.values); problem(ports.text("draft-unsaved")); }
      else void saved.adapter.read(life.signal).then(text => {
        if (text && !life.signal.aborted && !edited) editor.write(JSON.parse(text));
      }).catch(() => problem(ports.text("draft-unsaved")));
    };
    bind(question);
    return { update(next, item) {
      const latest = find(next.target, next.binding, item.id);
      if (!latest) return;
      // A draft echo is not a change of availability. Leave live controls alone.
      if (latest.unsaved !== question?.unsaved || latest.answerable !== question?.answerable || latest.unavailable_reason !== question?.unavailable_reason || latest.unavailable_code !== question?.unavailable_code) bind(latest);
      question = latest;
    }, destroy() { release?.(); } };
  };
  return {
    mount,
    /** An unverified read hides drafts until their owner can confirm or revoke visibility. */
    remember(target: string, binding: string, found: readonly DrawnQuestion[],
      visible: (prior: string) => boolean | undefined = prior => prior === binding): MwSubtaskDetail[] {
      const entries = new Map(found.map(question => [`question:${question!.pending_id}:${question!.pending_revision}`, structuredClone(question)]));
      // A peer can finish and continue before this window's save arrives.
      // Historical values are copy-only, even if the new run reuses an id.
      for (const [name, saved] of drafts) {
        if (saved.target !== target) continue;
        const allowed = visible(saved.binding);
        if (allowed === undefined) continue;
        if (!allowed) { saved.writing = undefined; drafts.delete(name); continue; }
        const current = saved.binding === binding && entries.get(saved.id);
        if (saved.failed && (!current || current.answerable === false)) {
          const key = current ? saved.id : "unsaved:" + name;
          entries.set(key, { ...saved.failed.question, unsaved: saved.failed.values, answerable: false });
        } else if (!saved.writing && !current) drafts.delete(name);
      }
      questions.set(target, { binding, entries });
      return [...entries].map(([id, question]) => ({ id, content: { text: question.prompt } }));
    },
    forget(target: string) {
      questions.delete(target);
      for (const [name, saved] of drafts) if (saved.target === target) { saved.writing = undefined; drafts.delete(name); }
    },
    async flush() { await Promise.all([...drafts.values()].map(one => one.flush())); },
  };
}

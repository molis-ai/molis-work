import { createHash } from "node:crypto";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ContextualCandidate, ContextualJudgeRequest, ContextualJudgeResponse, ContextualJudgment, SurfaceFocus,
} from "@molis-ai/molis-work-contracts/services/contextual";
import {
  contextualDigest, contextualCandidates, judgedCandidates, judgmentQuestions, judgmentState, planContextualLayout, privateObjectKinds, readContextualJudgment, type JudgmentWording,
} from "@molis-ai/molis-work-kernel/contextual";

/**
 * Host side of context-driven interaction (specs/archive/contextual-interaction §4, §5, §8). Candidates come from the caller's
 * authorized directory snapshot; the judgment only ranks them. One judgment per pane at a time: a newer request
 * aborts the older one, and a result is only ever returned for the context it was asked about.
 */

interface ContextualEvaluation {
  /** SystemOne answer body: `{ answers: { next, intent, surface, speak_up }, model?, usage? }`. */
  readonly body: unknown;
  readonly basis: "jev" | "replay";
  readonly model?: string;
}

export interface ContextualJudgmentPorts<Caller> {
  /** The caller's authorized directory; never widened here. */
  directory(caller: Caller): Promise<readonly ActionView[]>;
  /** Multi-question judgment. Absent means no judgment model is configured. */
  evaluate?(input: { state: string; questions: Record<string, unknown>; signal: AbortSignal; recordUse(): void }): Promise<ContextualEvaluation>;
  /** Whether `evaluate` can be asked right now (a connection is set up); false reads as “unconfigured”, not a failure. */
  configured?(): boolean;
  /** Preferences and conventions for this context, through `memory.recall`; absent or failing is not an error. */
  recall?(focus: SurfaceFocus, caller: Caller, signal: AbortSignal): Promise<{ state: "ok" | "off"; items: readonly { kind: string; text: string }[] }>;
  /** Redact secrets and mark instruction-shaped text before anything leaves the machine. */
  screen?(text: string): { text: string; notes: readonly string[] };
  /**
   * The wording of the two questions as the person left it in 设置 › 提示词. `revision()` is a cheap read that changes when they save or restore
   * it; the service checks it on every judgment and reads `text()` only when it really asks Jev. Without a register this service never evaluates.
   */
  readonly wording?: { revision(): string; text(focus: SurfaceFocus): { words: JudgmentWording; recordUse(): void } };
  /** Keep results of directories in different page languages apart. */
  locale?(): string | undefined;
  now?(): number;
  /** Upper bound for one judgment; the bar never waits on it (spec §8). */
  readonly timeoutMs?: number;
  /** How long recall may take before the judgment goes on without it. */
  readonly recallMs?: number;
}

type Fallback = NonNullable<ContextualJudgeResponse["receipt"]["fallback"]>;

export interface ContextualJudgmentService<Caller> {
  /** Candidates and the rule layout, without any model: what the bar shows at once. */
  candidates(request: ContextualJudgeRequest, caller: Caller): Promise<ContextualJudgeResponse>;
  /** The judged layout. Resolves with a rules layout (and the reason) when the judgment is unavailable. */
  judge(request: ContextualJudgeRequest, caller: Caller, signal?: AbortSignal): Promise<ContextualJudgeResponse>;
  /** Forget a pane's pending judgment, e.g. when its place changed. */
  cancel(paneId: string): void;
}

const CACHE_LIMIT = 64;

function callerIdentity(caller: unknown): string {
  if (typeof caller === "string" || typeof caller === "number") return String(caller);
  if (caller && typeof caller === "object") {
    const record = caller as { directory?: unknown; scope?: unknown; actor_id?: unknown };
    if (typeof record.directory === "string") return record.directory;
    if (typeof record.scope === "string" || typeof record.actor_id === "string") {
      return JSON.stringify([record.scope ?? null, record.actor_id ?? null]);
    }
  }
  return "";
}

function raceSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void work.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createContextualJudgmentService<Caller>(ports: ContextualJudgmentPorts<Caller>): ContextualJudgmentService<Caller> {
  const pending = new Map<string, AbortController>();
  const cache = new Map<string, { judgment: ContextualJudgment; options: string; digest: string; screened: readonly string[]; wording: string }>();
  const now = ports.now ?? Date.now;

  const respond = (request: ContextualJudgeRequest, candidates: readonly ContextualCandidate[], judgment: ContextualJudgment | null,
    receipt: { digest: string | null; screened: readonly string[]; fallback?: Fallback }): ContextualJudgeResponse => ({
    plan: planContextualLayout({ focus: request.focus, candidates, judgment, pinned: request.pinned, previous: request.previous, dismissed: request.dismissed }),
    judgment,
    receipt: { context_id: request.focus.context_id, state_digest: receipt.digest, candidate_count: candidates.filter(item => item.available).length,
      screened: receipt.screened, ...(receipt.fallback ? { fallback: receipt.fallback } : {}) },
  });

  // Cache entries are isolated by caller directory (Home, project scope, actor) and all judgment-relevant context fields.
  const cacheKey = (request: ContextualJudgeRequest, caller: Caller, personal: boolean, privateLanding: boolean) => {
    const { focus, landing, recent } = request;
    return createHash("sha256").update(JSON.stringify({
      caller: callerIdentity(caller),
      personal, privateLanding,
      focus: {
        context_id: focus.context_id,
        plugin_id: focus.plugin_id,
        activity: focus.activity,
        granularity: focus.granularity,
        object: [focus.object.kind, focus.object.id, focus.object.version ?? null, focus.object.title ?? null],
        selection_text: focus.selection_text,
        targets: focus.targets.map(target => [
          target.kind,
          target.role ?? null,
          target.text,
          target.anchor ?? null,
          target.head ?? null,
          target.ref ?? null,
        ]),
        surroundings: focus.surroundings
          ? [focus.surroundings.heading_path, focus.surroundings.before ?? null, focus.surroundings.after ?? null]
          : null,
        unsaved: Boolean(focus.unsaved),
        belongs_to: focus.belongs_to
          ? [
              focus.belongs_to.plugin_id,
              focus.belongs_to.kind,
              focus.belongs_to.id,
              focus.belongs_to.title,
              focus.belongs_to.state ?? null,
              focus.belongs_to.noun ?? null,
            ]
          : null,
        place: focus.place ?? null,
        side_tab: focus.side_tab ?? null,
      },
      landing: landing
        ? {
            plugin_id: landing.plugin_id,
            object: [landing.object.kind, landing.object.id, landing.object.title ?? null],
            position: landing.position,
            version: landing.version,
            targets: landing.targets?.map(target => [
              target.kind,
              target.role ?? null,
              target.text,
              target.anchor ?? null,
              target.head ?? null,
            ]) ?? null,
            surroundings: landing.surroundings
              ? [landing.surroundings.heading_path, landing.surroundings.before ?? null, landing.surroundings.after ?? null]
              : null,
          }
        : null,
      recent: recent ?? null,
    })).digest("hex");
  };

  return {
    async candidates(request, caller) {
      const candidates = contextualCandidates(await ports.directory(caller), request.focus, request.landing);
      return respond(request, candidates, null, { digest: null, screened: [], ...(candidates.some(item => item.available) ? {} : { fallback: "no_candidates" as const }) });
    },

    async judge(request, caller, outer) {
      pending.get(request.pane_id)?.abort();
      const controller = new AbortController();
      pending.set(request.pane_id, controller);
      const abort = () => controller.abort();
      outer?.addEventListener("abort", abort, { once: true });
      try {
        const views = await ports.directory(caller);
        const candidates = contextualCandidates(views, request.focus, request.landing);
        // A person's own space (Shelf and the like): what is in it never goes to the judgment, only its shape and kind.
        const privateKinds = privateObjectKinds(views);
        const { object, belongs_to } = request.focus;
        const personal = privateKinds.has(object.kind) || Boolean(belongs_to && privateKinds.has(belongs_to.kind));
        const privateLanding = Boolean(request.landing && privateKinds.has(request.landing.object.kind));
        if (!candidates.some(item => item.available)) return respond(request, candidates, null, { digest: null, screened: [], fallback: "no_candidates" });
        // A judgment asked under other words or another locale is not this one's answer: the person may have edited the questions or switched language since.
        const locale = ports.locale?.();
        const wording = `${ports.wording?.revision() ?? ""}\u0000${locale ?? ""}`;
        const key = cacheKey(request, caller, personal, privateLanding);
        const cached = cache.get(key);
        // A provider can edit a title or recommendation without changing the option’s identity.
        const options = JSON.stringify(candidates.map(item => [item.key, item.available, item.scope, item.origin, item.intent, item.title, item.provider_title, item.hint]));
        if (cached && cached.wording === wording && cached.options === options) {
          return respond(request, candidates, cached.judgment, { digest: cached.digest, screened: cached.screened });
        }
        if (!ports.evaluate || !ports.wording || ports.configured?.() === false) return respond(request, candidates, null, { digest: null, screened: [], fallback: "unconfigured" });

        let memory: readonly { kind: string; text: string }[] = [];
        const screened: string[] = [];
        if (personal || privateLanding) screened.push(readWorkbenchText("workbench.contextual.screened.private"));
        if (ports.recall && !personal && !privateLanding) {
          const recallSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(ports.recallMs ?? 400)]);
          try {
            const recalled = await raceSignal(ports.recall(request.focus, caller, recallSignal), recallSignal);
            if (recalled.state === "off") screened.push(readWorkbenchText("workbench.contextual.screened.memory-off"));
            else memory = recalled.items;
          } catch { screened.push(readWorkbenchText("workbench.contextual.screened.memory-unavailable")); }
        }
        if (controller.signal.aborted) return respond(request, candidates, null, { digest: null, screened, fallback: "aborted" });

        const state = judgmentState(request.focus, { recent: request.recent, memory, landing: request.landing, personal, privateLanding, options: judgedCandidates(candidates, request.focus) });
        const cleaned = ports.screen ? ports.screen(state.text) : { text: state.text, notes: [] };
        screened.push(...cleaned.notes);
        const digest = contextualDigest(cleaned.text);
        const started = now();
        const signal = ports.timeoutMs === undefined ? controller.signal : AbortSignal.any([controller.signal, AbortSignal.timeout(ports.timeoutMs)]);
        let evaluation: ContextualEvaluation;
        try {
          const prepared = ports.wording.text(request.focus);
          evaluation = await ports.evaluate({ state: cleaned.text, questions: judgmentQuestions(candidates, request.focus, prepared.words),
            signal, recordUse: prepared.recordUse });
        } catch {
          const fallback: Fallback = controller.signal.aborted ? "aborted" : signal.aborted ? "timeout" : "failed";
          return respond(request, candidates, null, { digest, screened, fallback });
        }
        if (controller.signal.aborted) return respond(request, candidates, null, { digest, screened, fallback: "aborted" });
        const judgment = readContextualJudgment(evaluation.body, candidates, evaluation.basis, now() - started, evaluation.model);
        if (!Object.keys(judgment.next).length) return respond(request, candidates, null, { digest, screened, fallback: "failed" });
        cache.set(key, { judgment, options, digest, screened, wording });
        while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        return respond(request, candidates, judgment, { digest, screened });
      } finally {
        outer?.removeEventListener("abort", abort);
        if (pending.get(request.pane_id) === controller) pending.delete(request.pane_id);
      }
    },

    cancel(paneId) {
      pending.get(paneId)?.abort();
      pending.delete(paneId);
    },
  };
}

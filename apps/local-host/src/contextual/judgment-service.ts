import { createHash } from "node:crypto";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  ContextualCandidate, ContextualJudgeRequest, ContextualJudgeResponse, ContextualJudgment, SurfaceFocus,
} from "@molis-ai/molis-work-contracts/services/contextual";
import {
  contextualDigest, contextualCandidates, judgedCandidates, judgmentQuestions, judgmentState, placesToJudge, planContextualLayout, privateObjectKinds, readContextualJudgment, type JudgmentQuestions, type JudgmentWording,
} from "./ranking.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

/**
 * Host side of context-driven interaction (specs/archive/contextual-interaction §4, §5, §8). Candidates come from the caller's
 * authorized directory snapshot; the judgment only ranks them. One judgment per pane at a time: a newer request
 * aborts the older one, and a result is only ever returned for the context it was asked about.
 */

/** Asks its questions about one piece of material. The answer body is `{ answers: { next, surface, place? } }`: each a picked `choice`, or `probabilities` over the options. */
export interface ContextualEvaluate<Caller> {
  (input: { state: string; questions: JudgmentQuestions; caller: Caller; signal: AbortSignal; recordUse(): void }): Promise<{ readonly body: unknown; readonly model?: string }>;
}

export interface ContextualJudgmentPorts<Caller> {
  /** The caller's authorized directory; never widened here. */
  directory(caller: Caller): Promise<readonly ActionView[]>;
  /** Whether the person keeps this object from AI. */
  keptFromAi?(caller: Caller, subject: { readonly kind: string; readonly id: string }): boolean;
  /** Absent means there is no Home, so no model. */
  readonly evaluate?: ContextualEvaluate<Caller>;
  /** Whether a model is there to ask right now; false reads as “unconfigured”, not a failure. */
  configured?(): boolean;
  /** Preferences and conventions for this context, through `memory.recall`; absent or failing is not an error. */
  recall?(focus: SurfaceFocus, caller: Caller, signal: AbortSignal): Promise<{ state: "ok" | "off"; items: readonly { kind: string; text: string }[] }>;
  /** Redact secrets and mark instruction-shaped text before anything leaves the machine. */
  screen?(text: string): { text: string; notes: readonly string[] };
  /**
   * The wording of the questions as the person left it in 设置 › 提示词. `revision()` is a cheap read that changes when they save or restore
   * it; the service checks it on every judgment and reads `text()` only when it really asks. Without a register this service never evaluates.
   */
  readonly wording?: { revision(): string; text(focus: SurfaceFocus, asks: { readonly place: boolean }): { words: JudgmentWording; recordUse(): void } };
  /** Keep results of directories in different page languages apart. */
  locale?(): string | undefined;
  now?(): number;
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

/** Cache entries are isolated by caller directory (Home, project scope, actor) and all judgment-relevant context fields. */
function judgmentCacheKey(request: ContextualJudgeRequest, caller: unknown, personal: boolean, privateLanding: boolean): string {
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
      targets: focus.targets.map(target => [target.kind, target.role ?? null, target.text, target.anchor ?? null, target.head ?? null, target.ref ?? null]),
      surroundings: focus.surroundings ? [focus.surroundings.heading_path, focus.surroundings.before ?? null, focus.surroundings.after ?? null] : null,
      unsaved: Boolean(focus.unsaved),
      belongs_to: focus.belongs_to
        ? [focus.belongs_to.plugin_id, focus.belongs_to.kind, focus.belongs_to.id, focus.belongs_to.title, focus.belongs_to.state ?? null, focus.belongs_to.noun ?? null]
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
          targets: landing.targets?.map(target => [target.kind, target.role ?? null, target.text, target.anchor ?? null, target.head ?? null]) ?? null,
          surroundings: landing.surroundings ? [landing.surroundings.heading_path, landing.surroundings.before ?? null, landing.surroundings.after ?? null] : null,
        }
      : null,
    recent: recent ?? null,
  })).digest("hex");
}

function judgmentResponse(
  request: ContextualJudgeRequest,
  candidates: readonly ContextualCandidate[],
  judgment: ContextualJudgment | null,
  receipt: { digest: string | null; screened: readonly string[]; fallback?: Fallback },
): ContextualJudgeResponse {
  return {
    plan: planContextualLayout({ focus: request.focus, candidates, judgment, pinned: request.pinned, previous: request.previous, dismissed: request.dismissed }),
    judgment,
    receipt: { context_id: request.focus.context_id, state_digest: receipt.digest, candidate_count: candidates.filter(item => item.available).length,
      screened: receipt.screened, ...(receipt.fallback ? { fallback: receipt.fallback } : {}) },
  };
}

export function createContextualJudgmentService<Caller>(ports: ContextualJudgmentPorts<Caller>): ContextualJudgmentService<Caller> {
  const pending = new Map<string, AbortController>();
  const cache = new Map<string, { judgment: ContextualJudgment; options: string; digest: string; screened: readonly string[]; wording: string }>();
  const now = ports.now ?? Date.now;

  return {
    async candidates(request, caller) {
      const candidates = contextualCandidates(await ports.directory(caller), request.focus, request.landing);
      return judgmentResponse(request, candidates, null, { digest: null, screened: [], ...(candidates.some(item => item.available) ? {} : { fallback: "no_candidates" as const }) });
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
        // A person's own space (Shelf and the like), and what they keep from AI: nothing in it ever goes to the judgment, only its shape and kind.
        const privateKinds = privateObjectKinds(views);
        const isPrivate = (subject: { readonly kind: string; readonly id: string } | undefined) => !!subject && (privateKinds.has(subject.kind) || ports.keptFromAi?.(caller, subject) === true);
        const personal = isPrivate(request.focus.object) || isPrivate(request.focus.belongs_to);
        const privateLanding = isPrivate(request.landing?.object);
        if (!candidates.some(item => item.available)) return judgmentResponse(request, candidates, null, { digest: null, screened: [], fallback: "no_candidates" });
        // A judgment asked under other words or another locale is not this one's answer: the person may have edited the questions or switched language since.
        const locale = ports.locale?.();
        const wording = `${ports.wording?.revision() ?? ""}\u0000${locale ?? ""}`;
        const key = judgmentCacheKey(request, caller, personal, privateLanding);
        const cached = cache.get(key);
        // A provider can edit a title or recommendation without changing the option’s identity.
        const options = JSON.stringify(candidates.map(item => [item.key, item.available, item.scope, item.origin, item.intent, item.title, item.provider_title, item.hint]));
        if (cached && cached.wording === wording && cached.options === options) {
          return judgmentResponse(request, candidates, cached.judgment, { digest: cached.digest, screened: cached.screened });
        }
        if (!ports.evaluate || !ports.wording || ports.configured?.() === false) return judgmentResponse(request, candidates, null, { digest: null, screened: [], fallback: "unconfigured" });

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
        if (controller.signal.aborted) return judgmentResponse(request, candidates, null, { digest: null, screened, fallback: "aborted" });

        const state = judgmentState(request.focus, { recent: request.recent, memory, landing: request.landing, personal, privateLanding, options: judgedCandidates(candidates, request.focus) });
        const cleaned = ports.screen ? ports.screen(state.text) : { text: state.text, notes: [] };
        screened.push(...cleaned.notes);
        const digest = contextualDigest(cleaned.text);
        const started = now();
        let evaluation: Awaited<ReturnType<ContextualEvaluate<Caller>>>;
        try {
          // Words from a person's own space are not sent, so there is nothing to tell a place by.
          const places = personal ? [] : placesToJudge(candidates, request.focus), prepared = ports.wording.text(request.focus, { place: places.length > 0 });
          evaluation = await ports.evaluate({ state: cleaned.text, questions: judgmentQuestions(candidates, request.focus, prepared.words, places),
            caller, signal: controller.signal, recordUse: prepared.recordUse });
        } catch {
          return judgmentResponse(request, candidates, null, { digest, screened, fallback: controller.signal.aborted ? "aborted" : "failed" });
        }
        if (controller.signal.aborted) return judgmentResponse(request, candidates, null, { digest, screened, fallback: "aborted" });
        const judgment = readContextualJudgment(evaluation.body, candidates, now() - started, evaluation.model);
        if (!judgment) return judgmentResponse(request, candidates, null, { digest, screened, fallback: "failed" });
        cache.set(key, { judgment, options, digest, screened, wording });
        while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
        return judgmentResponse(request, candidates, judgment, { digest, screened });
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

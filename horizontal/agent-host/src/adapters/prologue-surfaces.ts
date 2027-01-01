import { type ExactRef, type Runtime, type UiAction, type UiExpectedTarget, type UiSurface, createPrologueError, createSurfaceRefusal, isPrologueError, surfaceRefusalOf, type EffectKind, type PolicyRule } from "@prologue/sdk";
import type { SelectPrompt } from "../model-dispatch.js";
import { SURFACE_DECLINED, SURFACE_DENIED, SURFACE_FAILURE, SURFACE_PERSON_PAGE, SURFACE_READONLY, SURFACE_WORDS } from "../run-prompts.js";
import { GATEWAY_FEEDBACK, toolReply } from "../gateway-prompts.js";
import { ActionError, requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { type HostSurfaceAction, type HostSurfaceContext, type HostSurfaceDriver, type HostSurfaceExpectedTarget, type HostSurfacePointerTarget, type HostSurfaceRoundEnd, type HostSurfaceShot, isHostSurfaceRefusal } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { agentErrors } from "../errors.js";
import { type ReviewDecisionControl, reviewField, reviewText, surfacePermission } from "../review-decisions.js";
import type { PermissionSubject } from "@molis-ai/molis-work-contracts/platform/permissions";
import { deliverDesktopAct, describeBrowserAction, describeDesktopAction, surfaceActionWords, type SurfaceReviewDetail } from "./prologue-surface-review-words.js";
import { SURFACE_TOOLS } from "../tool-catalog.js";
import { RoundSteps, UnheardWords, waitForSurface } from "./prologue-surface-wait.js";
import type { AgentNoBrowser, AgentSurfaceWait, AgentToolOperationReviewDocument } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { TextRange } from "@molis-ai/molis-work-contracts/text-range";

type SurfaceRuntime = {
  readonly surfaces: Pick<Runtime["surfaces"], "attach" | "detach" | "reviewTarget" | "targetOfObservation">;
};

/** The original resource is read under the original round, never a later session's focus. */
async function hostAction(action: UiAction, readResourceText: (ref: ExactRef<"resource">) => Promise<string>): Promise<HostSurfaceAction> {
  switch (action.what) {
    case "text": return { what: "text", text: await readResourceText(action.body) };
    case "pointer": return { what: "pointer", x: action.x, y: action.y, button: action.button, clicks: action.clicks, ...(action.node ? { node: action.node } : {}) };
    case "key": return { what: "key", keys: [...action.keys] };
    case "navigate": return { what: "navigate", url: action.url };
    case "wait": return { what: "wait", ms: action.ms };
    case "upload": return { what: "upload", from: [...action.from] };
    case "download": return { what: "download", to: [...action.to] };
    case "scroll": return { what: "scroll", x: action.x, y: action.y, dx: action.dx, dy: action.dy };
    case "drag": return { what: "drag", x: action.x, y: action.y, to_x: action.toX, to_y: action.toY };
    case "hover": return { what: "hover", x: action.x, y: action.y };
    case "viewport": return { what: "viewport", width: action.width, mobile: action.mobile };
    case "app": return { what: "app", app: action.app };
    case "menu": return { what: "menu", path: [...action.path] };
  }
}

const refusal = (error: unknown): Error => isHostSurfaceRefusal(error)
  ? createSurfaceRefusal(error.refusal, { partial: error.partial === true })
  : error instanceof Error ? error : new Error(String(error));

interface SurfaceBinding {
  readonly driver: HostSurfaceDriver;
  readonly context: HostSurfaceContext;
  readonly target: ExactRef<"ui-target">;
  invalidate(): void;
  current(): boolean;
  detach(ended?: HostSurfaceRoundEnd): Promise<void>;
  checked<T>(operation: () => Promise<T>, expected?: UiExpectedTarget): Promise<T>;
  retainTextApproval(target: UiExpectedTarget, body: ExactRef<"resource">, focus: string): void;
  /** Where a screenshot of this binding's was taken. */
  shotOf(bytes: Uint8Array): string | undefined;
}

/** Whether the round's model reads pictures, as its settings said when the round began or changed to it, and whether it was given one of the page: it keeps that until the round ends. */
export interface RoundSight { reads: boolean; given: boolean }

/** One SDK target holds one exact context. Cleanup may outlive it, but cannot act on the next binding. */
function createSurfaceBinding(surfaces: SurfaceRuntime["surfaces"], driver: HostSurfaceDriver,
  session: ExactRef<"session">, sessionId: string, control: ReviewDecisionControl, whose: Pick<HostSurfaceContext, "plugin_id" | "withdrawn">,
  readResourceText: (ref: ExactRef<"resource">) => Promise<string>, sight: RoundSight, selectPrompt?: SelectPrompt): SurfaceBinding {
  let live = true, ended: HostSurfaceRoundEnd | undefined, released = false;
  let releasing: Promise<void> | undefined;
  let target: ExactRef<"ui-target"> | undefined;
  const textApprovals = new Map<string, { target: UiExpectedTarget; focus: string }>();
  // SDK assessment and dispatch receive the very same action held by the original plan.
  const pointerAssessments = new WeakMap<UiAction, HostSurfacePointerTarget>();
  const resourceKey = (ref: ExactRef<"resource">) => JSON.stringify([ref.kind, ref.id, ref.revision]);
  const invalidate = () => { live = false; textApprovals.clear(); };
  const shots = new WeakMap<Uint8Array, string>();
  const context: HostSurfaceContext = {
    session_id: sessionId, ...whose,
    assertCurrent() {
      if (!live) throw agentErrors.review_not_permitted("Round surface released", { key: "workbench.prologue.error.surface-released" });
      requireSynchronous(control.assertCurrent());
    },
    async beforeEffect() {
      context.assertCurrent();
      await control.beforeEffect();
      context.assertCurrent();
    },
  };
  const checked = async <T>(operation: () => Promise<T>, expected?: UiExpectedTarget): Promise<T> => {
    const check = () => { context.assertCurrent(); requireSynchronous(expected?.assertCurrent()); };
    try { check(); await context.beforeEffect(); check(); const value = await operation(); check(); return value; }
    catch (error) { throw refusal(error); }
  };
  const close = () => {
    invalidate();
    if (released) return Promise.resolve();
    return releasing ??= Promise.resolve().then(() => driver.release?.(context, ended)).then(() => { released = true; })
      .finally(() => { releasing = undefined; });
  };
  // Translate only failures from the driver. The round's own authority and resource checks
  // keep their original errors, and a partial action must still require reconciliation.
  const driverTool = async <T>(operation: () => Promise<T>): Promise<T> => {
    try { return await operation(); }
    catch (error) {
      const failure = refusal(error);
      if (surfaceRefusalOf(failure) || isPrologueError(failure)) throw failure;
      if (failure instanceof ActionError && failure.code === "actions.forbidden") {
        throw createPrologueError("EFFECT_NOT_AUTHORIZED", toolReply(SURFACE_DENIED, selectPrompt));
      }
      throw createPrologueError("HOST_RESPONSE_INVALID", toolReply(SURFACE_FAILURE, selectPrompt));
    }
  };
  const surface: UiSurface = {
    kind: driver.kind,
    assertCurrent: context.assertCurrent,
    identity: () => checked(() => driverTool(() => driver.identity(context))),
    scope: () => checked(() => driverTool(() => driver.scope(context))),
    async observe(kind, expected) {
      const bytes = await checked(() => driverTool(() => driver.observe(kind, context, expected)), expected);
      if (kind === "screenshot") shots.set(bytes, expected.scope);
      return bytes;
    },
    // Of a page only, and to the round's own model only: the computer hands a picture over with a step where its tree is not enough.
    showsModel: ({ session: by }) => driver.kind === "browser" && by === session.id && sight.reads && (sight.given = true),
    async perform(action, expected) {
      try {
        let dispatch: HostSurfaceExpectedTarget = expected;
        const pointer = pointerAssessments.get(action);
        if (pointer) dispatch = Object.freeze({ ...expected, assessed_pointer: pointer });
        if (action.what === "text" && driver.kind === "browser") {
          const key = resourceKey(action.body), approved = textApprovals.get(key);
          textApprovals.delete(key);
          if (approved) {
            if (approved.target.identity !== expected.identity || approved.target.scope !== expected.scope) {
              throw createSurfaceRefusal("outside-target");
            }
            dispatch = Object.freeze({ ...expected, approved_focus: approved.focus, assertCurrent() {
              requireSynchronous(expected.assertCurrent());
              requireSynchronous(approved.target.assertCurrent());
            } });
          }
        }
        const converted = await checked(() => hostAction(action, readResourceText), dispatch);
        // Once the driver was entered its own dispatch fence and receipt decide the outcome, including partial input.
        const receipt = await driverTool(() => driver.perform(converted, context, dispatch));
        return driver.kind === "desktop" ? deliverDesktopAct(receipt) : undefined;
      } catch (error) { throw refusal(error); }
    },
    ...(driver.kind === "desktop" ? {
      readiness: () => checked(async () => (await driver.readiness?.(context))?.refusal ?? "ready"),
    } : {}),
    ...(driver.assess ? { assess: (action: UiAction, expected: UiExpectedTarget) => checked(async () => {
      const converted = await hostAction(action, readResourceText); context.assertCurrent(); requireSynchronous(expected.assertCurrent());
      const assessed = await driver.assess!(converted, context, expected);
      if (assessed.pointer) pointerAssessments.set(action, Object.freeze({ ...assessed.pointer }));
      return assessed;
    }, expected) } : {}),
    close,
  };
  context.assertCurrent();
  target = surfaces.attach(surface, { owner: session }).ref;
  return { driver, context, target, checked, invalidate,
    retainTextApproval(original, body, focus) {
      context.assertCurrent();
      requireSynchronous(original.assertCurrent());
      textApprovals.set(resourceKey(body), { target: original, focus });
    },
    shotOf: bytes => shots.get(bytes),
    current() { try { context.assertCurrent(); return true; } catch { return false; } },
    detach(reason) { ended ??= reason; invalidate(); return surfaces.detach(target!); },
  };
}

/** Retire every binding before awaiting any cleanup; report failures only after all original cleanups settled. */
async function detachSurfaceBindings(bindings: readonly SurfaceBinding[], ended?: HostSurfaceRoundEnd): Promise<void> {
  for (const binding of bindings) binding.invalidate();
  const outcomes = await Promise.allSettled(bindings.map(binding => binding.detach(ended)));
  const failures = outcomes.flatMap(outcome => outcome.status === "rejected" ? [outcome.reason] : []);
  if (failures.length) throw new AggregateError(failures, "Round surface release incomplete");
}

/**
 * The side panel's browser, as Prologue's interface control (specs/archive/side-panel D05–D10). The local Host implements
 * the driver; here it is attached to the runtime for one business session at a time, and every look and action goes
 * through Prologue's rules: looking is allowed, each action stops for the person, a site the person allowed stops
 * asking for everything but sending files, and a blocked site cannot even be looked at.
 */
export interface PrologueSurfacePorts {
  /**
   * The browser page of one conversation in the project that owns its session (its board), or null when there is none to offer. `conversation`
   * stays the same when the conversation goes on in a fresh session, and so does its page (Decision 138).
   */
  driverFor(owner: string, conversation: string): HostSurfaceDriver | null | Promise<HostSurfaceDriver | null>;
  /** The person turned AI's use of the browser off: that is why there is none to offer. */
  browserOff?(): boolean;
  /** The page the person has open themselves in that project, to look at (`HostSurfaceDriver.looks_only`); null while they have none. */
  personPage?(owner: string): HostSurfaceDriver | null;
  /** That conversation is archived or deleted: nothing is kept open for it. */
  conversationOver?(owner: string, conversation: string): Promise<void>;
  /**
   * The one desktop desk, when the person turned AI's use of the computer on; null when it is off or this
   * process has no desk (specs/computer-use). One computer per Home, so the same driver is offered to every round.
   */
  desktop?(): HostSurfaceDriver | null;
}

/** Actions a site the person allowed runs without asking. Sending or saving a file always asks. */
const SITE_ALLOWED_ACTIONS = ["pointer", "key", "text", "navigate", "scroll", "drag", "hover"] as const;

// Desktop-only actions are asked too. An unnamed surface action is denied, so switching apps never reached a confirm card.
const ASKED_ACTIONS = [...SITE_ALLOWED_ACTIONS, "upload", "download", "app", "menu"] as const;

const SURFACE_TOOL_NAMES: readonly string[] = SURFACE_TOOLS;

/** The scope of a page that has opened no site (`HostSurfaceDriver.scope`). */
export const BLANK_PAGE = "about:blank";

/**
 * Rules the runtime starts with. "ask" is named per action: on the whole surface it would also cover looking.
 *
 * The person's site decisions are not among them. A site they let AI act on, like an application, is their lasting allow in the permission
 * service: every step is asked, and that allow answers it on record (`standingPlaces`), until they take it back, which stops the round that
 * rests on it. A blocked site is refused by the driver itself, before it looks or acts.
 */
export function surfaceRules(): PolicyRule[] {
  return [
    { source: "runtime", effect: "allow", match: { what: "surface", action: "observe" } },
    // Waiting changes nothing on the page, so it is not asked about (user decision, specs/post-merge-review PMR-29).
    { source: "runtime", effect: "allow", match: { what: "surface", action: "wait" } },
    // Nor does how wide it is laid out here: the site hears of a window of another size.
    { source: "runtime", effect: "allow", match: { what: "surface", action: "viewport" } },
    ...ASKED_ACTIONS.map(action => ({ source: "runtime" as const, effect: "ask" as const, match: { what: "surface" as const, action } })),
  ];
}

export interface SurfaceAttachment {
  /** The surface tools this round gets: all three, looking only, or none. */
  readonly tools: readonly string[];
  /** Why this round has less than all three, in words for the model and the person; null when nothing is missing. */
  readonly notices: readonly OwnedPrompt[];
  /** Which surfaces are attached this round, so the guidance can name the browser, the desktop, or both. */
  readonly surfaces: readonly ("browser" | "desktop")[];
  /** Range reads use only this round's browser binding. */
  readonly readObservationText?: (id: string, offset: number, length?: number) => Promise<TextRange | undefined>;
  /** The desk's target id when the desktop is attached, so the round's record knows its calls are desktop steps. */
  readonly desktop_target?: string;
  /** What the person can change for it to have the browser it has not (`AgentRunView.no_browser`). */
  readonly no_browser?: AgentNoBrowser;
  readonly sight?: RoundSight;
  /** What the person wrote to the round and it was not given yet: the round's control says so, and a look that waits stops waiting for it. */
  readonly words?: UnheardWords;
  readonly steps?: RoundSteps;
  /** Bound to this exact attachment, not the session's later current round. */
  noteRun(runId: string): void;
  release(ended?: HostSurfaceRoundEnd): Promise<void>;
}

export interface PrologueSurfaces {
  /**
   * Attach the surfaces this round may use: its conversation's browser page, the person's own to look at, and the one desktop desk, in
   * this order, which is the order the model finds them in. A read-only round only looks. Attaching takes neither: the driver gives its page or computer to the first round that looks, until that round
   * ends, and any other waits for it (`beforeLook`). `allowed` is asked again before each look and act.
   */
  attach(session: { readonly ref: ExactRef<"session"> }, owner: string, sessionId: string, options: { readonly readOnly: boolean; readonly allowed: () => boolean; readonly pluginId?: string; readonly control: ReviewDecisionControl; readonly goal?: string; readonly vision?: boolean; readonly projectId?: string | null; readonly selectPrompt?: SelectPrompt; /** The session the conversation began in; this one when it says nothing. */ readonly conversation?: string }): Promise<SurfaceAttachment>;
  /** Capture the SDK's original plan and its exact attached driver once for this card. */
  review(runId: string, sessionRefId: string, effect: ExactRef<"effect">,
    subject: { readonly surface: "browser" | "desktop"; readonly scope: string; readonly action: string }): SurfaceReviewTarget;
  /**
   * The redactor Prologue calls before a screenshot may leave: only the driver's own covered screenshots pass. One of the browser's is
   * kept for the person on the way, or the look fails.
   */
  redact(bytes: Uint8Array): Promise<Uint8Array>;
  /**
   * Holds a look back while the interface it is of is the person's or another round's (`waitForSurface`). Answers null once the look may go
   * ahead, and otherwise why there is none, for the model.
   */
  beforeLook(sessionRefId: string, targetId: string, signal: AbortSignal | undefined): Promise<string | null>;
  /** Why nothing may be done on this interface at all, before anybody is asked to allow it; null when it is an ordinary step. */
  beforeAct(sessionRefId: string, target: string | undefined): string | null;
  /** The interface a call of one of the surface tools is about: the one it names, or the one its observation is of. */
  targetOf(input: unknown): string | undefined;
  /** A step of the round's begins, of this interface or of none: it is at the one it has, or at something else (`HostSurfaceDriver.turned`). */
  stepping(sessionRefId: string, target: string | undefined): void;
  /** The step whose look begins now. A round's looks come one after another, so a screenshot is of the last one named. */
  looking(sessionRefId: string, step: SurfaceLook): void;
  /** Whether this run still holds its original binding. Review decisions additionally require the exact effect. */
  current(runId: string, sessionRefId: string, kind: "browser" | "desktop"): boolean;
  /** A conversation is archived or deleted, once its round has ended. A page that does not close is no reason to keep the conversation. */
  over(owner: string, conversation: string): Promise<void>;
  close(): Promise<void>;
}

export interface SurfaceReviewTarget extends ReviewDecisionControl {
  describe(action: string, summary: string, typed?: string, uiProposal?: { readonly action: Readonly<Record<string, unknown>>; readonly irreversible?: string }): Promise<SurfaceReviewDetail>;
  appName(bundleId: string): Promise<string>;
  /** Whether the page shows another site inside it, where a step could land. True when that cannot be told of the page this step is about. */
  showsOtherSites(): Promise<boolean>;
  retainTextApproval(body: ExactRef<"resource">, focus: string): void;
}

/** The step a look was asked for in. */
export interface SurfaceLook { readonly run_id: string; readonly call_id: string }

interface SurfaceRound extends ReviewDecisionControl {
  readonly session: string;
  look?: SurfaceLook;
  readonly sight: RoundSight;
  readonly words: UnheardWords;
  readonly steps: RoundSteps;
  readonly selectPrompt: SelectPrompt | undefined;
  readonly bindings: SurfaceBinding[];
  readonly run: string | undefined;
  current(): boolean;
  noteRun(runId: string): void;
  release(ended?: HostSurfaceRoundEnd): Promise<void>;
}

/** Session serialization belongs to the adapter; this holds only that round's attached SDK targets. */
function surfaceRound(session: string, control: ReviewDecisionControl, sight: RoundSight, selectPrompt: SelectPrompt | undefined,
  named: (round: SurfaceRound) => void, retired: (round: SurfaceRound) => void, settled: (round: SurfaceRound) => void): SurfaceRound {
  let live = true, run: string | undefined, releasing: Promise<void> | undefined;
  let authority: ReviewDecisionControl | undefined = control;
  const bindings: SurfaceBinding[] = [];
  const round: SurfaceRound = {
    session, sight, words: new UnheardWords(), steps: new RoundSteps(now => { for (const { driver, context } of bindings) driver.step?.(context, now); }), selectPrompt, bindings, get run() { return run; },
    assertCurrent() {
      if (!live || !authority) throw agentErrors.review_not_permitted("Round surface released", { key: "workbench.prologue.error.surface-released" });
      requireSynchronous(authority.assertCurrent());
    },
    async beforeEffect() { round.assertCurrent(); await authority!.beforeEffect(); round.assertCurrent(); },
    current() { try { round.assertCurrent(); return true; } catch { return false; } },
    noteRun(runId) {
      round.assertCurrent();
      if (run && run !== runId) throw agentErrors.review_not_permitted("Cannot rebind an existing surface to another run", { key: "common.error.forbidden" });
      run = runId; named(round);
      // Only the round itself is asked about: a switch turned off since the attach refuses its next look, not the round.
      for (const binding of bindings) binding.driver.noteRun?.(binding.context, runId);
    },
    release(ended) {
      live = false; retired(round);
      return releasing ??= detachSurfaceBindings(bindings, ended).then(() => { bindings.length = 0; authority = undefined; settled(round); })
        .finally(() => { releasing = undefined; });
    },
  };
  return round;
}

export function emptySurfaceAttachment(...notices: OwnedPrompt[]): SurfaceAttachment {
  return { tools: [], surfaces: [], notices, noteRun() {}, release: async () => {} };
}

/** Review helpers receive bound methods, so none can silently use a newer round's driver context. */
function surfaceReviewTarget(binding: SurfaceBinding, expected: UiExpectedTarget): SurfaceReviewTarget {
  const { driver, context, checked } = binding;
  const assertCurrent = () => {
    context.assertCurrent();
    requireSynchronous(expected.assertCurrent());
  };
  assertCurrent();
  const details = {
    ...(driver.describeNode ? { describeNode: (node: string) => checked(() => driver.describeNode!(node, context, expected), expected) } : {}),
  };
  return {
    assertCurrent,
    beforeEffect: () => checked(async () => {
      const scope = await driver.scope(context);
      assertCurrent();
      const identity = await driver.identity(context);
      assertCurrent();
      if (identity !== expected.identity || scope !== expected.scope) throw agentErrors.review_not_permitted("Observed page or window changed", { key: "workbench.prologue.error.surface-changed" });
    }, expected),
    async describe(action, summary, typed, uiProposal) {
      const describe = driver.kind === "desktop" ? describeDesktopAction : describeBrowserAction;
      const field = action === "text" && driver.focusedField
        ? await checked(() => driver.focusedField!(context, expected), expected) : undefined;
      const detail = await describe(field ? { ...details, focusedField: async () => field } : details, action, summary, typed, uiProposal);
      assertCurrent();
      return field?.focus ? { ...detail, focus: field.focus } : detail;
    },
    async appName(bundleId) {
      const app = await checked(async () => driver.currentApp?.(context, expected) ?? null, expected);
      return app?.bundle_id === bundleId ? app.name : bundleId;
    },
    async showsOtherSites() {
      try { return await checked(async () => await driver.framesOtherSites?.(context) ?? false); }
      // A page that is another by now is refused by the runtime as the step is done, and the model looks again: nobody is asked about it.
      catch { return checked(() => driver.identity(context)).then(now => now === expected.identity, () => true); }
    },
    retainTextApproval: (body, focus) => binding.retainTextApproval(expected, body, focus),
  };
}

export function createPrologueSurfaces(runtime: () => SurfaceRuntime, ports: PrologueSurfacePorts,
  readText: (ref: ExactRef<"resource">) => Promise<string>, networkOpen: (sessionId: string) => boolean,
  /** A browser screenshot a round took, for the person to see in its conversation (prologue-pictures.ts). The computer keeps its own record of its looks. */
  keep?: (session: string, shot: { readonly bytes: Uint8Array; readonly look: SurfaceLook | undefined; readonly site?: string; readonly view?: HostSurfaceShot }, assertCurrent: () => void) => Promise<void>,
  /** Hears what a round waits for before its look, and that it no longer does, so its conversation can say so. */
  waits?: (runId: string, waiting: AgentSurfaceWait | null) => void): PrologueSurfaces {
  const sessions = new Map<string, SurfaceRound>(), runs = new Map<string, SurfaceRound>();
  const rounds = new Set<SurfaceRound>();
  let closed = false;
  const requireOpen = () => { if (closed) throw agentErrors.review_not_permitted("Surface control is closing", { key: "workbench.prologue.error.surface-closing" }); };
  const attachDriver = (round: SurfaceRound, driver: HostSurfaceDriver, session: ExactRef<"session">, sessionId: string,
    { allowed, pluginId, selectPrompt }: { readonly allowed: () => boolean; readonly pluginId?: string; readonly selectPrompt?: SelectPrompt }) => {
    round.assertCurrent();
    // Each look and act asks again: whether the round may still use the panel and, as the browser is the network, the person's switch for
    // that (115-2). The desktop's applications follow their own grants.
    const refused = (): OwnedPrompt | undefined => !allowed() ? SURFACE_DENIED
      : driver.kind === "browser" && !networkOpen(session.id) ? GATEWAY_FEEDBACK.networkOff : undefined;
    const control: ReviewDecisionControl = {
      beforeEffect: () => round.beforeEffect(),
      assertCurrent() {
        round.assertCurrent();
        const why = refused();
        if (why) throw createPrologueError("EFFECT_NOT_AUTHORIZED", toolReply(why, selectPrompt));
      },
    };
    const binding = createSurfaceBinding(runtime().surfaces, driver, session, sessionId, control,
      { ...(pluginId ? { plugin_id: pluginId } : {}), withdrawn: () => refused() !== undefined }, readText, round.sight, selectPrompt);
    round.bindings.push(binding);
    return binding;
  };
  return {
    async attach(session, owner, sessionId, options) {
      requireOpen(); requireSynchronous(options.control.assertCurrent());
      if (sessions.has(session.ref.id)) throw agentErrors.session_busy("Previous round has not released its surface", { key: "workbench.prologue.error.surface-busy" });
      const round = surfaceRound(session.ref.id, {
        assertCurrent() { requireOpen(); requireSynchronous(options.control.assertCurrent()); },
        beforeEffect: () => options.control.beforeEffect(),
      }, { reads: options.vision === true, given: false }, options.selectPrompt, item => { runs.set(item.run!, item); }, item => {
        if (sessions.get(item.session) === item) sessions.delete(item.session);
        if (item.run && runs.get(item.run) === item) runs.delete(item.run);
      }, item => { rounds.delete(item); });
      sessions.set(session.ref.id, round); rounds.add(round);
      try {
        await round.beforeEffect();
        // Offline there is no browser to offer, and the computer stays the round's.
        const online = networkOpen(session.ref.id), browser = online ? await ports.driverFor(owner, options.conversation ?? session.ref.id) : null; round.assertCurrent();
        const no_browser = browser ? undefined : !online ? "network" as const : ports.browserOff?.() ? "ai" as const : undefined;
        const browserBinding = browser ? attachDriver(round, browser, session.ref, sessionId, options) : undefined;
        const theirs = browserBinding && ports.personPage?.(owner);
        const readable = [browserBinding, theirs ? attachDriver(round, theirs, session.ref, sessionId, options) : undefined].filter(binding => binding?.driver.readObservationText);
        const readObservationText: SurfaceAttachment["readObservationText"] = readable.length ? async (id, offset, length) => {
          const binding = readable.find(item => item!.driver.holdsObservationText?.(id) !== false);
          return binding?.checked(() => binding.driver.readObservationText!(id, offset, length, binding.context));
        } : undefined;
        const desktop = ports.desktop?.(); round.assertCurrent();
        const desk = desktop ? attachDriver(round, desktop, session.ref, sessionId, options) : undefined;
        if (desk) desk.driver.describeRound?.(desk.context, { run_id: null, project_id: options.projectId ?? null, goal: options.goal ?? "" });
        round.assertCurrent();
        const present = [...new Set(round.bindings.map(binding => binding.driver.kind))];
        const notices = present.length && options.readOnly ? [SURFACE_READONLY] : [];
        return { tools: !present.length ? [] : options.readOnly ? SURFACE_TOOL_NAMES.filter(name => name !== "surface-act") : SURFACE_TOOL_NAMES,
          notices, surfaces: present, ...(desk ? { desktop_target: desk.target.id } : {}), ...(no_browser ? { no_browser } : {}),
          ...(readObservationText ? { readObservationText } : {}),
          sight: round.sight, words: round.words, steps: round.steps, noteRun: round.noteRun, release: round.release };
      } catch (error) {
        try { await round.release("failed"); } catch (cleanup) { throw new AggregateError([error, cleanup], "Surface binding and cleanup failed"); }
        throw error;
      }
    },
    review(runId, sessionRefId, effect, subject) {
      const round = runs.get(runId);
      const original = runtime().surfaces.reviewTarget(effect);
      const binding = round?.bindings.find(item => item.driver.kind === subject.surface && !item.driver.looks_only);
      // A switch, and a navigation that leaves for another site, are approved for their destination (the SDK's own scope for them).
      // The driver still checks the window or page they leave.
      const leaving = subject.surface === "desktop" ? subject.action === "app" : subject.action === "navigate";
      if (round?.session !== sessionRefId || !binding || !original
        || original.targetRef.kind !== binding.target.kind || original.targetRef.id !== binding.target.id
        || original.targetRef.revision !== binding.target.revision || !leaving && original.expected.scope !== subject.scope) {
        throw agentErrors.review_not_permitted("Observation does not match the reviewed surface", { key: "workbench.prologue.error.surface-mismatch" });
      }
      return surfaceReviewTarget(binding, original.expected);
    },
    current(runId, sessionRefId, kind) {
      const round = runs.get(runId);
      return !!round && round.session === sessionRefId && round.current()
        && round.bindings.some(binding => binding.driver.kind === kind && !binding.driver.looks_only && binding.current());
    },
    async beforeLook(session, targetId, signal) {
      const round = sessions.get(session), binding = round?.bindings.find(item => item.target.id === targetId);
      if (!round || !binding) return null;
      const outcome = await waitForSurface(binding.driver, binding.context, { signal, current: binding.current, words: round.words,
        tell: waiting => { if (round.run) waits?.(round.run, waiting); } });
      return outcome === "look" ? null : toolReply(outcome === "words" ? SURFACE_WORDS : SURFACE_DECLINED, round.selectPrompt);
    },
    targetOf(input) {
      const { target, observation } = (input ?? {}) as { target?: unknown; observation?: unknown };
      return typeof target === "string" ? target : typeof observation === "string" ? runtime().surfaces.targetOfObservation({ kind: "observation", id: observation, revision: 1 })?.ref.id : undefined;
    },
    beforeAct(session, targetId) {
      const round = sessions.get(session), binding = round?.bindings.find(item => item.target.id === targetId);
      return binding?.driver.looks_only ? toolReply(SURFACE_PERSON_PAGE, round!.selectPrompt) : null;
    },
    stepping(session, at) {
      for (const { driver, context, target } of sessions.get(session)?.bindings ?? []) driver.turned?.(context, target.id !== at);
    },
    looking(session, step) {
      const round = sessions.get(session);
      if (round) round.look = step;
    },
    async redact(bytes) {
      for (const round of rounds) for (const binding of round.bindings) {
        // The person's own page is one driver for every round that looks at it, and two pages can look the same: only the binding that these very
        // bytes were read through says whose picture it is.
        const scope = binding.shotOf(bytes), browser = binding.driver.kind === "browser";
        if (!binding.current() || browser && scope === undefined || !binding.driver.masked(bytes)) continue;
        if (browser) await keep?.(round.session, { bytes, look: round.look, ...(scope && scope !== BLANK_PAGE ? { site: scope } : {}), view: binding.driver.shotOf?.(bytes) }, binding.context.assertCurrent);
        return bytes;
      }
      throw new Error("Screenshot failed the redaction check");
    },
    over: async (owner, conversation) => {
      await ports.conversationOver?.(owner, conversation).catch((error: unknown) => { hostLog.warn("agent-host", "conversation_page_not_closed", error); });
    },
    async close() {
      closed = true;
      const outcomes = await Promise.allSettled([...rounds].map(round => round.release("stopped")));
      const failures = outcomes.flatMap(outcome => outcome.status === "rejected" ? [outcome.reason] : []);
      if (failures.length) throw new AggregateError(failures, "Surface control cleanup incomplete");
    },
  };
}

/**
 * The places whose lasting allow answers this step, the one it ends in first; none for a step that is asked every time (a file sent or saved,
 * an application opened, a page that is no site). A navigation is a step of the page it leaves too, and a page that has opened nothing is no site: leaving it is asked about, except for a page
 * of this computer, which only the project's own choice answers then (`localPage`), never a lasting allow.
 */
export function standingPlaces(subject: { readonly surface: string; readonly action: string; readonly scope: string }, kind: EffectKind, from: string | undefined): Extract<PermissionSubject, { kind: "desktop_app" | "browser" }>[] {
  if (subject.surface === "desktop") return reversibleAppAction(subject.action, kind) ? [{ kind: "desktop_app", bundleId: subject.scope }] : [];
  if (subject.surface !== "browser" || !(SITE_ALLOWED_ACTIONS as readonly string[]).includes(subject.action)) return [];
  const target = surfacePermission(subject, true)?.subject;
  const sites = [...new Set([subject.scope, ...(from === undefined || from === BLANK_PAGE && target !== undefined && servedHere(target) ? [] : [from])])].map(scope => surfacePermission({ ...subject, scope }, true)?.subject);
  return sites.flatMap(site => site?.kind === "browser" ? [site] : []).length === sites.length ? sites as Extract<PermissionSubject, { kind: "browser" }>[] : [];
}

/** Whether a place is a page this computer serves (`isLoopbackHostname`): a name of this machine, not of the person's network. */
export const servedHere = (place: PermissionSubject): boolean => place.kind === "browser" && isLoopbackHostname(new URL(place.origin).hostname);

/** Acting inside an app, not opening one or moving a file across: what a person may allow in that app for good (Decision 70). */
export const reversibleAppAction = (action: string, proposalKind: EffectKind): boolean =>
  proposalKind === "external_send" && !["app", "upload", "download"].includes(action);

/** The approval card for one desktop action. Acting inside an app (the SDK's `external_send`) may be allowed for the rest of the round; what the driver calls irreversible (`destructive`) is asked every time. */
export async function desktopActionCard(
  target: SurfaceReviewTarget | undefined,
  action: string, scope: string, label: string, typed: string | undefined, proposalKind: EffectKind,
  uiProposal?: { readonly action: Readonly<Record<string, unknown>>; readonly irreversible?: string },
) {
  const detail = target ? await target.describe(action, label, typed, uiProposal) : { words: [label], reviewable: false };
  const appName = target ? await target.appName(scope) : scope;
  const reversible = detail.reviewable && reversibleAppAction(action, proposalKind), actionWords = surfaceActionWords(action, "desktop");
  const document: AgentToolOperationReviewDocument = { kind: "tool-operation", tool: "surface-act",
    summary_text: [reviewText("workbench.assistant-review.surface.in-app"), " ", appName, " · ", ...actionWords],
    ...(reversible ? { round_allow: { app: scope, label: appName } } : {}), fields: [
      reviewField("app", { value: appName }), reviewField("action", { value_text: actionWords }), reviewField("detail", { value_text: detail.words }),
      ...(action === "upload" || action === "download" ? [reviewField("warning", { value_text: [reviewText("workbench.assistant-review.surface.app-transfer-warning")] })] : []),
    ] };
  return { reviewable: detail.reviewable, focus: detail.focus, document };
}

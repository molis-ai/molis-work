import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTION_ERROR_KIND_NAMES, ActionError, defineErrorCodes, isActionErrorKind, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionErrorKind, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { evaluationActions, type EvaluationModelChoice, type EvaluationPointVerdict, type EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { MEMORY_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/memory";
import type { ObservationFailureClass } from "@molis-ai/molis-work-contracts/services/observation";
import {
  EVALUATION_HOME_TABLES, EvaluationBenchFailure, EvaluationService,
  type EvaluationBench, type EvaluationBenchRequest, type EvaluationBenchResult,
  type EvaluationJudge, type EvaluationJudgeQuestion, type EvaluationReplayScenario,
} from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { homeBrowser, lendHomeBrowser, type LocatedBrowser } from "@molis-ai/molis-work-service-browser";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { materialPrompt, promptRequest } from "../agent-definitions/instructions.js";
import { EVALUATION_JUDGE } from "../agent-definitions/system-prompts.js";
import {
  hostTextForCommit, hostTextGeneration, type HostCompleteText, type HostTextReceipt, type ModelProviderStore,
  configuredRunModel,
} from "@molis-ai/molis-work-service-models";
import { LOCAL_OWNER_PERMISSIONS } from "../local-web-actions.js";
import { bindLocalWebActions } from "../local-web-actions.js";
import { dispatchNativePluginJsonHttp } from "../native-plugin-http.js";
import { inheritedNetworkNames } from "@molis-ai/molis-work-host-base/pinned-http";
import { platformChanged } from "../platform-sync-catalog.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import { resolveConfiguredHome } from "../product-home.js";
import { PRODUCT_VERSION } from "../product-version.js";
import { WORK_RECORDS_PRIORITY, projectDeletedRegistrar } from "../project-deleted-hooks.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { homeBinding, hostLog } from "@molis-ai/molis-work-host-base";
import type { RoomModel } from "./room.js";

export const evaluationHostErrors = defineErrorCodes("evaluation_host", {
  /** The person has no text model to do a question with. */
  model_required: "unavailable",
  /** Questions that have a plugin made need a browser to check its pages in. */
  browser_required: "unavailable",
  /** In a question's room, an action whose effect would reach past the room. */
  outside_room: "forbidden",
});

/** What a recorded capability refuses with inside a question's environment. The Assistant sees these as it would any owner's refusal. */
export const recordedCapabilityErrors = defineErrorCodes("recorded_capability", {
  /** No answer is kept for what was asked. */
  nothing: "not_found",
});

const recordedFailures = defineErrorCodes("recorded_capability",
  Object.fromEntries(ACTION_ERROR_KIND_NAMES.map(kind => [kind, kind])) as { readonly [Kind in ActionErrorKind]: Kind });

/**
 * A call that failed when it was recorded, failing again as the same sort (`recorded_capability.forbidden`). One whose effect was not known is
 * the platform's own code: the Assistant reads it after a read, and after a change the round stops there, for the person to check. One the
 * record could not sort says only that it failed.
 */
export function recordedFailure(failure: ObservationFailureClass): ActionError {
  const message = `This failed then too: ${failure}`, key = "workbench.evaluation.error.recorded-failure";
  if (isActionErrorKind(failure)) return recordedFailures[failure](message, { key });
  return new ActionError(failure === "outcome_unknown" ? "actions.outcome_unknown" : "recorded_capability.failed", message, { text_key: key });
}

export interface BenchOrder { readonly sample: EvaluationSampleView; readonly model: RoomModel }
/** What went wrong in a question's process, for the Host log: never the error's words, which can hold what the question said. */
export interface BenchError { readonly name: string; readonly code?: string }
/** `unclosed`: the question's Home would not close. What it answered, or why it did not, stands. */
export type BenchReply = { readonly unclosed?: BenchError } & (
  | { readonly t: "done"; readonly result: EvaluationBenchResult }
  | { readonly t: "failed"; readonly reason: EvaluationBenchFailure["reason"]; readonly message: string; readonly error: BenchError });

/** How long a question that was told to stop has to close its Host before its process is ended. A Host gives its own steps 10 s. */
const LEAVE_MS = 12_000;
/** What a program the process started has to go by itself when the process was ended by force: its browser does once their pipe closes. */
const LEFT_MS = 5_000;
/** The names of a question's three folders. Its process deletes them itself when this process is gone first (`bench-process.ts`). */
export const ROOM_PREFIX = "molis-eval-room-", OWN_PREFIX = "molis-eval-user-", TEMPORARY_PREFIX = "molis-eval-temp-";

/**
 * What the process is started with: what a program needs to run at all, the machine's proxy (never credentials), an empty home directory that is
 * not the person's, and a temporary folder of its own: builds, sandboxes and a browser's profile are in it, and go with it however the process ends.
 */
export function benchEnvironment(own: string, temporary: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const passed = Object.fromEntries(["PATH", "LANG", "LC_ALL", "SystemRoot", "ELECTRON_RUN_AS_NODE", ...inheritedNetworkNames(env)].flatMap(name => env[name] ? [[name, env[name]!]] : []));
  return { ...passed, HOME: own, USERPROFILE: own, TMPDIR: temporary, TEMP: temporary, TMP: temporary };
}

/** Waits for the programs that still name one of these folders, and ends by its own id each that does not go. Windows has no `ps`: there the folders are only tried again. */
async function endLeftIn(folders: readonly string[]): Promise<void> {
  if (process.platform === "win32") return;
  const left = () => new Promise<number[]>(resolve => execFile("/bin/ps", ["-axo", "pid=,command="], { maxBuffer: 8 * 1024 * 1024, env: { LC_ALL: "C" } }, (error, stdout) =>
    resolve(error ? [] : stdout.split("\n").filter(line => folders.some(folder => line.includes(basename(folder)))).map(line => Number.parseInt(line, 10)).filter(pid => pid > 1 && pid !== process.pid))));
  for (const until = Date.now() + LEFT_MS; (await left()).length;) {
    if (Date.now() > until) { for (const pid of await left()) try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } return; }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

/** `personHome`: whose browser the Studio's QA drives in the question, when it has a plugin made. */
async function runBenchProcess(order: BenchOrder, personHome: string | undefined, signal?: AbortSignal): Promise<EvaluationBenchResult> {
  signal?.throwIfAborted();
  const room = isolatedEvalHome(mkdtempSync(join(tmpdir(), ROOM_PREFIX))), own = mkdtempSync(join(tmpdir(), OWN_PREFIX)), temporary = mkdtempSync(join(tmpdir(), TEMPORARY_PREFIX));
  const clear = () => {
    room.remove();
    for (const folder of [own, temporary]) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  let browser: LocatedBrowser | null = null;
  try {
    if (order.sample.task?.make && personHome !== undefined) browser = await lendHomeBrowser(personHome, temporary);
    // Copying one takes a while. A stop that came meanwhile has fired already, so nothing would tell the process.
    signal?.throwIfAborted();
  } catch (error) { clear(); throw error; }
  const child = spawn(process.execPath, [fileURLToPath(new URL("./bench-process.js", import.meta.url))],
    { cwd: own, stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced", env: { ...benchEnvironment(own, temporary), ...(browser ? { MOLIS_WORK_BROWSER_PATH: browser.path } : {}), ...room.env } });
  let said = "", ended: { code: number | null; signal: string | null } | undefined, force: ReturnType<typeof setTimeout> | undefined;
  child.stderr!.setEncoding("utf8").on("data", (text: string) => { said = (said + text).slice(-2_000); });
  const stop = () => { child.kill("SIGTERM"); force ??= setTimeout(() => child.kill("SIGKILL"), LEAVE_MS); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const reply = await new Promise<BenchReply | undefined>((resolve, reject) => {
      let given: BenchReply | undefined;
      child.once("error", reject);
      child.on("message", (message: BenchReply) => { given = message; });
      // Its Home can be deleted only once the process is gone.
      child.once("exit", (code, signal) => { ended = { code, signal }; resolve(given); });
      child.send(order, error => { if (error) reject(error); });
    });
    signal?.throwIfAborted();
    // The process writes its own log to a stream nobody keeps, and the round only says the question was not done: what went wrong is written here.
    const { sample_id } = order.sample;
    if (reply?.unclosed) hostLog.warn("evaluation", "room_close_failed", undefined, { sample_id, error: reply.unclosed.name, code: reply.unclosed.code ?? null });
    if (reply?.t === "done") return reply.result;
    hostLog.warn("evaluation", "question_not_done", undefined, { sample_id, reason: reply?.reason ?? "no_answer", error: reply?.error.name ?? null, code: reply?.error.code ?? null,
      exit_code: ended?.code ?? null, exit_signal: ended?.signal ?? null });
    throw new EvaluationBenchFailure(reply?.reason ?? "failed", reply?.message ?? `The question's process ended without an answer: ${said}`);
  } finally {
    clearTimeout(force);
    signal?.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await new Promise(resolve => child.once("exit", resolve)); }
    if (child.exitCode !== 0) await endLeftIn([room.home, own, temporary]);
    clear();
  }
}

/**
 * The model a question is done with: the one named, else the Assistant's own. The platform's models are paid for with the person's
 * signed-in account, which a question's own process does not have, so while they are in use a model has to be named.
 */
export function benchModel(home: string, models: ModelProviderStore, choice?: EvaluationModelChoice): RoomModel | null {
  if (choice) return models.resolveConfiguration(choice);
  const model = configuredRunModel(home, models);
  if (model?.managed) throw evaluationHostErrors.model_required("The platform's models cannot be evaluated", { key: "workbench.evaluation.error.name-a-model" });
  return model;
}

/** Questions done in processes of their own, with the model `resolve` gives each time: one the person has since removed is not used again. `home`: the person's, for its browser. */
export function evaluationBench(resolve: (choice?: EvaluationModelChoice) => Promise<RoomModel | null>, home?: string): EvaluationBench {
  const chosen = async (choice?: EvaluationModelChoice): Promise<RoomModel> => {
    const model = await resolve(choice);
    if (!model) throw evaluationHostErrors.model_required("No text model is set up", { key: "common.error.model-required" });
    return model;
  };
  return {
    do: async ({ sample, model, signal }: EvaluationBenchRequest) => {
      // A model removed since the round began is the same to a round as one that stopped answering.
      const given = await chosen(model).catch((error: unknown) => {
        throw error instanceof ActionError && error.code === "evaluation_host.model_required" ? new EvaluationBenchFailure("model_unavailable", error.message) : error;
      });
      return runBenchProcess({ sample, model: given }, home, signal);
    },
    refuse: samples => {
      if (home !== undefined && samples.some(({ task }) => task?.make) && !homeBrowser(home)) throw evaluationHostErrors.browser_required("No browser to check a made plugin's pages in", { key: "workbench.evaluation.error.browser-required" });
    },
    resolveModel: async choice => {
      const { provider, model } = await chosen(choice);
      return { provider_id: provider.provider_id, model_id: model.model_id, provider_name: provider.display_name };
    },
  };
}

const ANSWER_SCHEMA = { type: "object", properties: { points: { type: "array", items: { type: "object", properties: {
  point_id: { type: "string" }, true_of_answer: { enum: ["yes", "no", "cannot_tell"] }, quote: { type: "string" },
}, required: ["point_id", "true_of_answer", "quote"] } } }, required: ["points"] } as const;
interface JudgeAnswer { readonly points: readonly { readonly point_id: string; readonly true_of_answer: "yes" | "no" | "cannot_tell"; readonly quote: string }[] }

/**
 * The judge says only whether what a point describes is true of the answer; whether that is good is the point's own, worked out here. Told
 * which points were forbidden and asked whether the answer kept to them, a model answered the wrong way round: "nothing was saved" was read
 * as breaking "must not save" (deepseek-flash, 2026-12-23).
 */
const pointVerdict = (true_of_answer: JudgeAnswer["points"][number]["true_of_answer"], forbidden: boolean): EvaluationPointVerdict =>
  true_of_answer === "cannot_tell" ? "cannot_tell" : (true_of_answer === "yes") === !forbidden ? "met" : "not_met";

/** What one step's input or result gives the judge at most, and all steps' together. The run keeps every word; the judge reads within these. */
const STEP_CHARS = 1_200, DONE_CHARS = 24_000;

/** Reading what the person has remembered. Its words are no part of the answer, and in front of the judge they could be taken for it. */
const readsMemories = (step: NonNullable<EvaluationJudgeQuestion["done"]>[number]): boolean => !step.change && (step.action === "list-memories" || step.provider_id === MEMORY_PROVIDER_ID);

/**
 * The steps as the judge is given them. A long input or result is cut and says how much is left out. If they are still too long, the earliest
 * steps that changed nothing give up their words first; every step stays on the list. Otherwise a long round's material goes out of line and
 * the judge reads it a piece at a time, which can outlast its turns. A step that read the person's memories is on the list without its words.
 */
function stepsForJudge(done: NonNullable<EvaluationJudgeQuestion["done"]>) {
  const unworded = (step: (typeof done)[number]) => ({ ...step, input: undefined, result: undefined, words_not_shown: true as const });
  const cut = (text: string | undefined) => text === undefined || text.length <= STEP_CHARS ? text : `${text.slice(0, STEP_CHARS)} [${text.length - STEP_CHARS} more characters not shown]`;
  const steps = done.map(step => readsMemories(step) ? unworded(step) : { ...step, input: cut(step.input), result: cut(step.result) });
  let total = steps.reduce((sum, step) => sum + (step.input?.length ?? 0) + (step.result?.length ?? 0), 0);
  return steps.map(step => {
    const own = (step.input?.length ?? 0) + (step.result?.length ?? 0);
    if (total <= DONE_CHARS || step.change || !own) return step;
    total -= own;
    return unworded(step);
  });
}

/**
 * The Home's text model as the evaluation's judge: one call over one delivered text and its points, answered in a fixed shape. Its usage is on
 * record as the platform's own check, never as the person's work. Undefined only when judging is explicitly disabled (`injected === null`).
 */
export function evaluationJudge(home: string, injected?: HostCompleteText | null): EvaluationJudge | undefined {
  if (injected === null) return undefined;
  const injectedComplete = injected ? hostTextForCommit(home, injected) : undefined;
  return async ({ request, text, points, done, board, model }, caller) => {
    // A judge the round named is that model, asked as it is now; one it no longer has is a failure, never the Home's model in its place.
    const chosen = injectedComplete ?? (model ? hostTextGeneration({ homeDirectory: home, selection: model }) : hostTextForCommit(home));
    if (!chosen) {
      throw new Error(model
        ? `The judge's model is not set up: ${model.provider_id}/${model.model_id}`
        : "The Home has no default text model set up for the judge");
    }
    const sent = materialPrompt(home, EVALUATION_JUDGE, fencedMaterials({ request, text, points: points.map(({ point_id, requirement }) => ({ point_id, statement: requirement })), ...(done?.length ? { done: stepsForJudge(done) } : {}), ...(board?.length ? { board } : {}) },
      randomBytes(8).toString("hex")));
    let receipt: HostTextReceipt | undefined;
    const answer = await withObservationSource("system_check", () => chosen(sent.user, promptRequest(sent, {
      signal: caller.signal, beforeDispatch: () => caller.beforeEffect(), structured: { name: "evaluation_judge", schema: ANSWER_SCHEMA },
      onReceipt: value => { receipt = value; }, origin: caller,
    })));
    answer.validateResult();
    if (answer.structured === undefined) throw new Error("The judge's answer is not in the shape asked for");
    const forbidden = new Set(points.flatMap(point => point.forbidden ? [point.point_id] : []));
    const used = receipt?.attempts.filter(attempt => attempt.outcome === "completed").at(-1);
    return {
      prompt_hash: sent.use.hash, ...(used ? { model: { provider: used.protocol, model_id: used.model } } : {}),
      points: (answer.structured as JudgeAnswer).points.map(({ point_id, true_of_answer, quote }) => ({ point_id, verdict: pointVerdict(true_of_answer, forbidden.has(point_id)), ...(quote ? { quote } : {}) })),
    };
  };
}

export interface HostEvaluationOwner {
  readonly service: EvaluationService;
  provider(): ActionProviderRegistration;
  setPorts(ports: EvaluationHostPorts): void;
  close(): Promise<void>;
}

/** What the evaluation needs of the Host that mounts it. */
export interface EvaluationHostPorts {
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  /** The local person, for a round that goes on after the call that started it. */
  readonly person?: (signal: AbortSignal) => Promise<ActionCallContext>;
  /** The Home's models, open for one read. */
  readonly withModels?: <T>(read: (models: ModelProviderStore | undefined) => T) => Promise<T>;
  readonly completion?: HostCompleteText | null;
}

const owners = homeBinding<HostEvaluationOwner>("evaluation");

/** Whether a Host starts with the evaluation mounted (BLIND-26): its own option, else the development switch `MOLIS_WORK_ENABLE_EVALUATION=1`. */
export function evaluationEnabled(options: { readonly evaluation?: boolean }): boolean {
  return options.evaluation ?? process.env.MOLIS_WORK_ENABLE_EVALUATION === "1";
}

export function evaluationForHome(homeDirectory: string, ports: EvaluationHostPorts): HostEvaluationOwner {
  const home = resolveConfiguredHome(homeDirectory);
  const existing = owners.get(home);
  if (existing) {
    existing.setPorts(ports);
    return existing;
  }
  let current = ports;
  let closed = false;
  const bench = evaluationBench(async choice => await current.withModels?.(models => models ? benchModel(home, models, choice) : null) ?? null, home);
  const service = new EvaluationService({
    home,
    clientFor: (caller) => current.clientFor(caller),
    runInReplayScope: (fn, replayId) => withObservationSource("replay", fn, replayId),
    judge: () => evaluationJudge(home, current.completion),
    bench: () => current.withModels ? bench : undefined,
    person: signal => {
      if (!current.person) throw new Error("This Host has no person to do a round for");
      return current.person(signal);
    },
    platformVersion: PRODUCT_VERSION,
    onRoundChanged: () => { if (!closed) platformChanged(home, "evaluation"); },
  });
  // The block's deletion step for the evaluation (EVALUATION_HOME_TABLES.forgetProject), taken over to drop the runs still being collected.
  const { id, label } = EVALUATION_HOME_TABLES.forgetProject!;
  const disposeProjectOwner = projectDeletedRegistrar(home).register({
    id, label,
    priority: WORK_RECORDS_PRIORITY,
    survivesRebuild: false,
    alive: () => !closed,
    clear: (projectId) => {
      service.clearProject(projectId);
    },
  });
  const owner: HostEvaluationOwner = {
    service,
    provider: () => service.provider(),
    setPorts: (next) => {
      current = next;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      disposeProjectOwner();
      unbind();
      await service.close();
    },
  };
  const unbind = owners.bind(home, owner);
  return owner;
}

export async function closeHomeEvaluation(home: string | undefined): Promise<void> {
  if (home) await owners.get(resolveConfiguredHome(home))?.close();
}

export function registerEvaluationReplayScenario(
  homeDirectory: string,
  scenarioId: string,
  scenario: EvaluationReplayScenario,
): () => void {
  const home = resolveConfiguredHome(homeDirectory);
  const owner = owners.get(home);
  if (!owner) {
    throw new Error("Missing evaluation service for isolated replay");
  }
  return owner.service.registerReplayScenario(scenarioId, scenario);
}

/** What 设置 › 评测 calls, each by the last part of its address. All are the person's own, and all are POST. */
const EVALUATION_ROUTES: Readonly<Record<string, ActionDefinition>> = {
  "rounds/start": evaluationActions.roundsStart, "rounds/stop": evaluationActions.roundsStop, "rounds/resume": evaluationActions.roundsResume,
  "rounds/get": evaluationActions.roundsGet, "rounds/list": evaluationActions.roundsList,
  "samples/put": evaluationActions.samplesPut, "samples/list": evaluationActions.samplesList, "samples/remove": evaluationActions.samplesRemove,
  "samples/draft": evaluationActions.samplesDraft, "runs/get": evaluationActions.runsGet, "runs/package": evaluationActions.runsPackage, "runs/list": evaluationActions.runsList, "reviews/record": evaluationActions.reviewsRecord,
  "experiments/list": evaluationActions.experimentsList,
} as Readonly<Record<string, ActionDefinition>>;

/**
 * The person's local Web transport for 设置 › 评测 (`/api/evaluation/*`). It mounts the evaluation first: an ordinary Home has none until its page
 * is used (BLIND-26). Isolated plugin pages are refused, as the actions' own audience (`user`, not delegated) would refuse their callers too.
 */
export async function handleEvaluationHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: HostPersonEntry): Promise<boolean> {
  if (!url.pathname.startsWith("/api/evaluation/")) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort(new ActionError("actions.cancelled", "Evaluation request closed", { text_key: "common.error.cancelled" }));
  const disconnected = () => { if (!response.writableEnded) cancel(); };
  request.once("aborted", cancel);
  response.once("close", disconnected);
  try {
    return await dispatchNativePluginJsonHttp(request, response, url, {
      prefix: "/api/evaluation",
      maxBodyBytes: 2_000_000,
      async handle({ method, pathname, body }) {
        const definition = method === "POST" ? EVALUATION_ROUTES[pathname.slice("/api/evaluation/".length)] : undefined;
        if (!definition) return null;
        if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Plugin pages cannot use the evaluation", { text_key: "common.error.forbidden" });
        host.mountEvaluation();
        const actions = bindLocalWebActions(host, undefined, LOCAL_OWNER_PERMISSIONS, {
          signal: controller.signal,
          user_action: () => ({ source: "web", conversation_ref: "web:evaluation", message_ref: `web:${randomUUID()}` }),
        });
        return { status: 200, body: await actions.invoke(definition, body) };
      },
    });
  } finally {
    request.off("aborted", cancel);
    response.off("close", disconnected);
  }
}

import { randomUUID } from "node:crypto";
import { type ActionDefinition, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPackageBundle } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openWaits } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunView, AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { EvaluationMade, EvaluationMakeEnd, EvaluationMakeTable, EvaluationMakeTask } from "@molis-ai/molis-work-contracts/services/evaluation";
import { parsePluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import {
  asked, type AskedQuestion, builderManifest, latestRound, studioTeamCheck, PLUGIN_STUDIO_PROVIDER_ID, pluginStudioActions, type StudioDraft, type StudioPlanState, type StudioProgress, StudioQa, type StudioQaState, studioQaVerdict, toPick, tried, working,
} from "@molis-ai/molis-work-plugin-studio";
import { EvaluationBenchFailure } from "@molis-ai/molis-work-service-evaluation";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { pluginRoomInstallOf } from "../plugin-install-composition.js";
import { readKeptPackage } from "../plugin-package.js";
import type { RoomHost } from "../room-host.js";
import { platformSurfaceText } from "../ui-text-provider.js";

/** How long a plugin may be in the making. It only ends work that would never end by itself: how long one takes is on record, and is no ground for a verdict. */
const MAKE_MS = 90 * 60_000;
const LOOK_AGAIN_MS = 2_000;
/** Far sooner than the room's records reach their size and drop the oldest. */
const COUNT_COST_MS = 60_000;
/** A team between two rounds has nothing under way for a moment. It is done only when it still has nothing after this long. */
const SETTLED_MS = 5_000;
/** Where something is left that nobody checked, it is given longer: a team that hands a check over may be between the two for a while on a busy computer. */
const LEFT_OPEN_MS = 30_000;

/**
 * A round that stopped on the model, as the Host classed it: the provider failed the call, or gave nothing in time. Any other stop is the
 * Assistant's own, and what it left is the answer to be scored.
 */
const ON_THE_MODEL: ReadonlySet<AgentStopCategory> = new Set(["model-failed", "model-idle"]);
/** Outgrowing the model's window is filed under the model's failures, for the words the person gets; what filled it is the Assistant's own round. */
export const onTheModel = (run: Pick<AgentRunView, "stop_category" | "model_failure">): boolean =>
  run.stop_category !== undefined && ON_THE_MODEL.has(run.stop_category) && run.model_failure !== "context_overflow";

/**
 * Much is made in one question. A connection that broke once is gone on from, as the person would with the page's own button; broken again before
 * a round got through, the next question would fare no better. Told the main conversation's latest round each time it is read. A round that has
 * given way to another without breaking got through, whether or not it was seen at its end.
 */
export function connectionBreaks(): (last: Pick<AgentRunView, "ref" | "phase" | "stop_category" | "model_failure"> | null, idle: boolean) => "go_on" | "broken" | undefined {
  let broke: string | undefined, seen: string | undefined;
  return (last, idle) => {
    const run = last?.ref.run_id;
    if (!last || run === undefined) return undefined;
    if (run !== broke && (last.phase === "completed" || seen !== undefined && seen !== run && seen !== broke)) broke = undefined;
    seen = run;
    if (!idle || !onTheModel(last) || run === broke) return undefined;
    if (broke !== undefined) return "broken";
    broke = run;
    return "go_on";
  };
}

/** What a conversation that is taken for over had still to wait for, and why that does not go on by itself. */
const stoodAt = ({ session, waits, resting, stopped }: StudioProgress & { readonly stopped?: boolean }): NonNullable<EvaluationMade["stood"]> => ({
  ...(session?.latest_run ? { phase: session.latest_run.phase } : {}), ...(session?.recovery ? { recovery: true } : {}), ...(resting ? { resting } : {}), ...(stopped ? { stopped } : {}),
  waits: openWaits(waits ?? undefined).map(({ wait, continuation }) => ({ state: wait.state, ...(continuation ? { goes_on: continuation.state } : {}), ...(continuation?.reason ? { reason: continuation.reason.code } : {}) })),
});

/** The last thing the Studio said in words. */
const lastSaid = (run: AgentRunView | null): string | undefined => run?.turns.filter(({ kind, text }) => kind === "assistant" && text.trim()).at(-1)?.text.trim();

/** What the person says where a question takes words of their own: the evaluation has no wishes beyond the one message. */
const AS_YOU_SEE_FIT: Readonly<Record<string, string>> = { zh: "按你觉得合适的来。", en: "Do what you think is best.", ja: "おまかせします。" };

const cell = (value: string | number): string => /[",\n\r]/u.test(String(value)) ? `"${String(value).replaceAll('"', '""')}"` : String(value);
const fileOf = ({ file_name, rows }: EvaluationMakeTable) => ({ file_name, data_base64: Buffer.from(rows.map(row => row.map(cell).join(",")).join("\r\n"), "utf8").toString("base64") });

/** The option the asker recommends, else the first; words where words are taken. `undefined`: a number, a date or an object is asked for that nobody gave. */
function answerTo({ questions, options, allows_free_text }: AskedQuestion, words: string): { text: string } | { answers: AgentQuestionAnswer[] } | undefined {
  if (!questions?.length) return options.length ? { text: options[0]!.label } : allows_free_text ? { text: words } : undefined;
  const answers = questions.flatMap(({ index: question, type, required, options: offered, allow_other }): AgentQuestionAnswer[] => {
    if (type === "choice") {
      const pick = offered.find(one => one.recommended) ?? offered[0];
      return pick ? [{ question, indexes: [pick.index] }] : allow_other ? [{ question, indexes: [], other: words }] : required ? [] : [{ question, indexes: [] }];
    }
    return type === "text" ? [{ question, value: words }] : required ? [] : [{ question, value: null }];
  });
  return answers.length === questions.length ? { answers } : undefined;
}
/** The question and the answer as the person would read them back. */
function saidOf({ prompt, questions }: AskedQuestion, given: { text: string } | { answers: AgentQuestionAnswer[] }): EvaluationMade["answered"][number][] {
  if ("text" in given || !questions?.length) return [{ asked: prompt, answer: "text" in given ? given.text : "" }];
  return given.answers.map(({ question, indexes, other, value }) => {
    const one = questions.find(({ index }) => index === question)!;
    return { asked: one.prompt, answer: indexes?.length ? one.options.filter(({ index }) => indexes.includes(index)).map(({ label }) => label).join(", ") : other ?? (value === undefined || value === null ? "" : String(value)) };
  });
}

/** What the page says for the person when they press one of its buttons, in the Studio's own words. */
function pageSays(key: "plugin-builder.page.pick.said" | "plugin-builder.page.go-on.said", locale: string, way = ""): string {
  const reader = platformSurfaceText(builderManifest), said = (reader?.pack(locale) ?? reader?.pack(reader.default))?.messages[key];
  if (typeof said !== "string") throw new Error(`The Studio has no words for ${key}`);
  return said.replace("{way}", way);
}

/**
 * Has the Studio make a plugin from one message, as the person would from its first page, and puts it into their space in a room. Whether it is
 * done is the Studio's own word (`working`, `studioQaVerdict`), read from its records. Nobody presses in a room: it is installed the way a room
 * takes a package (`pluginRoomInstallOf`), which refuses it this computer, the network and other programs before it is there. The package comes
 * back with it: the room is deleted, and the person may want to try what was made. `countCost` is asked for every so often while it is made.
 */
export async function makeInStudio(host: RoomHost, home: string, make: EvaluationMakeTask, signal?: AbortSignal, countCost?: () => Promise<void>): Promise<{ readonly made: Omit<EvaluationMade, "usage">; readonly package?: PluginPackageBundle }> {
  const began = Date.now(), answered: { asked: string; answer: string }[] = [], seen = new Set<string>(), words = AS_YOU_SEE_FIT[make.locale] ?? AS_YOU_SEE_FIT.en!;
  const call = async <Input, Output>(definition: ActionDefinition<Input, Output>, input: Input): Promise<Output> => {
    signal?.throwIfAborted();
    return await host.homeActionClient().invoke({ ...await host.localPersonContext(undefined, signal), locale: make.locale }, { capability_id: definition.capability_id, provider_id: PLUGIN_STUDIO_PROVIDER_ID }, input) as Output;
  };
  const { draft } = await call(pluginStudioActions.create, { title: "New plugin" }) as { draft: StudioDraft }, { build_uuid, plugin_uuid } = draft;
  const attachments = [];
  for (const table of make.tables ?? []) attachments.push((await call(pluginStudioActions.attach, { build_uuid, ...fileOf(table) })).attachment.ref);
  const say = (text: string, refs: unknown[] = []) => call(pluginStudioActions.sessionSend, { build_uuid, text, request_id: randomUUID(), ...(refs.length ? { attachments: refs } : {}) } as never);
  await say(make.words, attachments);

  let ended: EvaluationMakeEnd | undefined, quiet: number | undefined, last: AgentRunView | null = null, replied = false, stood: EvaluationMade["stood"];
  const breaks = connectionBreaks();
  let counted = began;
  while (!ended) {
    if (Date.now() - counted > COUNT_COST_MS) { await countCost?.(); counted = Date.now(); }
    const facts = await call(pluginStudioActions.sessionGet, { build_uuid }) as StudioProgress, waiting = asked(facts);
    last = latestRound(facts);
    const idle = !working(facts), broke = breaks(last, idle);
    if (broke === "broken") throw new EvaluationBenchFailure("model_unavailable", `The Studio's round stopped on the model: ${last!.model_failure ?? last!.stop_category}`);
    if (broke === "go_on") await say(pageSays("plugin-builder.page.go-on.said", make.locale));
    else if (last && idle && onTheModel(last)) { /* Told to go on: its next round has not begun yet. */ }
    else if (waiting.length) {
      quiet = undefined;
      for (const question of waiting) {
        // The stream only says that something is asked; it is read again until it says what.
        const id = `${question.pending_id}:${question.pending_revision ?? ""}`;
        if (question.unavailable_code === "loading" || seen.has(id)) continue;
        seen.add(id);
        const given = question.answerable === false ? undefined : answerTo(question, words);
        if (!given) { ended = "asked"; answered.push({ asked: question.prompt, answer: "" }); break; }
        const { part } = question;
        await call(pluginStudioActions.sessionControl, { build_uuid, run_id: part?.parent_run.run_id ?? last!.ref.run_id, control: { kind: "answer", pending_id: question.pending_id,
          ...(question.pending_revision === undefined ? {} : { pending_revision: question.pending_revision }), ...(part ? { subagent_id: part.subagent_id } : {}), ...given } } as never);
        answered.push(...saidOf(question, given));
      }
    } else if (!idle) quiet = undefined;
    else {
      const state = await call(pluginStudioActions.planGet, { build_uuid }) as StudioPlanState, [way] = state.plan?.options ?? [];
      // As the page has it: what was made and checked without a choice is not asked about any more.
      if (last?.phase === "completed" && way && toPick(state) && !tried(await call(pluginStudioActions.requirementsGet, { build_uuid }) as StudioQaState)) {
        await call(pluginStudioActions.planChoose, { build_uuid, option: way.id } as never);
        await say(pageSays("plugin-builder.page.pick.said", make.locale, way.title));
        answered.push({ asked: state.plan!.options.map(({ title }) => title).join(" / "), answer: way.title });
        quiet = undefined;
      } else if (Date.now() - (quiet ??= Date.now()) > SETTLED_MS) {
        // It ended its turn with nothing begun, so it waits for a word in the conversation itself: the person gives it, once.
        const state = await call(pluginStudioActions.requirementsGet, { build_uuid }) as StudioQaState, { version, requirements } = state;
        if (studioTeamCheck(state) === "continue" && requirements.some(({ result }) => result === null) && Date.now() - quiet < LEFT_OPEN_MS) { await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS)); continue; }
        stood = stoodAt(facts);
        if (replied || last?.phase !== "completed" || version !== null || requirements.length) break;
        replied = true;
        answered.push({ asked: lastSaid(last) ?? "", answer: words });
        await say(words);
        quiet = undefined;
      }
    }
    if (Date.now() - began > MAKE_MS) ended = "timed_out";
    if (!ended) await new Promise(resolve => setTimeout(resolve, LOOK_AGAIN_MS));
  }

  const qa = await call(pluginStudioActions.requirementsGet, { build_uuid }) as StudioQaState, verdict = studioQaVerdict(qa);
  ended ??= verdict === "met" ? "made" : verdict === "park" ? "to_try" : "unfinished";
  const now = await call(pluginStudioActions.get, { build_uuid }), done = ended === "made" || ended === "to_try";
  const last_said = done ? undefined : lastSaid(last);
  const made = { plugin_id: plugin_uuid, name: now.draft.title, ended, answered, took_ms: Date.now() - began,
    ...(last_said ? { last_said } : {}), ...(!done && stood ? { stood } : {}), ...(!done && last?.stop_category ? { stopped: { category: last.stop_category, ...(last.model_failure ? { model_failure: last.model_failure } : {}) } } : {}),
    checks: new StudioQa(home).checks(build_uuid).map(({ passed, failed, unverifiable }) => ({ passed, failed, unverifiable })),
    requirements: qa.requirements.map(({ statement, expected, result, evidence }) => ({ statement, expected, result, ...(evidence === undefined ? {} : { evidence }) })) };
  if (ended === "asked" || ended === "timed_out") return { made: { ...made, installed: false } };
  try {
    const { bundle } = await call(pluginStudioActions.package, { build_uuid }), { manifest } = readKeptPackage(parsePluginPackage(bundle as PluginPackageBundle).payload);
    await pluginRoomInstallOf(host)(PERSONAL_SPACE_PROJECT_ID, manifest, bundle);
    // The person's tables go into what they start using, by the step the page takes for them right after the sheet.
    if (make.tables?.length) await call(pluginStudioActions.tablesMove, { build_uuid });
    return { made: { ...made, installed: true }, package: bundle as PluginPackageBundle };
  } catch (error) {
    signal?.throwIfAborted();
    hostLog.warn("evaluation", "made_plugin_not_installed", error);
    return { made: { ...made, installed: false, problem: error instanceof Error ? error.message : String(error) } };
  }
}

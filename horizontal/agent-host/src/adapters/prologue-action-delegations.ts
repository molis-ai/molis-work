import { createPrologueError, type ToolRunner } from "@prologue/sdk";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { AgentActionClient, AgentDelegatedWork, AgentMemoryListing } from "@molis-ai/molis-work-contracts/services/agent-host";
import { pageByKey, pageInOrder } from "@molis-ai/molis-work-plugin-sdk";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, GATEWAY_GUIDES, isDelegationRefusal, MEMORY_TOOLS, type GatewayFeedback } from "../gateway-prompts.js";
import { guardGatewayTool, lookupPage, requireText, type Gateway, type GatewayRefusalRecorder, type GatewayToolRun } from "./prologue-action-directory.js";
import { toolFeedback, type ActionToolExecution } from "./prologue-action-invocation.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { RoundTool } from "./prologue-action-tools.js";
import { repeatableRead } from "./prologue-common.js";
import { assertMemoryLookupCurrent, assertRoundMemories, runMemoryHandOver } from "../rounds/going-on.js";

const MAX_DELEGATE_WAIT_SECONDS = 50;

/** The cards one answer names; how many there are in all is said with it, and the rest follow by its cursor. */
const DIRECTORY_CARDS = 60;

/** What a sub-task's result must satisfy, item by item (specs/proactive-assistant §7.3.1): hung on the sub-task's own object where the work has a project. */
const DELEGATE_REQUIREMENTS = {
  requirements: { type: "array", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].requirements.body,
    items: { type: "object", required: ["statement"], properties: { statement: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].statement.body }, expected: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].expected.body }, requires_person: { type: "boolean" } } } },
} as const;

/** The delivery report's declaration: no field names the object, the version or the round (S-assistant-delivery-own-object). */
const DELIVERY_REPORT = { type: "object", required: ["summary", "checks"], properties: {
  summary: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].summary.body },
  touched: { type: "array", items: { type: "string" }, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].touched.body },
  checks: { type: "array", minItems: 1, items: { type: "object", required: ["requirement_id", "verdict", "method", "observed"], properties: {
    requirement_id: { type: "string" }, verdict: { enum: ["supports", "contradicts"] }, method: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].method.body }, observed: { type: "string", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].observed.body },
    hands_on: { type: "boolean", description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].hands.body },
    artifacts: { type: "array", items: ARTIFACT_REFERENCE_SCHEMA, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].artifacts.body },
    command_call_ids: { type: "array", items: { type: "string" }, description: GATEWAY_GUIDES[DELIVERY_TOOLS.report].commands.body } } } },
} };

/** Where a sub-task belongs on the work line (specs/work-line §5): an event there, an event of its own, or neither. */
const DELEGATE_PLACEMENT = {
  for_event: { type: "object", required: ["kind", "id"], properties: { kind: { type: "string" }, id: { type: "string" } }, description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].event.body },
  track: { type: "boolean", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].track.body },
} as const;

/** What a look-up of memories is asked with, whichever round it is given to. */
const MEMORY_LOOKUP = { type: "object", properties: { card_id: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.list].card.body },
  query: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.list].query.body }, asked_for: { type: "boolean", description: GATEWAY_GUIDES[MEMORY_TOOLS.list].asked.body }, ...PAGE_REQUEST_PROPERTIES } };

const FACT_FIELDS = { work_id: { type: "string" }, pending_id: { type: "string" }, facts: { type: "array", items: { type: "string" } } };

/** Tool registrations for the Host-governed companion tools (delegation, delivery report, and personal memory). */
export function companionToolDefinitions(
  timeoutMs: number,
  { itemized, permit: elsewhere, looks, chose, pass_on, decides, members }: Pick<NonNullable<AgentActionClient["delegate"]>, "itemized" | "permit" | "looks" | "chose" | "pass_on" | "decides" | "members"> = {},
  helpers = false,
): RoundTool[] {
  const tool = (name: keyof typeof GATEWAY_GUIDES, parameters: Record<string, unknown>, effectKind: "read" | "external_send"): RoundTool => ({
    executor: name,
    registration: { name, description: (name === DELEGATION_TOOLS.start && (helpers || members) ? GATEWAY_GUIDES[name][members ? helpers ? "membersWithHelper" : "toMembers" : "withHelper"] : name === DELEGATION_TOOLS.follow && (pass_on || decides) ? GATEWAY_GUIDES[name][pass_on ? "passesOn" : "decides"] : GATEWAY_GUIDES[name].description).body, parameters, timeoutMs,
      ...(effectKind === "read" ? repeatableRead(false) : { effectKind }) },
  });
  return [
    tool(DELEGATION_TOOLS.start,
      { type: "object", required: ["title", "brief", "acceptance", ...(looks || chose || members ? ["role"] : [])], properties: {
        title: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].title.body },
        brief: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].brief.body },
        acceptance: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].acceptance.body },
        materials: { type: "array", items: { type: "object", properties: { title: { type: "string" }, text: { type: "string" } }, required: ["title", "text"] }, description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].materials.body },
        role: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start][looks ? "looks" : chose ? "chosen" : members ? "member" : "role"].body }, ...(elsewhere && !chose ? { folder: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.start].folder.body } } : {}), ...(itemized ? { ...DELEGATE_REQUIREMENTS, ...DELEGATE_PLACEMENT } : {}),
      } }, "external_send"),
    tool(DELEGATION_TOOLS.check,
      { type: "object", properties: { report: { type: "object", description: GATEWAY_GUIDES[DELEGATION_TOOLS.check].report.body,
        required: ["work_id", "request_id", "run_id", "offset"], properties: { work_id: { type: "string" }, request_id: { type: "string" }, run_id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1 } } }, work_ids: { type: "array", items: { type: "string" } }, wait_seconds: { type: "integer", minimum: 0, maximum: MAX_DELEGATE_WAIT_SECONDS } } }, "read"),
    tool(DELEGATION_TOOLS.follow,
      { type: "object", required: ["work_id"], properties: { ...FACT_FIELDS, text: { type: "string", description: GATEWAY_GUIDES[DELEGATION_TOOLS.follow].text.body } } }, "external_send"),
    tool(DELEGATION_TOOLS.stop,
      { type: "object", required: ["work_id"], properties: { work_id: { type: "string" } } }, "external_send"),
    tool(DELIVERY_TOOLS.report, DELIVERY_REPORT, "external_send"),
    tool(MEMORY_TOOLS.remember,
      { type: "object", required: ["text", "said"], properties: {
        text: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].text.body },
        for_character: { type: "boolean", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].character.body },
        said: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].said.body },
        kind: { type: "string", enum: ["preference", "convention", "fact", "experience"], description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].kind.body },
        replaces: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].replaces.body },
        expires_at: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].expires.body },
        card_id: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.remember].card.body },
      } }, "external_send"),
    tool(MEMORY_TOOLS.list, MEMORY_LOOKUP, "read"),
    tool(MEMORY_TOOLS.forget,
      { type: "object", required: ["memory_id"], properties: { memory_id: { type: "string" } } }, "external_send"),
    tool(MEMORY_TOOLS.erase,
      { type: "object", required: ["memory_id", "passage"], properties: { memory_id: { type: "string" },
        passage: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.erase].passage.body } } }, "external_send"),
    tool(MEMORY_TOOLS.propose,
      { type: "object", required: ["text", "why", "applies"], properties: {
        text: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].text.body },
        why: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].why.body },
        applies: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].applies.body },
        card_id: { type: "string", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].card.body },
        new_card: { type: "object", description: GATEWAY_GUIDES[MEMORY_TOOLS.propose].newCard.body, required: ["beside", "name", "keeps", "open_when"], additionalProperties: false,
          properties: { beside: { type: "string" }, name: { type: "string" }, keeps: { type: "string" }, open_when: { type: "string" } } },
      } }, "external_send"),
  ];
}

function memoryRefusal(error: ActionError, feedback: GatewayFeedback) {
  switch (error.details?.reason) {
    case "no-character": return feedback("memoryNoCharacter");
    case "already-suggested": return feedback("memoryAlreadySuggested");
    case "already-kept": return feedback("memoryAlreadyKept");
    case "pending-full": return feedback("memoryPendingFull");
    case "formation-off": return feedback("memoryOff");
    case "suggestion-off": return feedback("memorySuggestionsOff");
    case "incognito": return feedback("memoryIncognito");
    case "cleared": return feedback("memoryCleared");
    default: return feedback(error.code === "memory.off" ? "memoryOff" : "memoryDenied");
  }
}

export function memoryExecutors(reader: string, given: AgentActionClient["memory"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback, answered?: Gateway["answered"]): Record<string, ToolRunner> {
  const available = () => { if (!given) throw toolFeedback(new ActionError("actions.forbidden", feedback("memoryOff"), { text_key: "common.error.forbidden" })); return given; };
  const without = (tool: string): never => { throw toolFeedback(new ActionError("actions.forbidden", feedback("memoryUnavailable", { tool }), { text_key: "common.error.forbidden" })); };
  const text = (value: unknown, field: string) => requireText(feedback, value, field);
  const receipt = <T extends { note?: Parameters<GatewayFeedback>[0] }>(result: T) =>
    result.note ? { ...result, note: feedback(result.note) } : result;
  // Only the authority's structured refusal reaches the next send. Keep the original code and cancellation semantics.
  const memoryTool = (run: GatewayToolRun) => guarded(async (...args) => {
    try { return await run(...args); }
    catch (error) {
      if (!(error instanceof ActionError) || !(error.code.startsWith("memory.") || error.code.startsWith("assistant."))) throw error;
      throw toolFeedback(new ActionError(error.code, memoryRefusal(error, feedback), {
        kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? "invalid"], text_args: error.text_args,
      }));
    }
  });
  return {
    [MEMORY_TOOLS.remember]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const forCharacter = args.for_character === true;
      const kind = args.kind === undefined ? undefined : typeof args.kind === "string" && ["preference", "convention", "fact", "experience"].includes(args.kind) ? args.kind as "preference" | "convention" | "fact" | "experience" : null;
      if (kind === null) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("memoryKind"), { text_key: "common.error.invalid" }));
      const expires = args.expires_at === undefined ? undefined : typeof args.expires_at === "string" ? Date.parse(args.expires_at) : Number.NaN;
      if (expires !== undefined && (!Number.isFinite(expires) || expires <= Date.now()))
        throw toolFeedback(new ActionError("actions.reference_invalid", feedback("memoryExpires"), { text_key: "common.error.invalid" }));
      const remember = available().remember ?? without(MEMORY_TOOLS.remember);
      const result = await dispatchWrite(MEMORY_TOOLS.remember, () => remember({ text: text(args.text, "text"), ...(forCharacter ? { for_character: true } : {}), said: text(args.said, "said"),
        ...(kind ? { kind } : {}), ...(args.card_id !== undefined ? { card_id: text(args.card_id, "card_id") } : {}), ...(args.replaces !== undefined ? { replaces: text(args.replaces, "replaces") } : {}),
        ...(expires === undefined ? {} : { expires_at: new Date(expires).toISOString() }) }, { signal, operation_id }));
      const applies = feedback(forCharacter ? "memoryCharacter" : result.used_in === "everywhere" ? "memoryEverywhere" : "memoryHere");
      return JSON.stringify({ ...receipt(result), applies });
    }),
    // The directory is this tool's output. The words of what a card holds are the runtime's to bring, and to leave out again (`hand_over`).
    [MEMORY_TOOLS.list]: memoryTool(async (args, { signal, callId }, operation_id) => {
      const request = lookupPage(args);
      const card_id = args.card_id === undefined ? undefined : text(args.card_id, "card_id"), query = args.query === undefined ? undefined : text(args.query, "query");
      const listArgs = { ...(card_id ? { card_id } : {}), ...(query ? { query } : {}), ...(args.asked_for === true ? { asked_for: true } : {}) };
      const { directory, items } = await available().list({ signal, operation_id }, listArgs);
      // The directory first; a card, or words to look for, brings the memories.
      if (!card_id && !query) {
        const { cards = [], unfiled = 0, places = [] } = directory ?? {}, page = pageInOrder(cards, request, DIRECTORY_CARDS, reader, ["memory-cards"]);
        return JSON.stringify({ cards: page.items, ...(page.next_cursor ? { cards_in_all: cards.length } : {}), ...(request.cursor ? {} : { unfiled, places: places.slice(0, DIRECTORY_CARDS),
          ...(places.length > DIRECTORY_CARDS ? { places_in_all: places.length } : {}) }), next_cursor: page.next_cursor });
      }
      const page = pageByKey(items, request, 40, inOrder, reader, ["memories", card_id ?? "", query ?? "", args.asked_for === true]);
      const tools = available(), { hand_over, shown } = tools;
      const expandIds = page.items.filter(memory => !memory.other_work).map(memory => memory.memory_id);
      const outsideIds = page.items.filter(memory => memory.other_work).map(memory => memory.memory_id);
      const expected = new Map(page.items.map(memory => [memory.memory_id, memory]));
      const verifyLive = async (checkIds: readonly string[]): Promise<boolean> => {
        const live = await available().list({ signal, operation_id: `${operation_id}:recheck` }, listArgs);
        signal.throwIfAborted();
        const byId = new Map(live.items.map(item => [item.memory_id, item]));
        return checkIds.every(id => {
          const want = expected.get(id), now = byId.get(id);
          return Boolean(want && now && now.version === want.version && now.text === want.text);
        });
      };
      const { given, above } = hand_over && expandIds.length ? await runMemoryHandOver(tools, expandIds, signal, verifyLive) : { given: [], above: [] };
      if (hand_over && outsideIds.length) {
        signal.throwIfAborted();
        assertRoundMemories(tools, outsideIds);
        assertMemoryLookupCurrent(await verifyLive(outsideIds));
        signal.throwIfAborted();
        assertRoundMemories(tools, outsideIds);
        tools.opened?.(outsideIds);
      }
      const rest = page.items.filter(({ memory_id }) => !given.includes(memory_id) && !above.includes(memory_id));
      const restIds = rest.map(one => one.memory_id);
      if (restIds.length) {
        signal.throwIfAborted();
        assertRoundMemories(tools, restIds);
      }
      shown?.(restIds);
      if (hand_over && rest.length) {
        await answered?.(rest.flatMap(({ memory_id, version }) => version === undefined ? [] : [{ memory_id, version }]), callId);
        signal.throwIfAborted();
        assertRoundMemories(tools, restIds);
      }
      return JSON.stringify({ ...page, ...(page.next_cursor ? { items_in_all: items.length } : {}), items: page.items.map(({ version: _version, other_work, text, ...line }) =>
        ({ ...line, ...(other_work ? { limited_to: "other work than this" } : {}), ...(given.includes(line.memory_id) ? { words: "given after this result" } : above.includes(line.memory_id) ? { words: "given above" } : { text }) })) });
    }),
    [MEMORY_TOOLS.forget]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const forget = available().forget ?? without(MEMORY_TOOLS.forget);
      const result = await dispatchWrite(MEMORY_TOOLS.forget, () => forget(text(args.memory_id, "memory_id"), { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
    // The person asking is the consent (user decision 61, their answer of 2026-12-05): it runs at once, as the person's own memory tools do.
    [MEMORY_TOOLS.erase]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      if (available().erase_unasked) throw toolFeedback(new ActionError("actions.forbidden", feedback("memoryEraseUnasked"), { text_key: "common.error.forbidden" }));
      const erase = available().erase ?? without(MEMORY_TOOLS.erase);
      const result = await dispatchWrite(MEMORY_TOOLS.erase, () => erase({ memory_id: text(args.memory_id, "memory_id"), passage: text(args.passage, "passage") }, { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
    [MEMORY_TOOLS.propose]: memoryTool(async (args, { signal, dispatchWrite }, operation_id) => {
      const propose = available().propose;
      if (!propose) throw toolFeedback(new ActionError("actions.forbidden", feedback("noProposal"), { text_key: "common.error.forbidden" }));
      const card = args.new_card && typeof args.new_card === "object" ? args.new_card as Record<string, unknown> : undefined;
      const result = await dispatchWrite(MEMORY_TOOLS.propose, () => propose({ text: text(args.text, "text"), why: text(args.why, "why"), applies: text(args.applies, "applies"),
        ...(args.card_id !== undefined ? { card_id: text(args.card_id, "card_id") } : {}),
        ...(card ? { new_card: { beside: text(card.beside, "beside"), name: text(card.name, "name"), keeps: text(card.keeps, "keeps"), open_when: text(card.open_when, "open_when") } } : {}) }, { signal, operation_id }));
      return JSON.stringify(receipt(result));
    }),
  };
}

// Only host-owned delegation tools can select these refusal prompts. Keep the original code
// for the action receipt. Display titles and diagnostics cannot select instructions.
function delegationTool<Port>(given: Port | undefined, guarded: (run: GatewayToolRun) => ToolRunner,
  feedback: GatewayFeedback, unavailable: "noDelivery" | "noDelegate") {
  return (run: (port: NonNullable<Port>, ...args: Parameters<GatewayToolRun>) => Promise<string>) =>
    guarded(async (...args) => {
      if (!given) throw toolFeedback(new ActionError("actions.forbidden", feedback(unavailable), { text_key: "common.error.forbidden" }));
      try { return await run(given, ...args); }
      catch (error) {
        if (!(error instanceof ActionError) || !isDelegationRefusal(error.details?.reason)) throw error;
        const limit = error.details.limit;
        const message = feedback(error.details.reason, typeof limit === "number" ? { limit } : undefined);
        throw toolFeedback(new ActionError(error.code, message, {
          kind: error.kind, text_key: error.text_key ?? ACTION_ERROR_TEXT_KEYS[error.kind ?? "invalid"], text_args: error.text_args,
          ...(error.details.person_declined === true ? { details: { person_declined: true } } : {}),
        }));
      }
    });
}

/** The delivery owner identifies the object, version and round. */
export function deliveryExecutors(given: Gateway["client"]["deliver"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback): Record<string, ToolRunner> {
  const ids = (value: unknown, field: string) => {
    if (value === undefined) return undefined;
    if (!Array.isArray(value)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("idList", { field }), { text_key: "common.error.invalid" }));
    return value.map((item, index) => requireText(feedback, item, `${field}[${index}]`));
  };
  const tool = delegationTool(given, guarded, feedback, "noDelivery");
  return {
    [DELIVERY_TOOLS.report]: tool(async (delivery, args, { signal, dispatchWrite }) => {
      // The object, the version and the round are the Host's to name (S-assistant-delivery-own-object): the tool's declared input has no
      // field for any of them, the runtime refuses a call that carries one, and nothing below reads one.
      if (!Array.isArray(args.checks) || !args.checks.length) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("checks"), { text_key: "common.error.invalid" }));
      const checks = args.checks.map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, at = `checks[${index}]`;
        if (item.verdict !== "supports" && item.verdict !== "contradicts") throw toolFeedback(new ActionError("actions.reference_invalid", feedback("verdict", { at }), { text_key: "common.error.invalid" }));
        const artifacts = item.artifacts === undefined ? undefined : Array.isArray(item.artifacts) ? item.artifacts.map((one, place) => {
          const artifact = (one && typeof one === "object" ? one : {}) as Record<string, unknown>;
          if (!isUuid(artifact.version_uuid)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("version", { at, place }), { text_key: "common.error.invalid" }));
          return { version_uuid: artifact.version_uuid };
        }) : (() => { throw toolFeedback(new ActionError("actions.reference_invalid", feedback("artifacts", { at }), { text_key: "common.error.invalid" })); })();
        const calls = ids(item.command_call_ids, `${at}.command_call_ids`);
        return { requirement_id: requireText(feedback, item.requirement_id, `${at}.requirement_id`), verdict: item.verdict as "supports" | "contradicts", method: requireText(feedback, item.method, `${at}.method`), observed: requireText(feedback, item.observed, `${at}.observed`),
          ...(item.hands_on === true ? { hands_on: true } : {}), ...(artifacts?.length ? { artifacts } : {}), ...(calls?.length ? { command_call_ids: calls } : {}) };
      });
      const touched = ids(args.touched, "touched");
      const [standing, recorded] = await dispatchWrite(DELIVERY_TOOLS.report, () => delivery.report({
        summary: requireText(feedback, args.summary, "summary"), ...(touched ? { touched } : {}), checks,
      }, signal));
      const note = feedback("deliveryRecorded", { recorded, skipped: checks.length - recorded });
      return JSON.stringify({ delivery: { ...standing, note } });
    }),
  };
}

/** Fixed-action parents get only the factual branch of the same delegation tool. */
export function childAnswerTool(inform: NonNullable<import("./prologue-node-kit.js").PrologueStartInput["informChild"]>,
  session: string, timeoutMs: number, feedback: GatewayFeedback, signal: AbortSignal, reviews: PrologueActionReviews,
  refused: GatewayRefusalRecorder): import("./prologue-round-extension.js").RoundExtensionToolAugmentation {
  const name = DELEGATION_TOOLS.follow;
  return { name, apply: ({ tools, executors }) => ({
    tools: [...tools, { executor: name, registration: { name, timeoutMs, effectKind: "external_send",
      description: GATEWAY_GUIDES[name].description.body,
      parameters: { type: "object", required: ["work_id", "pending_id", "facts"], additionalProperties: false, properties: FACT_FIELDS } } }],
    executors: { ...executors, [name]: call => {
      const run = call.origin?.run;
      if (!run || call.origin?.session !== session) throw createPrologueError("HOST_CAPABILITY_MISSING", feedback("closed"));
      const tool = delegationTool((work: string, pending: string, facts: readonly string[], abort: AbortSignal) =>
        inform({ session_id: session, run_id: run }, work, pending, facts, abort),
        execute => guardGatewayTool(execute, feedback, signal, reviews, refused), feedback, "noDelegate");
      return tool((send, args, execution) => supplyInformation(args, execution, send, feedback))(call);
    } },
  }) };
}

/** The order a card is read in, a page at a time: this project's own, then what is used more widely, the newest of each first. */
const inOrder = ({ memory_id, used_in, noted_at }: AgentMemoryListing["items"][number]) =>
  JSON.stringify([used_in === "this_project" ? 0 : used_in === "another_project" ? 2 : 1, String(1e15 - (noted_at ? Date.parse(noted_at) : 0)).padStart(16, "0"), memory_id]);

/** The look-up of a round without the gateway: the gateway's own tool, alone. */
export function memoryLookupTool(memory: NonNullable<AgentActionClient["memory"]>, timeoutMs: number, feedback: GatewayFeedback, signal: AbortSignal, reviews: PrologueActionReviews,
  refused: GatewayRefusalRecorder, answered: Gateway["answered"]): import("./prologue-round-extension.js").RoundExtensionToolAugmentation {
  const name = MEMORY_TOOLS.list, run = memoryExecutors(globalThis.crypto.randomUUID(), memory, execute => guardGatewayTool(execute, feedback, signal, reviews, refused), feedback, answered)[name]!;
  return { name, apply: ({ tools, executors }) => ({
    tools: [...tools, { executor: name, registration: { name, timeoutMs, ...repeatableRead(false), description: GATEWAY_GUIDES[name].description.body, parameters: MEMORY_LOOKUP } }],
    executors: { ...executors, [name]: run },
  }) };
}

async function supplyInformation(args: Record<string, unknown>, { signal, dispatchWrite }: ActionToolExecution,
  inform: ((work: string, pending: string, facts: readonly string[], signal: AbortSignal) => Promise<{ basis: string[] }>) | undefined, feedback: GatewayFeedback, decides?: boolean) {
  const work = requireText(feedback, args.work_id, "work_id"), pending = requireText(feedback, args.pending_id, "pending_id");
  if (!inform || args.text !== undefined || !Array.isArray(args.facts) || !args.facts.length) throw toolFeedback(new ActionError("actions.input_invalid", feedback(decides ? "delegateAnswer" : "delegateFacts"), { text_key: "common.error.invalid" }));
  const facts = args.facts.map(fact => requireText(feedback, fact, "facts"));
  return JSON.stringify({ supplied: await dispatchWrite(DELEGATION_TOOLS.follow, () => inform(work, pending, facts, signal)) });
}

/** The delegation tools, each a thin call into the caller's delegation (which owns limits and the works themselves). */
export function delegationExecutors(given: Gateway["client"]["delegate"], guarded: (run: GatewayToolRun) => ToolRunner, feedback: GatewayFeedback): Record<string, ToolRunner> {
  const tool = delegationTool(given, guarded, feedback, "noDelegate");
  const receipt = (work: AgentDelegatedWork) => work.taken_back ? { ...work, note: feedback("delegateTakenBack") } : work.review ? { ...work, note: feedback("delegateReviewed") } : work;
  return {
    [DELEGATION_TOOLS.start]: tool(async (delegate, args, { signal, dispatchWrite, callId }) => {
      // Passed whole: the delegation says when there are too many, and each text keeps the rule for brought text where it lands.
      const materials = Array.isArray(args.materials) ? args.materials.flatMap(item => item && typeof item === "object" && typeof (item as { title?: unknown }).title === "string" && typeof (item as { text?: unknown }).text === "string"
        ? [{ title: (item as { title: string }).title, text: (item as { text: string }).text }] : []) : [];
      const role = typeof args.role === "string" && args.role.trim() ? args.role.trim() : undefined;
      const event = args.for_event as { kind?: unknown; id?: unknown } | undefined;
      const for_event = event && typeof event === "object" ? { kind: requireText(feedback, event.kind, "for_event.kind"), id: requireText(feedback, event.id, "for_event.id") } : undefined;
      if (for_event && args.track === true) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("event"), { text_key: "common.error.invalid" }));
      if (args.requirements !== undefined && !Array.isArray(args.requirements)) throw toolFeedback(new ActionError("actions.reference_invalid", feedback("requirements"), { text_key: "common.error.invalid" }));
      const requirements = ((args.requirements as unknown[] | undefined) ?? []).map((raw, index) => {
        const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        return { statement: requireText(feedback, item.statement, `requirements[${index}].statement`), ...(item.expected === undefined ? {} : { expected: requireText(feedback, item.expected, `requirements[${index}].expected`) }), ...(item.requires_person === true ? { requires_person: true } : {}) };
      });
      // What the person reads before it goes to another plugin is this, and this is what goes.
      const handed = { title: requireText(feedback, args.title, "title"), brief: requireText(feedback, args.brief, "brief"), acceptance: requireText(feedback, args.acceptance, "acceptance"),
        ...(materials.length ? { materials } : {}), ...(requirements.length ? { requirements } : {}) };
      const folder = args.folder === undefined ? undefined : requireText(feedback, args.folder, "folder");
      // The person's yes comes before anything is written: a round they stop meanwhile leaves nothing in doubt.
      const permit = role ? await delegate.permit?.({ ...handed, role, ...(folder ? { folder } : {}) }, signal) : undefined;
      const started = await dispatchWrite(DELEGATION_TOOLS.start, () => delegate.start({ ...handed, ...(role ? { role } : {}), ...(permit ? { permit } : {}),
        ...(for_event ? { for_event } : {}), ...(args.track === true ? { track: true } : {}), ...(callId ? { call_id: callId } : {}) }, signal));
      // One that is over already has brought its result along: nothing of it comes back later.
      return JSON.stringify({ delegated: receipt(started), ...(started.taken_back || started.result_run_id !== undefined ? {} : { note: feedback("delegated") }) });
    }),
    [DELEGATION_TOOLS.check]: tool(async (delegate, args, { signal }) => {
      if (args.report !== undefined) {
        const report = args.report as { work_id?: unknown; request_id?: unknown; run_id?: unknown; offset?: unknown; length?: unknown } | null;
        if (!report || typeof report.work_id !== "string" || typeof report.request_id !== "string" || typeof report.run_id !== "string" || typeof report.offset !== "number" || report.length !== undefined && typeof report.length !== "number") throw toolFeedback(new ActionError("actions.input_invalid", feedback("reportRange"), { text_key: "common.error.invalid" }));
        if (!delegate.readReport) throw toolFeedback(new ActionError("actions.unavailable", feedback("noReport"), { text_key: "common.error.unavailable" }));
        return JSON.stringify(await delegate.readReport({ work_id: report.work_id, request_id: report.request_id, run_id: report.run_id, offset: report.offset, ...(report.length === undefined ? {} : { length: report.length }) }, signal));
      }
      const ids = Array.isArray(args.work_ids) ? args.work_ids.filter((id): id is string => typeof id === "string") : undefined;
      const wait = typeof args.wait_seconds === "number" ? Math.max(0, Math.min(MAX_DELEGATE_WAIT_SECONDS, Math.floor(args.wait_seconds))) * 1000 : 0;
      const works = await delegate.status({ ...(ids ? { work_ids: ids } : {}), wait_ms: wait }, signal);
      return JSON.stringify({ works: works.map(receipt) });
    }),
    [DELEGATION_TOOLS.follow]: tool(async (delegate, args, execution) => {
      if (args.pending_id !== undefined || args.facts !== undefined) return supplyInformation(args, execution, delegate.inform?.bind(delegate), feedback, delegate.decides);
      const { signal, dispatchWrite, callId } = execution;
      if (args.text === undefined && delegate.pass_on) {
        const told = await dispatchWrite(DELEGATION_TOOLS.follow, () => delegate.pass_on!(requireText(feedback, args.work_id, "work_id"), signal, callId));
        return JSON.stringify({ work: receipt(told), note: feedback("passedOn") });
      }
      const work = requireText(feedback, args.work_id, "work_id"), text = requireText(feedback, args.text, "text"), permit = await delegate.permit?.({ work_id: work, text }, signal);
      return JSON.stringify({ work: receipt(await dispatchWrite(DELEGATION_TOOLS.follow, () => delegate.follow_up(work, text, signal, permit, callId))) });
    }),
    [DELEGATION_TOOLS.stop]: tool(async (delegate, args, { signal, dispatchWrite }) => JSON.stringify({ work: receipt(await dispatchWrite(DELEGATION_TOOLS.stop,
      () => delegate.stop(requireText(feedback, args.work_id, "work_id"), signal))) })),
  };
}

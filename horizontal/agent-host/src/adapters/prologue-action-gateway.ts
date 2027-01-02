import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { ToolRunner } from "@prologue/sdk";
import { ActionError, actionSchemaForModel, exactBoundActionView, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGE_REQUEST_PROPERTIES } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { DELEGATION_TOOLS, DELIVERY_TOOLS, feedbackFor, GATEWAY_GUIDES, GATEWAY_TOOLS, MEMORY_TOOLS, type GatewayFeedback } from "../gateway-prompts.js";
import { STEP_PROGRESS_TOOL } from "../tool-catalog.js";
import { companionToolDefinitions, delegationExecutors, deliveryExecutors, memoryExecutors } from "./prologue-action-delegations.js";
import { findCapabilityPage, fitsContract, guardGatewayTool, inputRefusal, notOffered, refusedFields, type Gateway, type GatewayRefusalRecorder, type GatewayToolRun } from "./prologue-action-directory.js";
import { actionClientFailure, actionDescription, actionReads, assertPinnedMaterialResult, CAPABILITY_PARAMETERS, declaredCapabilities, gatewayInput, mayRunDirect, maySuggest, offeredKey, openParameters, parseCapability, resolveSkillHandleInput, ROUND_REPORT_TOOL, suggestParameters, toolFeedback, unavailableAction, withPinnedKnowledgeRevision, type ActionToolExecution, type CapabilityArgs, type RoundReadResults } from "./prologue-action-invocation.js";
import type { PrologueActionReviews } from "./prologue-action-reviews.js";
import type { RoundTool } from "./prologue-action-tools.js";
import { repeatableRead } from "./prologue-common.js";
import { offerCard, offerWords, roundOfferRecord } from "./prologue-gateway-review.js";

export { childAnswerTool, memoryLookupTool } from "./prologue-action-delegations.js";
export { fitsContract, gatewayProblem, inputRefusal, isGatewayChange, refusedFields, refusalOf, reviewRefusal, type GatewayRefusalRecorder } from "./prologue-action-directory.js";

/** A child of a gateway round gets the ordinary capability tools under its own execution and, of memory, the look-up; never Work or delegation closures. */
export function childGatewayTools(parentNames: readonly string[], execution: string): string[] {
  const allowed: readonly string[] = [...(execution === "operate" ? Object.values(GATEWAY_TOOLS) : [GATEWAY_TOOLS.find, GATEWAY_TOOLS.read]), MEMORY_TOOLS.list];
  const tools = parentNames.filter(name => allowed.includes(name));
  if (tools.includes(GATEWAY_TOOLS.read)) tools.push(ROUND_TEXT_READER);
  return tools;
}

/**
 * Tools that record something (a suggestion, a work, a memory) under the Host's own rules and limits, so the person is
 * not asked again for each call. They are not reads: the runtime may start a read before the model has finished
 * speaking and may later fold its old output into "call it again", and neither is right for something that happened.
 * The Runtime lets exactly these run with an allow rule (prologue-node.ts); capability changes still pass the current permission checks.
 */
export const HOST_GOVERNED_TOOLS: readonly string[] = [GATEWAY_TOOLS.suggest, DELEGATION_TOOLS.start, DELEGATION_TOOLS.follow, DELEGATION_TOOLS.stop, DELIVERY_TOOLS.report, ROUND_REPORT_TOOL, STEP_PROGRESS_TOOL,
  MEMORY_TOOLS.remember, MEMORY_TOOLS.forget, MEMORY_TOOLS.erase, MEMORY_TOOLS.propose];

/** A memory tool is offered where the round was given memory, and remember, forget, erase and suggest-memory only where it was given that one (erase also where it only refuses). */
const memoryToolOffered = (name: string, memory: AgentActionClient["memory"]): boolean => !(Object.values(MEMORY_TOOLS) as string[]).includes(name)
  || (!!memory && (name !== MEMORY_TOOLS.remember || !!memory.remember) && (name !== MEMORY_TOOLS.forget || !!memory.forget)
    && (name !== MEMORY_TOOLS.erase || !!memory.erase || !!memory.erase_unasked) && (name !== MEMORY_TOOLS.propose || !!memory.propose));

/** Whether a round of this gateway may call the tool: each is offered only where the caller gave what it calls into. */
const toolOffered = (name: string, gateway: Gateway): boolean => Boolean((name !== GATEWAY_TOOLS.suggest || maySuggest(gateway)) && (name !== GATEWAY_TOOLS.direct || (gateway.operate && gateway.client.direct))
  && (name !== GATEWAY_TOOLS.change || (gateway.operate && gateway.client.confirms !== false))
  && (!(Object.values(DELEGATION_TOOLS) as string[]).includes(name) || gateway.client.delegate) && (name !== DELIVERY_TOOLS.report || gateway.client.deliver) && memoryToolOffered(name, gateway.client.memory));

async function invokeGatewayAction(feedback: GatewayFeedback, client: AgentActionClient, args: CapabilityArgs, view: ActionView, execution: ActionToolExecution,
  review?: ReturnType<PrologueActionReviews["forCall"]>, pinnedRevisions?: ReadonlyMap<string, string>, results?: RoundReadResults): Promise<string> {
  try {
    const reference = actionReferenceOf(view);
    const input = withPinnedKnowledgeRevision(reference, gatewayInput(view, args), pinnedRevisions, feedback);
    const { value: result, assertReadCurrent } = await execution.invoke(client, view, input, review);
    assertPinnedMaterialResult(reference, input, result, pinnedRevisions, feedback);
    return results ? results.encode(result, client, view, input, { callId: execution.callId, signal: execution.signal, assertReadCurrent }) : JSON.stringify(result) ?? "null";
  } catch (error) {
    throw await inputRefusal(feedback, error, view, fitsContract(client, view, () => gatewayInput(view, args)));
  }
}

/**
 * The Host's action gateway as one SDK pack: three tools instead of one per action.
 *
 * Every call reads the directory again, so what a round may use is what is offered now: an action switched off,
 * uninstalled or changed since the round began is refused, and one installed since is found. Reads run at once;
 * changes pass the Host's current permissions and any required review of their exact arguments.
 */

/**
 * Wrap an `AgentActionClient` with round-scoped skill handle translation on `check` and `invoke` ONLY
 * (never `offer`, so ephemeral per-round `sN` handles cannot persist into suggestion cards).
 */
export function withRoundSkillHandles(client: AgentActionClient, handles: ReadonlyMap<string, SkillSelection>): AgentActionClient {
  if (!handles.size) return client;
  const frozen = new Map<string, SkillSelection>([...handles].map(([handle, ref]) => [handle, structuredClone(ref)]));
  return {
    ...client,
    skillHandles: true,
    ...(client.check ? { check: (reference, input) => client.check!(reference, resolveSkillHandleInput(reference, input, frozen)) } : {}),
    invoke: (reference, input, ...args) => client.invoke(reference, resolveSkillHandleInput(reference, input, frozen), ...args),
  };
}

export function changeTool(timeoutMs: number) {
  const name = GATEWAY_TOOLS.change;
  return { executor: name, registration: { name, timeoutMs, effectKind: "external_send" as const, parameters: CAPABILITY_PARAMETERS,
    description: GATEWAY_GUIDES[name].description.body } };
}

function gatewayToolDefinitions(timeoutMs: number, acceptsMissing: boolean, takesCards: boolean, concurrentRead: ReturnType<typeof declaredCapabilities>["concurrentRead"], delegateOpts?: Pick<NonNullable<AgentActionClient["delegate"]>, "itemized" | "permit" | "looks" | "chose" | "pass_on" | "decides" | "members">, helpers = false) {
  const tool = (name: keyof typeof GATEWAY_GUIDES, parameters: Record<string, unknown>, effectKind: "read" | "external_send"): RoundTool => ({
    executor: name,
    registration: { name, description: GATEWAY_GUIDES[name].description.body, parameters, timeoutMs,
      ...(effectKind === "read" ? repeatableRead(name === GATEWAY_TOOLS.read ? concurrentRead : false) : { effectKind }) },
  });
  const suggest = tool(GATEWAY_TOOLS.suggest, suggestParameters(acceptsMissing, takesCards), "external_send");
  const { description, card } = GATEWAY_GUIDES[GATEWAY_TOOLS.suggest], suggests: RoundTool = takesCards ? { ...suggest, registration: { ...suggest.registration, description: `${description.body} ${card.body}` } } : suggest;
  return [
    tool(GATEWAY_TOOLS.find,
      { type: "object", properties: { provider_id: { type: ["string", "null"], description: GATEWAY_GUIDES[GATEWAY_TOOLS.find].provider.body }, ...PAGE_REQUEST_PROPERTIES } }, "read"),
    tool(GATEWAY_TOOLS.read, CAPABILITY_PARAMETERS, "read"),
    changeTool(timeoutMs),
    tool(GATEWAY_TOOLS.direct, CAPABILITY_PARAMETERS, "external_send"),
    suggests,
    ...companionToolDefinitions(timeoutMs, delegateOpts, helpers),
  ];
}

export function changeExecutor(gateway: Gateway, feedback: GatewayFeedback, runSignal: AbortSignal | undefined,
  authority: PrologueActionReviews | ((args: CapabilityArgs) => Promise<ActionView>), refused?: GatewayRefusalRecorder, results?: RoundReadResults): ToolRunner {
  return guardGatewayTool(async (args, execution) => {
    if (!gateway.operate) throw toolFeedback(new ActionError("actions.forbidden", feedback("readOnly"), { text_key: "common.error.forbidden" }));
    const parsed = parseCapability(feedback, args);
    if (typeof authority === "function") return invokeGatewayAction(feedback, gateway.client, parsed, await authority(parsed), execution);
    const held = authority.forCall(execution.callId, GATEWAY_TOOLS.change, args);
    await held.control.beforeEffect(); held.control.assertCurrent();
    return invokeGatewayAction(feedback, gateway.client, parsed, held.view, execution, held, undefined, actionReads(held.view) ? results : undefined);
  }, feedback, runSignal, typeof authority === "function" ? undefined : authority, refused);
}

/** One pack for the Host capability directory, re-read for each operation. Every change keeps its exact review. */
export function prologueActionGateway(
  gateway: Gateway,
  timeoutMs = Number.MAX_SAFE_INTEGER,
  runSignal?: AbortSignal,
  reviews?: PrologueActionReviews,
  pinnedRevisions?: ReadonlyMap<string, string>,
  refused?: GatewayRefusalRecorder,
  results?: RoundReadResults,
) {
  const reader = globalThis.crypto.randomUUID(); // The gateway and its authenticated client belong to this round.
  // Capability and provider ids this round has seen offered (found or used), which the round's replies do not show the person.
  const known = new Set<string>();
  // Exact identities this round has seen offered: one missing later was taken away, not guessed.
  const offered = new Set<string>();
  const declared = declaredCapabilities(gateway);
  const feedback = gateway.feedback ?? feedbackFor();
  const guarded = (run: GatewayToolRun) => guardGatewayTool(run, feedback, runSignal, reviews, refused);
  const current = async (args: CapabilityArgs, write: boolean): Promise<ActionView> => {
    const view = await exactBoundActionView(gateway.client, { capability_id: args.capability_id, provider_id: args.provider_id });
    if (!view || !view.action.audiences.includes("agent")) {
      declared.drop(args);
      const views = await gateway.client.discover();
      throw notOffered(feedback, views, args, offered);
    }
    known.add(view.capability_id).add(view.provider.provider_id); offered.add(offeredKey(view)); declared.meet(view);
    if (!view.availability.available) throw unavailableAction(view, view.availability);
    const reads = actionReads(view);
    if (write && reads) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("readRequired"), { text_key: "common.error.invalid" }));
    if (!write && !reads) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("changeRequired"), { text_key: "common.error.invalid" }));
    return view;
  };
  const executors: Record<string, ToolRunner> = {
    [GATEWAY_TOOLS.find]: guarded(async args => {
      const page = findCapabilityPage(await gateway.client.discover(), args, reader, gateway, feedback, results);
      for (const view of page.items) {
        known.add(view.capability_id).add(view.provider.provider_id); offered.add(offeredKey(view)); declared.meet(view);
      }
      return page.text;
    }),
    [GATEWAY_TOOLS.read]: guarded(async (args, execution) => {
      const parsed = parseCapability(feedback, args);
      return invokeGatewayAction(feedback, gateway.client, parsed, await current(parsed, false), execution, undefined, pinnedRevisions, results);
    }),
    // A proposal for the person: any capability this round may use, checked against it as it is now; runs nothing. The caller keeps it where
    // it has a place for suggestions of its own, else the run does.
    [GATEWAY_TOOLS.suggest]: guarded(async (args, { callId, signal, dispatchWrite }) => {
      const keep = gateway.client.offer;
      if (!maySuggest(gateway)) throw toolFeedback(new ActionError("actions.forbidden", feedback("noOffer"), { text_key: "common.error.forbidden" }));
      if (args.items !== undefined) {
        const keepCard = gateway.client.offerCard;
        if (!keepCard) throw toolFeedback(new ActionError("actions.input_invalid", feedback("offerItems"), { text_key: "common.error.invalid" }));
        const card = offerCard(args, feedback);
        // Each action is checked as one suggested by itself is, so a wrong input comes back with its contract. One that is not offered here is the caller's to leave out.
        for (const item of card.items) if (item.kind === "action") {
          const parsed = parseCapability(feedback, { ...item.offer.reference, input: item.offer.input }), view = await exactBoundActionView(gateway.client, item.offer.reference);
          if (!view?.action.audiences.includes("agent") || !view.availability.available) continue;
          try { item.offer.input = gatewayInput(view, parsed); await gateway.client.check?.(actionReferenceOf(view), item.offer.input); }
          catch (error) {
            const refused = await inputRefusal(feedback, error, view, fitsContract(gateway.client, view, () => gatewayInput(view, parsed)));
            if (refused !== error) declared.declare(view);
            throw refused;
          }
        }
        const kept = await dispatchWrite(GATEWAY_TOOLS.suggest, () => keepCard(card, signal));
        const left_out = kept.left_out.map(place => (args.items as unknown[])[place]);
        if (!kept.offer_id) throw toolFeedback(new ActionError("actions.input_invalid", feedback("offeredNone", { items: JSON.stringify(left_out) }), { text_key: "common.error.invalid" }));
        return JSON.stringify({ offered: kept.offer_id, ...(left_out.length ? { left_out } : {}), note: feedback(kept.left_out.length ? "offeredPart" : "offered") });
      }
      // The button's own words sit beside the identity; anything else there is refused with the capability's contract.
      const { title: _title, summary: _summary, editable: _editable, missing: _missing, ...call } = args;
      const parsed = parseCapability(feedback, call);
      const candidate = await exactBoundActionView(gateway.client, { capability_id: parsed.capability_id, provider_id: parsed.provider_id });
      const view = candidate?.action.audiences.includes("agent") ? candidate : undefined;
      const blocked = view && !view.availability.available ? view.availability : undefined;
      if (!view || blocked) {
        if (view && blocked?.code === "actions.model_required") throw unavailableAction(view, blocked);
        throw toolFeedback(new ActionError("actions.unavailable", feedback("offerGone"), { text_key: "common.error.unavailable" }));
      }
      await gateway.note?.(view, callId, parsed.input);
      try {
        const words = offerWords(args, feedback), reference = actionReferenceOf(view), input = gatewayInput(view, parsed);
        if (!keep) {
          await gateway.client.check?.(reference, input);
          signal.throwIfAborted();
          return roundOfferRecord(view, words, input, feedback);
        }
        const recorded = await dispatchWrite(GATEWAY_TOOLS.suggest, () => keep({ ...words, reference, input }, signal))
          .catch(error => { throw actionClientFailure(view, error); });
        return JSON.stringify({ offered: recorded.offer_id, note: feedback("offered") });
      } catch (error) {
        const refused = await inputRefusal(feedback, error, view, fitsContract(gateway.client, view, () => gatewayInput(view, parsed)));
        if (refused !== error) declared.declare(view);
        throw refused;
      }
    }),
    ...delegationExecutors(gateway.client.delegate, guarded, feedback),
    ...deliveryExecutors(gateway.client.deliver, guarded, feedback),
    ...memoryExecutors(reader, gateway.client.memory, guarded, feedback, gateway.answered),
    [GATEWAY_TOOLS.change]: changeExecutor(gateway, feedback, runSignal, reviews ?? (args => current(args, true)), refused, results),
    // A change the round may make without asking the person: it runs now. Only one that says how it is undone is told it can be taken back.
    [GATEWAY_TOOLS.direct]: guarded(async (args, execution) => {
      if (!gateway.operate) throw toolFeedback(new ActionError("actions.forbidden", feedback("readOnly"), { text_key: "common.error.forbidden" }));
      const parsed = parseCapability(feedback, args);
      const held = reviews?.forCall(execution.callId, GATEWAY_TOOLS.direct, args);
      const view = held?.view ?? await current(parsed, true);
      if (!mayRunDirect(view, gateway.client.direct?.(view))) throw toolFeedback(new ActionError("actions.gateway_mismatch", feedback("directDenied"), { text_key: "common.error.invalid" }));
      await held?.control.beforeEffect();
      held?.control.assertCurrent();
      const output = await invokeGatewayAction(feedback, gateway.client, parsed, view, execution, held);
      return JSON.stringify({ result: JSON.parse(output), ...(view.action.undo ? { note: feedback("undo") } : {}) });
    }),
  };
  const tools: RoundTool[] = [...gatewayToolDefinitions(timeoutMs, !!gateway.client.offer, !!gateway.client.offerCard, declared.concurrentRead, gateway.client.delegate, gateway.helpers)];
  const report = gateway.report;
  if (report) {
    const { input_schema, execution } = report.view.action;
    const parameters = actionSchemaForModel(input_schema);
    const wrapped = parameters.type !== "object";
    tools.push({ executor: ROUND_REPORT_TOOL, registration: { name: ROUND_REPORT_TOOL, description: actionDescription(report.view),
      parameters: openParameters(parameters),
      effectKind: "external_send", timeoutMs: Math.min(timeoutMs, execution?.timeout_ms ?? timeoutMs) } });
    executors[ROUND_REPORT_TOOL] = guarded(async (args, { signal, dispatchWrite }) =>
      JSON.stringify(await dispatchWrite(ROUND_REPORT_TOOL, () => report.submit(wrapped ? args.input : args, signal))
        .catch(async (error: unknown) => {
          const why = await inputRefusal(feedback, error, report.view, async () => !(error instanceof ActionError && refusedFields(error)?.length));
          // A hand-in of the Host's own says in its words what to correct; a plugin's goes on by its code, as any owner's does.
          throw why === error && error instanceof ActionError && error.code === "actions.input_invalid" && report.view.provider.kind === "system" ? toolFeedback(error) : why;
        })) ?? "null");
  }
  // Dynamic tools belong to this session and every bound one reaches the model, so only the offered ones are bound.
  // Each executor still enforces its own role restrictions.
  const roundTools: readonly RoundTool[] = tools.filter(one => toolOffered(one.registration.name, gateway));
  const names = roundTools.map(one => one.registration.name);
  return { tools: roundTools, executors, names, known, offered, effects: declared.effects, meet: declared.meet, declare: declared.declare, drop: declared.drop, parameterBranches: declared.parameterBranches };
}

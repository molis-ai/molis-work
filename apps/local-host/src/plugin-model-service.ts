import { askedOfPlugin } from "./memory/plugin-asked.js";
import { goingByHabits, nameInAnswer } from "./memory/memory-habits.js";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MODEL_FAILURE_TEXT_KEYS, type ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PromptCall, PromptDefinition } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDefinition, PluginModelClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentSkillRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import { createPluginModelClient, isOwnedRefusal, isPluginRaised, platformRefusal, type PluginModelDispatch, pluginModelErrors, type PluginModelPort } from "@molis-ai/molis-work-plugin-runtime";
import { checkPrologueLocalStructure, type PrologueExecutionReceipt, PrologueInferenceError, type PrologueInputImage, reportedTokenTotal } from "@molis-ai/molis-work-service-agent-host";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { copyHomes } from "./copy-homes.js";
import { declaredMethods } from "./agent-definitions/agent-definitions.js";
import { preparePrompt, promptRequest } from "./agent-definitions/instructions.js";
import {
  configuredModelChoices, openConfiguredModels, selectConfiguredTextModel, hostTextGeneration, type HostTextGeneration, type HostTextGenerationFailure, type HostTextReceipt,
  type HostTextRequestOptions, isModelCallFailureCode, textModelAvailability, textModelRequired, textModelUnavailable, observeHostTextUsage,
  MANAGED_PROVIDER_ID,
} from "@molis-ai/molis-work-service-models";
import { outlivesCall } from "./extension-host/marshal.js";
import type { PluginPlatformHome } from "./home-side.js";
import { modelRoundLocale } from "./product-home.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-callers.js";
import { pluginPrompts } from "./plugin-instructions.js";
import { readTeamAiAccess, teamPluginModelHome } from "./team-ai.js";

/** Only copied bytes enter this Host-owned source directory; the SDK owns its separate intake resources. */
export async function withPluginModelImages<T>(dispatch: PluginModelDispatch, run: (images?: readonly PrologueInputImage[]) => Promise<T>): Promise<T> {
  if (!dispatch.images?.length) return run();
  await dispatch.beforeDispatch();
  dispatch.signal.throwIfAborted();
  const directory = await mkdtemp(join(tmpdir(), "molis-plugin-model-"));
  try {
    await chmod(directory, 0o700);
    const images: PrologueInputImage[] = [];
    for (const [index, image] of dispatch.images.entries()) {
      await dispatch.beforeDispatch();
      dispatch.signal.throwIfAborted();
      const relative_path = String(index);
      await writeFile(join(directory, relative_path), image.bytes, { mode: 0o600, flag: "wx" });
      dispatch.signal.throwIfAborted();
      images.push({ root_path: directory, relative_path, ...(image.label === undefined ? {} : { label: image.label }) });
    }
    await dispatch.beforeDispatch();
    dispatch.signal.throwIfAborted();
    return await run(images);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/**
 * `services.model` for a plugin this Host runs: declared `model:read` or `model:invoke`, on a platform that reaches a Home. A
 * code package in the ExtensionHost gets the same client (PG-017 P1, S-66). `model:read` reaches only the list and availability; the Runtime decides whether a call may be made (inside one of the plugin's concurrent `model:invoke` actions, with the call's
 * `beforeEffect` agreeing before and after); the port below only makes it, through `hostTextGeneration`, which is agent-host's
 * Prologue inference and the one path every other caller of the Host's text model takes. The action's id stays with the Host. The receipt carries the model request handles (104-1).
 */
export function pluginModelFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void, register = home?.directory): PluginModelClient | undefined {
  if (!home) return undefined;
  const gate = { keepRetry: outlivesCall, install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: (permission: string) => context.requireGrant(permission) };
  return Object.freeze(createPluginModelClient(
    definition.manifest,
    // The plugins on a copy ask the models of the person whose data it is, who has none set up in the copy.
    createPluginModelPort(copyHomes.get(home.directory) ?? home, () => pluginPrompts(definition), () => declaredMethods(definition.manifest.methods ?? [], definition.methods ?? []).methods, register),
    gate,
  ));
}

/** Either builds the service: `model:read` for the list and availability, `model:invoke` for those and requests. */


function classifyPluginModelFailure(error: unknown, receipts: readonly HostTextReceipt[]): unknown {
  const source = error instanceof Error ? error as HostTextGenerationFailure : undefined;
  // A blank response can be rejected before the plugin sees any text. Keep the platform reason, never provider prose.
  const empty = error instanceof PrologueInferenceError && error.code === "agent.inference.empty";
  // The provider's reason travels as data beside the plugin's code; the Host's exits pick the words from it (`ui-error-words.ts`).
  // Only the provider's own reason, as the Host's model client read it: one the plugin's code raised (its `onText`) is not the Host's.
  const provider = error instanceof ActionError && error.code.startsWith("model_provider.") && !isPluginRaised(error) ? error : undefined;
  const reason = provider?.code.slice("model_provider.".length);
  const key = empty ? "workbench.host-complete-text.error.empty-answer"
    : reason && Object.hasOwn(MODEL_FAILURE_TEXT_KEYS, reason) ? MODEL_FAILURE_TEXT_KEYS[reason as ModelProviderCheckReason] : "common.error.upstream";
  // Host refusals raised during generation (model_required, configuration_changed, service_unavailable, etc.) are vouched so
  // in-process plugins preserve Host words through `pluginRefusalDoor`, while plugin-raised failures remain unvouched.
  const failure = error instanceof ActionError && (!isModelCallFailureCode(error.code) || provider?.code === "model_provider.credits_insufficient")
    ? (!isPluginRaised(error) ? platformRefusal(error) : error)
    : platformRefusal(pluginModelErrors.model_failed(
      empty ? "Model returned no text" : "Plugin model request failed", { key },
      empty ? { reason: error.code } : provider ? { reason: provider.code } : undefined));
  if (source?.execution) Object.defineProperty(failure, "execution", { value: pluginExecution(receipts, source.execution), configurable: true });
  if (source?.validateResult) Object.defineProperty(failure, "validateResult", { value: source.validateResult, configurable: true });
  return failure;
}

function completePluginModelCall(
  home: PluginPlatformHome,
  prompt: PromptCall,
  { sent, send }: ReturnType<typeof resolved>,
  dispatch: PluginModelDispatch,
) {
  // Track errors thrown by the plugin's own `onText` callback so they are never vouched as Host refusals or read as provider reasons.
  let callbackFailure: { cause: unknown } | undefined;
  const callOnText = (delta: string) => {
    try { dispatch.onText!(delta); }
    catch (error) { callbackFailure = { cause: error }; throw error; }
  };
  return runWithMolisWorkHome(home.directory, () => withPluginModelImages(dispatch, async images => {
    const team = teamPluginModelHome(home.directory);
    if (team && dispatch.selection && dispatch.selection.provider_id !== MANAGED_PROVIDER_ID) {
      throw platformRefusal(new ActionError("actions.forbidden", "Team calls require platform models", { text_key: "common.error.forbidden" }));
    }
    const injected = team ? undefined : home.completeText();
    if (injected === null) throw platformRefusal(textModelRequired());
    // The plugin's schema goes the way every Host caller's does: the Agent Host asks for it by what the protocol declares (decision Q7).
    const structured = dispatch.structured && pluginModelStructure(dispatch.structured);
    // What the plugin gave is used as given; what it left out comes from the model: no clock of the call's own (its signal ends
    // the wait) and a reply sized from the selected model's window (D-30).
    const signal = team ? AbortSignal.any([dispatch.signal, team.authority.lease.signal]) : dispatch.signal;
    // Keep the first grant across retries and any later use of the retained answer.
    let revision: string | undefined;
    const checkAccess = async (recipientSignal: AbortSignal) => {
      if (!team) return;
      const { accessRevision } = await readTeamAiAccess(team.authority, recipientSignal);
      team.authority.assertCurrent();
      recipientSignal.throwIfAborted();
      if (typeof accessRevision !== "string" || !accessRevision.trim() || (revision !== undefined && revision !== accessRevision)) {
        throw new ActionError("actions.forbidden", "Team model access changed", { text_key: "common.error.forbidden" });
      }
      revision ??= accessRevision;
    };
    const beforeDispatch = team ? async () => {
      await dispatch.beforeDispatch();
      await checkAccess(signal);
    } : dispatch.beforeDispatch;
    const observe = team && observeHostTextUsage(home.directory, { ...dispatch.origin, actor_id: team.authority.lease.userId }, prompt.prompt_id);
    // Preserve the first progress event. Bound subsequent deliveries independently of
    // provider fragmentation, since each callback needs a fresh recipient check.
    const teamDeltas: string[] | undefined = team && dispatch.onText ? [] : undefined;
    // Every Run of the call keeps its receipt (one per request it sent, 104-1): a retry after a context overflow is a second Run.
    const receipts: HostTextReceipt[] = [];
    const recordTeamUsage = () => {
      signal.throwIfAborted();
      team?.authority.assertCurrent();
      for (const receipt of receipts) observe?.(receipt);
    };
    const request: HostTextRequestOptions = { ...(images ? { images } : {}), signal, beforeDispatch,
      ...(dispatch.text_materials ? { text_materials: dispatch.text_materials } : {}),
      ...(structured ? { structured } : {}), timeoutMs: dispatch.timeout_ms ?? "until-cancelled", maxOutputTokens: dispatch.max_output_tokens ?? "model-window",
      onReceipt: receipt => { receipts.push(receipt); }, origin: team ? "caller" : dispatch.origin,
      ...(dispatch.onText ? { onProgress: event => {
        if (event.type !== "text-delta") return;
        if (!teamDeltas) return callOnText(event.text);
        const last = teamDeltas.length - 1;
        if (last > 0 && teamDeltas[last]!.length + event.text.length <= 16 * 1024) {
          teamDeltas[last] += event.text;
        } else teamDeltas.push(event.text);
      } } : {}) };
    // Team use waits until the member still has access to the answer.
    const accept = team && sent.holdForRecipient();
    if (injected) {
      const answer = await injected(sent.user, promptRequest(sent, request));
      if (!structured?.schema) return { text: answer, validateResult: () => {} };
      // A model the Host was given for a test is held to the same check Prologue makes of a configured one.
      let checked: { value: unknown } | undefined;
      try { checked = checkPrologueLocalStructure(answer, structured.schema, structured.accepts); } catch { checked = undefined; }
      return { text: answer, validateResult: () => {}, ...pluginModelValue(structured, checked?.value) };
    }
    const generate = hostTextGeneration({ homeDirectory: home.directory, selection: dispatch.selection, savedOnly: team ? true : undefined });
    if (!generate) throw platformRefusal(textModelRequired());
    let result;
    try { result = await send(generate, request); }
    catch (error) {
      // A failure raised by the plugin's own `onText` callback is never the Host's to vouch for or classify as a provider refusal,
      // even when the underlying inference runner wrapped or aborted the stream after the callback threw.
      if (callbackFailure && !isOwnedRefusal(callbackFailure.cause)) throw callbackFailure.cause;
      // The normal final membership check runs only for a returned answer. A failed
      // provider call still incurred usage. Release only its receipts to a current member.
      if (team && receipts.length && (error instanceof PrologueInferenceError || (error instanceof ActionError && isModelCallFailureCode(error.code)))) {
        signal.throwIfAborted();
        await beforeDispatch();
        recordTeamUsage();
      }
      throw classifyPluginModelFailure(error, receipts);
    }
    if (callbackFailure) throw callbackFailure.cause;
    if (team) {
      if (revision === undefined) {
        throw new ActionError("actions.forbidden", "Missing team dispatch proof", { text_key: "common.error.forbidden" });
      }
      if (teamDeltas) for (const delta of teamDeltas) {
        signal.throwIfAborted();
        team.authority.assertCurrent();
        callOnText(delta);
        // Even the last callback may revoke the project, seat or original grant.
        await beforeDispatch();
      }
      signal.throwIfAborted();
      recordTeamUsage();
      accept?.();
    }
    const execution = pluginExecution(receipts, result);
    const input = reportedTokenTotal(execution.usage, "input"), output = reportedTokenTotal(execution.usage, "output");
    const stopMeta = result.kept === "truncated"
      ? { stop_reason: "max_tokens" as const, truncated: true as const }
      : result.kept === "cancelled" ? { stop_reason: "cancelled" as const } : { stop_reason: "end_turn" as const };
    const { validateResult } = result;
    const recipient = team?.authority;
    return {
      text: result.value, ...stopMeta, ...pluginModelValue(structured, result.structured), execution,
      validateResult: () => {
        try { recipient?.assertCurrent(); validateResult(); }
        catch (error) { throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error; }
      },
      ...(recipient ? { recheckRecipient: async (recheckSignal: AbortSignal) => {
        try {
          recipient.assertCurrent();
          await checkAccess(recheckSignal);
        }
        catch (error) { throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error; }
      } } : {}),
      ...(input !== undefined && output !== undefined ? { usage: { input_tokens: input, output_tokens: output } } : {}),
    };
  })).catch((error: unknown) => {
    // Vouch Host refusals raised by `withPluginModelImages` or team access checks; never vouch plugin callback or plugin-raised errors.
    if (callbackFailure && !isOwnedRefusal(callbackFailure.cause)) throw callbackFailure.cause;
    throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
  });
}

/**
 * The Host's model for one Home. What the Host was built with decides first, read when a call needs it and never kept: a function
 * stands in for the model (tests), `null` says there is none; otherwise the Home's own configuration, as for every other caller.
 * `register` is the Home whose register the plugin's prompts are in: this one's, unless the plugin runs in a sandbox with a register of its own.
 * A call sends only prompts the calling definition declares, with the bodies its package ships. The register also keeps other installations' and not-running ones (PG-051 Q1 b), which are not this one's to send.
 */
export function createPluginModelPort(
  home: PluginPlatformHome,
  declared: () => readonly PromptDefinition[],
  methods?: () => readonly Pick<AgentSkillRegistration, "skill_id" | "body">[],
  register: string = home.directory,
): PluginModelPort {
  return {
    choices: () => {
      try {
        teamPluginModelHome(home.directory);
        return configuredModelChoices(home.directory);
      }
      catch (error) { throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error; }
    },
    availability(selection) {
      const team = teamPluginModelHome(home.directory);
      if (team && selection && selection.provider_id !== MANAGED_PROVIDER_ID) return textModelUnavailable();
      const injected = team ? undefined : home.completeText();
      // A model the Host was given for a test is handed images as they are.
      if (injected !== undefined) return injected === null ? textModelUnavailable() : { available: true, vision: true };
      // Every model action of every plugin asks this within one directory: read the settings once per Home and selection there.
      return rememberInDirectoryPass(createPluginModelPort, JSON.stringify([home.directory, selection ?? null]), () => {
        let label: string | undefined, vision: boolean | undefined;
        const state = textModelAvailability(() => {
          if (!hostTextGeneration({ homeDirectory: home.directory, selection, savedOnly: team ? true : undefined })) return false;
          const catalog = openConfiguredModels(home.directory);
          try {
            const selected = catalog && selectConfiguredTextModel(home.directory, catalog.store, selection);
            // What a plugin may show the person: the connection and model they configured, not the runtime underneath (F-01).
            if (selected) { label = `${selected.provider.display_name} · ${selected.model.model_id}`; vision = selected.model.vision; }
            return true;
          } finally { catalog?.storage.close(); }
        });
        // What the person marked, as it is: absent when unmarked (decision 51 ③), as `choices()` gives it.
        return state.available && label ? { ...state, runtime_label: label, ...(vision === undefined ? {} : { vision }) } : state;
      });
    },
    complete(owner, prompt, dispatch) {
      const call = async (settle: (sent: PreparedPrompt) => Promise<void>) => {
        const prepared = resolved(home.directory, register, owner, prompt, dispatch, declared(), methods?.());
        await settle(prepared.sent);
        return completePluginModelCall(home, prompt, prepared, dispatch);
      };
      // A draft in the sandbox has what the person gave it and nothing they once said: their habits are read for a plugin of theirs only.
      // So it is with what they write in it: what is tried out in the sandbox is learned from by nobody.
      const answered = register === home.directory ? goingByHabits(home.directory, { plugin_id: owner, project_id: dispatch.origin.project_id ?? null, call: dispatch.origin }, call, dispatch.signal,
        (result, field) => "truncated" in result && result.truncated || result.json_invalid || "stop_reason" in result && result.stop_reason === "cancelled" ? undefined : nameInAnswer("value" in result ? result.value : undefined, result.text, field))
        : call(async sent => sent.withHabits([]));
      const words = dispatch.person_words;
      return !words || register !== home.directory ? answered : answered.then(result => { askedOfPlugin(home.directory, { plugin_id: owner, project_id: dispatch.origin.project_id ?? null, words, origin: dispatch.origin }); return result; });
    },
  };
}

// The final Run usually arrived by callback too. Keep each earlier Run exactly once and
// project only execution facts, never the answer, the Host binding or a provider address.
function pluginExecution(receipts: readonly HostTextReceipt[], last: PrologueExecutionReceipt) {
  const runs = [...receipts.filter(receipt => receipt.run_ref.id !== last.run_ref.id), last];
  return structuredClone({
    run_ref: last.run_ref, state: last.state, configuredModel: last.configuredModel,
    reportedModels: [...new Set(runs.flatMap(run => run.reportedModels))],
    usage: runs.flatMap(run => run.usage),
    attempts: runs.flatMap(run => run.attempts),
  });
}

/** What the call sends: the plugin's own prompt as the person left it with the reply language, after the instructions named by `system`; and its data. */
function resolved(
  home: string,
  register: string,
  owner: string,
  prompt: PromptCall,
  { system, material_notice_offsets }: PluginModelDispatch,
  declared: readonly PromptDefinition[],
  declared_methods?: readonly Pick<AgentSkillRegistration, "skill_id" | "body">[],
) {
  try {
    const sent = preparePrompt(register, {
      ...(register === home ? {} : { locale: modelRoundLocale(home) }),
      owner_id: owner,
      prompt_id: prompt.prompt_id,
      data: prompt.data,
      ...(prompt.names ? { names: prompt.names } : {}),
      caller: owner,
      declared,
      ...(declared_methods !== undefined ? { declared_methods } : {}),
      material_notice_offsets,
      ...(system ? { before: system } : {}),
    });
    // Bind both channels to the same registry result, including habits settled before dispatch.
    const send = (generate: HostTextGeneration, request: HostTextRequestOptions) =>
      generate(sent.user, promptRequest(sent, request));
    return { sent, send };
  } catch (error) {
    if (error instanceof ActionError && ["prompts.not_found", "prompts.invalid"].includes(error.code)) throw platformRefusal(pluginModelErrors.model_instruction_refused(`Plugin prompt is missing or invalid (${error.code})`, { key: "common.error.invalid" }));
    throw error instanceof ActionError && !isPluginRaised(error) ? platformRefusal(error) : error;
  }
}

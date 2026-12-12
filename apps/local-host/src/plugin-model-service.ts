import type { ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { composeInstructedPrompt, type InstructionPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginDefinition, PluginModelClient, PluginModelSelection, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPluginModelClient, pluginModelErrors, type PluginModelPort } from "@molis-ai/molis-work-plugin-runtime";
import { checkPrologueLocalStructure, reportedTokenTotal } from "@molis-ai/molis-work-service-agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { declaredInstructionBody } from "./agent-definitions/instructions.js";
import { hostTextGeneration, textModelAvailability, textModelMissing, textModelRequired, type HostTextReceipt, type HostTextRequestOptions, type HostTextGenerationFailure } from "./host-complete-text.js";
import { observeHostTextUsage } from "./host-text-observation.js";
import { configuredModelChoices, openConfiguredModels, selectConfiguredTextModel } from "./configured-models.js";
import { withPluginModelImages } from "./plugin-model-images.js";
import { pluginModelStructure, pluginModelValue } from "./plugin-model-output.js";
import { rememberInDirectoryPass } from "@molis-ai/molis-work-kernel";
import type { PluginPlatformHome } from "./home-side.js";
import { modelRoundLocale } from "./reply-language.js";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { readTeamAiAccess, teamPluginModelHome } from "./team-ai.js";

/**
 * `services.model` for a plugin this Host runs: declared `model:read` or `model:invoke`, on a platform that reaches a Home. A
 * code package in the ExtensionHost gets the same client (PG-017 P1, S-66). `model:read` reaches only the list and availability; the Runtime decides whether a call may be made (inside one of the plugin's concurrent `model:invoke` actions, with the call's
 * `beforeEffect` agreeing before and after); the port below only makes it, through `hostTextGeneration`, which is agent-host's
 * Prologue inference and the one path every other caller of the Host's text model takes. No call id is passed on (user decision 2026-10-10).
 */
export function pluginModelFor(home: PluginPlatformHome | null | undefined, definition: PluginDefinition, context: PluginStartContext,
  assertActive: () => void): PluginModelClient | undefined {
  if (!home) return undefined;
  const gate = { install_id: context.install_id, installation_generation: context.installation_generation, assertActive, requireGrant: (permission: string) => context.requireGrant(permission) };
  return Object.freeze(createPluginModelClient(definition.manifest, createPluginModelPort(home, () => definition.instructions ?? []), gate));
}

/** Either builds the service: `model:read` for the list and availability, `model:invoke` for those and requests. */

const unavailable = (reason: string): ActionAvailability => ({ available: false, code: "actions.connection_required", reason });

/**
 * The Host's model for one Home. What the Host was built with decides first, read when a call needs it and never kept: a function
 * stands in for the model (tests), `null` says there is none; otherwise the Home's own configuration, as for every other caller.
 * A call sends only instructions the calling definition carries, read at the call: a code package's are known only once it has started
 * in the ExtensionHost. The register also keeps other installations' and not-running ones (PG-051 Q1 b), which are not this one's to send.
 */
export function createPluginModelPort(home: PluginPlatformHome, carried: () => readonly InstructionPrompt[]): PluginModelPort {
  const own = (instruction: InstructionPrompt) => carried().find(item => item.owner_id === instruction.owner_id && item.prompt_id === instruction.prompt_id);
  const configured = (selection: PluginModelSelection | undefined, team: ReturnType<typeof teamPluginModelHome>) => {
    if (!team) return hostTextGeneration({ homeDirectory: home.directory, selection });
    const selected = selection ?? configuredModelChoices(team.directory)[0];
    if (!selected) return undefined;
    return hostTextGeneration({ homeDirectory: team.directory, selection: selected, resolveInference: () => resolvePrologueInference(home.directory) });
  };
  return {
    choices: () => configuredModelChoices(teamPluginModelHome(home.directory)?.directory ?? home.directory),
    availability(selection) {
      const team = teamPluginModelHome(home.directory);
      const injected = team ? undefined : home.completeText();
      // A model the Host was given for a test is handed images as they are.
      if (injected !== undefined) return injected === null ? unavailable(textModelMissing()) : { available: true, vision: true };
      // Every model action of every plugin asks this within one directory: read the settings once per Home and selection there.
      return rememberInDirectoryPass(createPluginModelPort, JSON.stringify([home.directory, selection ?? null]), () => {
        let label: string | undefined, vision: boolean | undefined;
        const state = textModelAvailability(() => {
          if (!configured(selection, team)) return false;
          const modelHome = team?.directory ?? home.directory;
          const catalog = openConfiguredModels(modelHome);
          try {
            const selected = catalog && selectConfiguredTextModel(modelHome, catalog.store, selection);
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
      const locale = modelRoundLocale(home.directory);
      const requireOwn = (instruction: InstructionPrompt) => {
        const declaration = own(instruction);
        if (!declaration) throw pluginModelErrors.model_instruction_refused(`指令 ${instruction.prompt_id} 不在本插件的定义里：在 PluginDefinition.instructions 里登记这段指令`);
        return declaration;
      };
      const primary = requireOwn(prompt.instruction), systemPrompt = dispatch.system && requireOwn(dispatch.system);
      return runWithMolisWorkHome(home.directory, () => withPluginModelImages(dispatch, async images => {
        const team = teamPluginModelHome(home.directory);
        const injected = team ? undefined : home.completeText();
        if (injected === null) throw textModelRequired();
        const promptUses: Array<() => void> = [];
        const { text, system } = resolved(home.directory, owner, primary, prompt.data, systemPrompt, locale,
          team ? record => { promptUses.push(record); } : undefined);
        // The plugin's schema goes the way every Host caller's does: the Agent Host asks for it by what the protocol declares (decision Q7).
        const structured = dispatch.structured && pluginModelStructure(dispatch.structured);
        // What the plugin gave is used as given; what it left out comes from the model: no clock of the call's own (its signal ends
        // the wait) and a reply sized from the selected model's window (D-30).
        const signal = team ? AbortSignal.any([dispatch.signal, team.authority.lease.signal]) : dispatch.signal;
        const beforeDispatch = team ? async () => {
          await dispatch.beforeDispatch();
          await readTeamAiAccess(team.authority, signal);
        } : dispatch.beforeDispatch;
        const origin = team ? { ...dispatch.origin, actor_id: team.authority.lease.userId } : dispatch.origin;
        const observe = observeHostTextUsage(home.directory, origin, primary.prompt_id);
        let teamReceipt: HostTextReceipt | undefined;
        const options: HostTextRequestOptions = { ...(images ? { images } : {}), signal, beforeDispatch,
          ...(dispatch.text_materials ? { text_materials: dispatch.text_materials } : {}),
          ...(structured ? { structured } : {}), timeoutMs: dispatch.timeout_ms ?? "until-cancelled", maxOutputTokens: dispatch.max_output_tokens ?? "model-window", ...(system === undefined ? {} : { system }),
          onReceipt: team ? receipt => { teamReceipt = receipt; } : observe,
          ...(dispatch.onText ? { onProgress: event => { if (event.type === "text-delta") dispatch.onText!(event.text); } } : {}) };
        if (injected) {
          const answer = await injected(text, options);
          if (!structured?.schema) return { text: answer, validateResult: () => {} };
          // A model the Host was given for a test is held to the same check Prologue makes of a configured one.
          let checked: { value: unknown } | undefined;
          try { checked = checkPrologueLocalStructure(answer, structured.schema, structured.accepts); } catch { checked = undefined; }
          return { text: answer, validateResult: () => {}, ...pluginModelValue(structured, checked?.value) };
        }
        const generate = configured(dispatch.selection, team);
        if (!generate) throw textModelRequired();
        let result;
        try { result = await generate(text, options); }
        catch (error) {
          const source = error instanceof Error ? error as HostTextGenerationFailure : undefined;
          const failure = error instanceof ActionError ? error : pluginModelErrors.model_failed(source?.message ?? "模型请求失败，请重试");
          if (source?.execution) Object.defineProperty(failure, "execution", { value: structuredClone(source.execution), configurable: true });
          if (source?.validateResult) Object.defineProperty(failure, "validateResult", { value: source.validateResult, configurable: true });
          throw failure;
        }
        if (team) {
          signal.throwIfAborted();
          for (const record of promptUses) record();
          if (teamReceipt) observe?.(teamReceipt);
        }
        const input = reportedTokenTotal(result.usage, "input"), output = reportedTokenTotal(result.usage, "output");
        const stopMeta = result.kept === "truncated"
          ? { stop_reason: "max_tokens" as const, truncated: true as const }
          : result.kept === "cancelled"
            ? { stop_reason: "cancelled" as const }
            : { stop_reason: "end_turn" as const };
        return { text: result.value, ...stopMeta, ...pluginModelValue(structured, result.structured), execution: structuredClone({ run_ref: result.run_ref, state: result.state, configuredModel: result.configuredModel, reportedModels: result.reportedModels, usage: result.usage }), validateResult: result.validateResult, ...(input !== undefined && output !== undefined ? { usage: { input_tokens: input, output_tokens: output } } : {}) };
      }));
    },
  };
}

/** The text a call sends: the registered instruction as the person left it, then the call's data; and the same for system. */
function resolved(home: string, owner: string, primary: InstructionPrompt, data: string, system: InstructionPrompt | undefined, locale: string,
  deferUse?: (record: () => void) => void) {
  try {
    return { text: composeInstructedPrompt(declaredInstructionBody(home, primary, owner, locale, deferUse), data),
      system: system && declaredInstructionBody(home, system, owner, locale, deferUse) };
  } catch (error) {
    if (error instanceof ActionError && ["agent_definitions.not_found", "agent_definitions.invalid"].includes(error.code)) throw pluginModelErrors.model_instruction_refused(`${error.message}：在 PluginDefinition.instructions 里登记这段指令`);
    throw error;
  }
}

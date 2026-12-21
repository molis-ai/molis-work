import { createHash } from "node:crypto";
import { AGENT_MCP_DESTINATION_ID, JUDGMENT_RULE_AUTHORING_SUBJECTS,
  type JudgmentRuleAuthoringCatalog, type JudgmentRuleAuthoringOption } from "@molis-ai/molis-work-contracts/modules/functions";
import { subjectOfferChoices } from "@molis-ai/molis-work-kernel";
import type { ActionProvider, ActionView, ActionSceneView } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { hasHostUiText } from "./ui-text-provider.js";
import { say, UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";

const resolveSceneText = (owner: string, ref: TextRef | undefined, fallback: string): string => {
  if (!ref || !hasHostUiText()) return fallback;
  const text = say.text("literal" in ref ? ref : { ...ref, owner });
  return text && text !== UI_TEXT_UNAVAILABLE ? text : fallback;
};

/** The authoring catalog names a plugin by its plugin id; `provider_id` is the registration (an installation id for a plugin that is not bundled). */
const pluginIdOf = (provider: ActionProvider): string => provider.plugin_id ?? provider.provider_id;

export function liveHostJudgmentRuleAuthoringCatalog(directory: readonly ActionView[] = [], scenes: readonly ActionSceneView[] = []): JudgmentRuleAuthoringCatalog {
  const agentActions: JudgmentRuleAuthoringOption[] = directory.filter(view => view.action.audiences.some(audience => audience === "agent" || audience === "mcp")).map(view => {
    const action_ref = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
    return { option_id: "action." + createHash("sha256").update(JSON.stringify(action_ref)).digest("hex").slice(0, 56),
      action_ref, destination_id: AGENT_MCP_DESTINATION_ID, title: view.action.title, hint: view.action.description,
      effect: view.action.effect, source: view.provider.kind === "system" ? "system" : "plugin",
      plugin_id: pluginIdOf(view.provider), plugin_title: view.provider.title, subject_kinds: view.action.subject_kinds,
      clickable: true, availability: view.availability };
  });
  const choices = subjectOfferChoices(directory);
  const views = new Map(directory.map(view => [JSON.stringify([view.provider.provider_id, view.capability_id]), view]));
  const kinds = [...new Set([...choices.flatMap(choice => choice.subject_kinds), ...scenes.flatMap(scene => scene.definition.subject_kinds), ...agentActions.flatMap(action => action.subject_kinds)])];
  const options: JudgmentRuleAuthoringOption[] = [];
  const destinations = scenes.map(({ definition, provider, availability }) => {
    const properties = definition.result_schema.properties as Record<string, { items?: { enum?: unknown } }> | undefined;
    const values = properties?.suggested_behavior_ids?.items?.enum;
    const supported = definition.result_type === "molis.behavior-recommendation.v1"
      && (definition.recommendation_source === "subject-offers" || Array.isArray(values) && values.every(value => typeof value === "string"));
    const available = !supported ? { available: false as const, code: "actions.scene_incompatible", reason: "Incompatible recommendation scene", text_key: "workbench.capabilities.input-output-incompatible" } : availability;
    const offered = definition.recommendation_source === "subject-offers"
      ? choices.filter(choice => !definition.subject_kinds.length || choice.subject_kinds.some(kind => definition.subject_kinds.includes(kind))) : [];
    const ids = definition.recommendation_source === "subject-offers" ? offered.map(choice => choice.key) : supported ? values as string[] : [];
    // The offered action's own effect; when it is not in the directory (the choice is then unavailable) nothing is guessed.
    const effectOf = (choice: (typeof offered)[number]) => directory.find(action => action.capability_id === choice.action.capability_id && action.provider.provider_id === choice.action.provider_id)?.action.effect;
    for (const choice of offered) options.push({ option_id: choice.key, title: choice.title, destination_id: definition.scene_id, scene_version: definition.version, provider_id: provider.provider_id,
      hint: choice.availability.available ? choice.provider_title : choice.availability.reason,
      ...(effectOf(choice) ? { effect: effectOf(choice) } : {}),
      // The choice's source is a view of this same directory snapshot, and that view's provider says which plugin owns the offer.
      source: "plugin", plugin_id: pluginIdOf(views.get(JSON.stringify([choice.source.provider_id, choice.source.capability_id]))!.provider), plugin_title: choice.provider_title,
      subject_kinds: choice.subject_kinds, clickable: true, availability: choice.availability });
    if (!offered.length && definition.recommendation_source !== "subject-offers") for (const key of ids) {
      const title = resolveSceneText(pluginIdOf(provider), definition.recommendation_label_texts?.[key], definition.recommendation_labels?.[key] ?? key);
      options.push({ option_id: key, title, destination_id: definition.scene_id, scene_version: definition.version, provider_id: provider.provider_id,
        hint: definition.description, effect: "read", source: provider.kind === "system" ? "system" : "plugin", plugin_id: pluginIdOf(provider),
        plugin_title: provider.title, subject_kinds: definition.subject_kinds, clickable: true, availability: available });
    }
    return { destination_id: definition.scene_id, scene_version: definition.version, provider_id: provider.provider_id, plugin_title: provider.title,
      kind: "event" as const, title: resolveSceneText(pluginIdOf(provider), definition.title_text, definition.title), when: definition.trigger, effect: definition.description,
      configure_at: readWorkbenchText("workbench.client-render.results-suggest-page-actions-turn-on-in-project"), subject_kinds: definition.subject_kinds.length ? definition.subject_kinds : [...new Set(offered.flatMap(choice => choice.subject_kinds))],
      option_ids: ids, availability: available };
  });
  // A plugin's kind reads as the title its search source declares for it (M9); the platform names only its own kinds.
  const declaredTitles = new Map(directory.flatMap(view => (view.action.search_source?.kinds ?? []).map(kind => [kind.kind, kind.title] as const)));
  return {
    subjects: [...JUDGMENT_RULE_AUTHORING_SUBJECTS, ...kinds.filter(kind => !JUDGMENT_RULE_AUTHORING_SUBJECTS.some(subject => subject.subject_kind === kind))
      .map(subject_kind => ({ subject_kind, title: declaredTitles.get(subject_kind) ?? subject_kind }))],
    destinations: [...destinations, { destination_id: AGENT_MCP_DESTINATION_ID, kind: "mcp", title: "Agent", when: readWorkbenchText("workbench.client-render.authorized-agents-returns-judgment-recommended-capabil"),
      configure_at: readWorkbenchText("workbench.capabilities.built-agent-characters-can-select"), effect: readWorkbenchText("workbench.client-render.recommend-capability-each-result-return-judgment-alone-recommend"), subject_kinds: [], option_ids: agentActions.map(action => action.option_id) }],
    options: [...options, ...agentActions],
  };
}

import { createHash } from "node:crypto";
import { AGENT_MCP_DESTINATION_ID, JUDGMENT_RULE_AUTHORING_SUBJECTS,
  type JudgmentRuleAuthoringCatalog, type JudgmentRuleAuthoringOption } from "@molis-ai/molis-work-contracts/modules/functions";
import { subjectOfferChoices, type RegisteredJudgmentUses } from "@molis-ai/molis-work-kernel";
import { judgmentUseOwner } from "./judgment-uses.js";
import { judgmentSlotUse, type ActionProvider, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionProviderReaders, manifestWordResolver, workbenchPlatformText } from "./ui-text-provider.js";
import { providerTextOwner, resolveManifestText, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";

/** The authoring catalog names a plugin by its plugin id; `provider_id` is the registration (an installation id for a plugin that is not bundled). */
const pluginIdOf = (provider: ActionProvider): string => provider.plugin_id ?? provider.provider_id;

/** The uses a caller may write a rule for: those whose owner lists its slots to them. */
export function liveHostJudgmentRuleAuthoringCatalog(directory: readonly ActionView[] = [], registered: readonly RegisteredJudgmentUses[] = [], homeDirectory?: string): JudgmentRuleAuthoringCatalog {
  // A plugin's words are in its own package, the platform's in the Workbench's.
  const readers = actionProviderReaders(() => undefined, undefined, homeDirectory);
  const wordOf = (provider: ActionProvider, original: string, ref: TextRef | undefined): string => {
    const reader = provider.kind === "system" ? workbenchPlatformText : readers(pluginIdOf(provider));
    return resolveManifestText(provider.kind === "system" ? WORKBENCH_TEXT_OWNER : reader?.textOwner ?? providerTextOwner(provider), original, ref, manifestWordResolver(reader));
  };
  const listing = new Map(directory.flatMap(view => { const use = judgmentSlotUse(view, "slots"); return use === undefined ? [] : [[JSON.stringify([view.provider.provider_id, use]), view.availability] as const]; }));
  const uses = registered.flatMap(({ provider, uses: declared }) => declared.flatMap(use => {
    const availability = listing.get(JSON.stringify([provider.provider_id, use.use_id]));
    return availability ? [{ use, provider, availability }] : [];
  }));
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
  const kinds = [...new Set([...choices.flatMap(choice => choice.subject_kinds), ...uses.flatMap(({ use }) => use.subject_kinds), ...agentActions.flatMap(action => action.subject_kinds)])];
  const options: JudgmentRuleAuthoringOption[] = [];
  const destinations = uses.map(({ use, provider, availability }) => {
    const offered = use.option_source === "subject-offers"
      ? choices.filter(choice => !use.subject_kinds.length || choice.subject_kinds.some(kind => use.subject_kinds.includes(kind))) : [];
    // The offered action's own effect; when it is not in the directory (the choice is then unavailable) nothing is guessed.
    const effectOf = (choice: (typeof offered)[number]) => directory.find(action => action.capability_id === choice.action.capability_id && action.provider.provider_id === choice.action.provider_id)?.action.effect;
    for (const choice of offered) options.push({ option_id: choice.key, title: choice.title, destination_id: use.use_id, provider_id: provider.provider_id,
      hint: choice.availability.available ? choice.provider_title : choice.availability.reason,
      ...(effectOf(choice) ? { effect: effectOf(choice) } : {}),
      // The choice's source is a view of this same directory snapshot, and that view's provider says which plugin owns the offer.
      source: "plugin", plugin_id: pluginIdOf(views.get(JSON.stringify([choice.source.provider_id, choice.source.capability_id]))!.provider), plugin_title: choice.provider_title,
      subject_kinds: choice.subject_kinds, clickable: true, availability: choice.availability });
    for (const option of use.options ?? []) options.push({ option_id: option.key, title: wordOf(provider, option.title, option.title_text), destination_id: use.use_id, provider_id: provider.provider_id,
      hint: use.description, effect: "read", source: provider.kind === "system" ? "system" : "plugin", plugin_id: pluginIdOf(provider),
      plugin_title: provider.title, subject_kinds: use.subject_kinds, clickable: true, availability });
    return { destination_id: use.use_id, provider_id: provider.provider_id, owner: judgmentUseOwner(provider), plugin_title: provider.title,
      kind: "event" as const, title: wordOf(provider, use.title, use.title_text), when: use.trigger, effect: use.description,
      configure_at: readWorkbenchText("workbench.client-render.results-suggest-page-actions-turn-on-in-project"), subject_kinds: use.subject_kinds.length ? use.subject_kinds : [...new Set(offered.flatMap(choice => choice.subject_kinds))],
      option_ids: use.option_source === "subject-offers" ? offered.map(choice => choice.key) : (use.options ?? []).map(option => option.key), availability };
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

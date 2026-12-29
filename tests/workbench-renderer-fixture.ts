import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { frozenGoalsStage, goalParts, goalsFirstPaint } from "./fixtures/goals-stage.js";
import { withGoalLocale } from "./goals-page-mount.js";
import { goalStagePresentation } from "@molis-ai/molis-work-plugin-goals";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { createLocalHostWorkbenchRenderer, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { currentLocale, pluginPackageText, type buildMolisWorkWebView } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";
import { buildFeedReaderUiModel, buildFeedStageUiModel } from "../plugins/native/feed/dist/browser/stage-ui.js";
import { renderFeedWorkbench, renderPersistedFeedItemDetail as drawItem } from "../plugins/native/feed/dist/browser/workbench.js";
import { feedManifest, feedSourcePresentationId, type FeedReaderData, type FeedItemRecord, type FeedSnapshot, type FeedStageData } from "@molis-ai/molis-work-plugin-feed";
import { gmailIntegrationManifest, gmailSourcePresentation, rssSourcePresentation } from "@molis-ai/molis-work-integration-catalog";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
export { countGoalDecisions } from "@molis-ai/molis-work-plugin-goals";
export type MolisWorkWebView = ReturnType<typeof buildMolisWorkWebView>;
export type { WebSettingsProject, WebInstallationDiagnostics, MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";

export { type GoalPresentationState as WebGoalStatus, GOALS_PRESENTATION_STATES as WEB_GOAL_STATUSES, type GoalsInputBinding as WebInputBinding, type GoalsDecisionEvent as WebEventRecord, type GoalsDocumentView as WebGoalView } from "@molis-ai/molis-work-plugin-goals";
export type { WebProjectNavigation } from "@molis-ai/molis-work-app-workbench";
export type { WebSettingsSection } from "@molis-ai/molis-work-app-workbench/testing";
export { GOAL_TREE_STATUS_ORDER, sortGoalTreeItems } from "@molis-ai/molis-work-plugin-goals";
export {
  activeOutgoingDependsOn, goalWorkSatisfied, displayedPassedCriterionIds, isBlockedWorkStatus,
  firstBlockedDescendant, unsatisfiedOutgoingDependencies, goalTreeReferenceLabel, goalTreeReferenceLabels,
} from "@molis-ai/molis-work-plugin-goals";
export type { GoalDocumentCollection } from "@molis-ai/molis-work-plugin-goals";
import { creatableKinds } from "@molis-ai/molis-work-ui-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { renderStagePage, stageContributionId, HOST_FRAMED_SURFACES } from "@molis-ai/molis-work-app-workbench";
import { pluginDirectoryFor, pluginOnDemandStylesheet } from "@molis-ai/molis-work-app-workbench/testing";
export type { MolisWorkOnboardingRenderOptions } from "@molis-ai/molis-work-app-workbench";

// The platform's words, as the Host installs them when it starts: pages say stable keys (`t`) as well as `L`.
installHostUiText();
const renderer = createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts);
export const { renderMolisWorkProjectIndex, renderMolisWorkSettings, renderMolisWorkOnboarding, renderMolisWorkProjectSettingsHub, renderMolisWorkProjectSettings, renderMolisWorkProjectGuidanceSettings, renderMolisWorkWorkbenchStylesheet, renderMolisWorkPluginBaseStylesheet, renderMolisWorkArrivalStylesheet, renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchClientScript } = renderer;

/** Legacy test fixtures supply facts directly; only the owners convert these into UI models or HTML. */
type FixtureGoalListItem = { goal: { goal_id: string; title: string } };
export function ownerStageFacts(view: MolisWorkWebView & Partial<{ goals: readonly FixtureGoalListItem[]; archived_goals: readonly FixtureGoalListItem[]; trashed_goals: readonly FixtureGoalListItem[] }> & { feed?: FeedSnapshot; feed_source_catalog?: FeedStageData["source_catalog"]; feed_connector_auth?: FeedStageData["connector_auth"] }): MolisWorkWebView {
  const facts = view.feed ?? { sources: [], feed_items: [], attention_entries: [], runs: [], out_rules: [] };
  const { attention_entries, feed_items, ...snapshot } = facts;
  const gmail = gmailIntegrationManifest.integrations[0];
  const source_catalog = [...view.feed_source_catalog ?? [], { id: gmail.integration_id, name: "Gmail", presentation: gmail.presentation }];
  const feed: FeedStageData = { snapshot: { ...snapshot, items: feed_items, next_cursor: null, run_cursors: {}, set_aside: {}, missing: {}, facets: feed_items.map(item => ({ source_id: item.source_id ?? "", label: item.source_label, count: 1, ignored: item.disposition === "archived" ? 1 : 0 })) }, attention_entries, source_catalog,
    connector_auth: view.feed_connector_auth ?? { github: { bound: false }, gmail: { bound: false } }, rule_authoring_here: true,
    source_messages: Object.fromEntries(facts.sources.map(source => [source.source_id, facts.feed_items.filter(item => item.source_id === source.source_id).slice(0, 3).map(item => item.title)])),
    source_presentations: Object.fromEntries(facts.sources.flatMap(source => {
      const id = feedSourcePresentationId(source, source_catalog);
      return id ? [[source.source_id, id === "rss-http" ? rssSourcePresentation({ cursor: source.cursor }) : gmailSourcePresentation()]] : [];
    })) };
  const subjects = attention_entries.map(entry => {
    const record = entry.subject_type === "feed_item" ? facts.feed_items.find(item => item.item_id === entry.subject_id)
      : entry.subject_type === "source_fault" ? facts.sources.find(source => source.source_id === entry.subject_id)
      : [...(view.goals ?? []), ...(view.archived_goals ?? []), ...(view.trashed_goals ?? [])].find(goal => goal.goal.goal_id === entry.subject_id)?.goal;
    return { entry_key: attentionEntryKey(entry), title: record ? "title" in record ? record.title : record.name : null,
      source_label: record && "source_label" in record ? record.source_label || record.source_kind : record && "name" in record ? record.name : null };
  });
  return { ...view, stage_data: { [feedManifest.plugin_uuid]: feed, [builtinPluginUuid("inbox")]: { entries: attention_entries, subjects, judgments: attention_entries.flatMap(entry => entry.next_judgment ? [entry.next_judgment] : []) }, ...view.stage_data } };
}

export function renderPersistedFeedItemDetail(item: FeedItemRecord, routePrefix = "") {
  return runWithLocale(currentLocale(), () => runWithRegisteredText(pluginPackageText(feedManifest)!, () => {
    return drawItem(buildFeedReaderUiModel({ data: { item, materials: { items: item.materials, next_cursor: null }, inbox_active: false, promote_available: true, attachments: [] },
      object: { id: item.item_id, surface: "persisted-detail" } }, routePrefix));
  }));
}

function drawFeedStage(data: FeedStageData, prefix: string, draw: typeof renderFeedWorkbench) {
  return runWithLocale(currentLocale(), () => runWithRegisteredText(pluginPackageText(feedManifest)!, () =>
    draw(buildFeedStageUiModel({ data }, prefix))));
}

export function feedFixture(view: MolisWorkWebView) {
  return drawFeedStage(ownerStageFacts(view).stage_data?.[feedManifest.plugin_uuid] as FeedStageData, view.route_prefix ?? "", renderFeedWorkbench);
}

export async function readFeedFrame(reply: Response, prefix: string, draw = renderFeedWorkbench) {
  if (!reply.ok) throw new Error(`Feed request failed (${reply.status})`);
  const { page } = await reply.json() as { page: { data: FeedStageData } | { data: FeedReaderData; object: { id: string; surface: string } } };
  return "object" in page ? runWithLocale(currentLocale(), () => runWithRegisteredText(pluginPackageText(feedManifest)!, () =>
    drawItem(buildFeedReaderUiModel(page, prefix)))) : drawFeedStage(page.data, prefix, draw);
}

/** Unminified source rules for selector tests. plugin-styles checks the actual sheets shipped in the frames. */
export const renderMolisWorkWorkbenchWithPluginStylesheets = (): string => renderMolisWorkWorkbenchStylesheet()
  + PAGE_REGISTRATIONS.map(({ workbench }) => workbench.stylesheet ?? "").join("")
  + HOST_FRAMED_SURFACES.map((entry) => pluginOnDemandStylesheet(entry.manifest.plugin_uuid) ?? "").join("");

/** A renderer fixture has no live Host. Supply the same per-installation frame inputs for the owners a test enables. */
export function fixtureStages(view: MolisWorkWebView) {
  const plugin_directory = view.plugin_directory ?? pagePluginDirectory();
  if (view.plugin_stage_views) return { ...view, plugin_directory };
  const shown = new Set(view.shown_plugins ?? view.enabled_plugins ?? []);
  const plugin_stages = [...view.plugin_stages ?? []], plugin_stage_surfaces = [...view.plugin_stage_surfaces ?? []];
  const plugin_stage_views: NonNullable<MolisWorkWebView["plugin_stage_views"]> = {};
  let page_stage = view.page_stage;
  for (const { manifest, workbench } of PAGE_REGISTRATIONS) {
    const owner = manifest.plugin_uuid;
    if (!shown.has(owner) || view.unavailable_plugin_stages?.some(stage => stage.surface === owner)) continue;
    const title = plugin_directory.find(item => item.plugin_id === owner)?.name;
    const contribution = workbench.contributions.find(item => item.descriptor.contribution_id === stageContributionId(manifest));
    if (!contribution || !title) continue;
    const projection = (view.route_prefix ?? "") + "/plugins/" + owner + "?frame=workbench";
    const stage = renderStagePage(manifest, contribution, { ...view, projection, title, rendered: plugin_stage_surfaces });
    Object.assign(plugin_stage_views, { ["project:" + owner]: { ...contribution, projection } });
    plugin_stage_surfaces.push(...stage.surfaces);
    if (stage.html) plugin_stages.push(stage.html);
    page_stage ??= stage.page;
  }
  return { ...view, plugin_directory, plugin_stages, plugin_stage_surfaces, plugin_stage_views, page_stage };
}

/** Existing fixtures supply the owner-read collection; production obtains it through the declared stage action. */
export function renderMolisWorkWeb(view: MolisWorkWebView, goalId?: string, archive = false, trash = false, token = "", cli: Record<string, boolean> = {}): string {
  view = ownerStageFacts(view);
  const selection = trash ? "trash" : archive ? "archive" : "current";
  const facts = view as Parameters<typeof ownerStageFacts>[0] & { active_goal_id?: string };
  const visible = (trash ? facts.trashed_goals : archive ? facts.archived_goals : facts.goals) ?? [];
  const item = visible.find(candidate => candidate.goal.goal_id === (goalId ?? (archive || trash ? visible[0]?.goal.goal_id : facts.active_goal_id)));
  const presentation = withGoalLocale(currentLocale(), () => goalStagePresentation(item, selection, goalId));
  return renderer.renderMolisWorkWeb(fixtureStages({ ...view, page_owner: builtinPluginUuid("goals"), cli_availability: cli,
    stage_request: { ...view.stage_request, [builtinPluginUuid("goals")]: { collection: selection, ...(goalId ? { goal_id: goalId } : {}) } },
    stage_data: { ...view.stage_data, [builtinPluginUuid("goals")]: { collection: view, selection, selected: null, presentation_states: [], presentation } },
  }), token);
}

export function goalFixture(view: MolisWorkWebView, goalId?: string, archive = false, trash = false) {
  const page = frozenGoalsStage(view, trash ? "trash" : archive ? "archive" : "current", goalId);
  return goalsFirstPaint(page, view.project?.project_id ?? "", view.project?.display_name ?? "", currentLocale()).html;
}

function collectionParts(view: MolisWorkWebView, goalId: string | undefined, selection: "current" | "archive" | "trash") {
  const page = {
    ...frozenGoalsStage(view, selection, goalId),
    context: { demo: view.demo === true, creatable_kinds: creatableKinds(view.shown_plugins ?? [], pluginDirectoryFor(view.plugin_directory ?? pagePluginDirectory())) },
  };
  return goalParts(page, view.project?.project_id ?? "", view.project?.display_name ?? "", currentLocale());
}
export const renderMolisWorkRefreshFragment = (view: MolisWorkWebView, goalId?: string, archive = false, trash = false) =>
  collectionParts(view, goalId, trash ? "trash" : archive ? "archive" : "current").refresh();
export const renderGoalDocumentFragment = (view: MolisWorkWebView, goalId: string, collection: "current" | "archive" | "trash" = "current") =>
  collectionParts(view, goalId, collection).document();
export const renderMolisWorkMomentumFragment = (view: MolisWorkWebView, goalId: string, collection: "current" | "archive" = "current") =>
  collectionParts(view, goalId, collection).momentum();

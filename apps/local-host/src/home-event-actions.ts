import { isDeepStrictEqual } from "node:util";
import { ActionError, bindActionHandler, assertWorkEventWindow, withinWorkEventWindow, ACTION_REFERENCE_SCHEMA, WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, WORK_EVENT_WINDOW_SCHEMA, WORK_EVENT_SCHEMA, WORK_EVENT_SOURCE_SCHEMA, OPEN_TARGET_SCHEMA,
  type ActionCallContext, type ActionDefinition, type InferActionInput, type ActionHandlerBinding, type ActionReference, type ActionView, type WorkEventView, type WorkEventWindow, type OpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import { gatherWorkEvents, type WorkEventSliceReader } from "@molis-ai/molis-work-service-mainline";
import { refusalFromAvailability } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostLog } from "./host-log.js";
import { localizeWebErrorMessage } from "./ui-error-words.js";
import { matchingActions, type HostActionClient } from "./local-host-project-line.js";

export type { WorkEventView } from "@molis-ai/molis-work-contracts/platform/actions";
export interface HomeEventView extends WorkEventView { recent: boolean }
export interface HomeEventsResult { events: HomeEventView[]; issues: string[] }
const openEventInput = { type: "object", properties: { window: WORK_EVENT_WINDOW_SCHEMA, source: ACTION_REFERENCE_SCHEMA, event_id: { type: "string", minLength: 1 }, target: OPEN_TARGET_SCHEMA }, required: ["window", "source", "event_id", "target"] } as const;
export type HomeEventOpenInput = InferActionInput<typeof openEventInput>;
const metadata = { scope: "project" as const, scheduling: "concurrent" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, permissions: ["home:read"], subject_kinds: [] };
const eventSchema = { ...WORK_EVENT_SCHEMA, properties: { ...WORK_EVENT_SCHEMA.properties, id: { type: "string" }, recent: { type: "boolean" }, source: ACTION_REFERENCE_SCHEMA, origin: WORK_EVENT_SOURCE_SCHEMA, suggested_behavior_ids: { type: "array", items: { type: "string" } } }, required: [...WORK_EVENT_SCHEMA.required, "id", "recent", "source", "origin", "suggested_behavior_ids"] };
export const homeEventActions: {
  events: ActionDefinition<InferActionInput<typeof WORK_EVENT_WINDOW_SCHEMA>, HomeEventsResult>;
  openEvent: ActionDefinition<HomeEventOpenInput, { target: OpenTarget }>;
} = {
  events: { capability_id: "home.events.read", operation: "query", action: { ...metadata, title: "首页事项", description: "Read events in the current window from authorized plugins. Preserve each provider and object identity.", kind: "query", effect: "read", input_schema: WORK_EVENT_WINDOW_SCHEMA,
    output_schema: { type: "object", properties: { events: { type: "array", items: eventSchema }, issues: { type: "array", items: { type: "string" } } }, required: ["events", "issues"] } } },
  openEvent: { capability_id: "home.events.open", operation: "query", action: { ...metadata, title: "打开首页事项", description: "Reread the source provider and verify the displayed target. Return the current object or group for the interface to open. Leave business data unchanged.", kind: "query", effect: "read",
    input_schema: openEventInput,
    output_schema: { type: "object", properties: { target: OPEN_TARGET_SCHEMA }, required: ["target"] } } },
};
/** Home and the project chooser share the same recent/history window. */
export function homeEventWindow(now: Date): WorkEventWindow {
  const day = 24 * 60 * 60 * 1000;
  return { from: new Date(now.getTime() - 14 * day).toISOString(), to: new Date(now.getTime() + 7 * day).toISOString(), now: now.toISOString() };
}
const same = (a: ActionReference, b: ActionReference) => a.capability_id === b.capability_id && a.provider_id === b.provider_id;
/** The browser selects one installation on a slice refresh and retains ownership of each displayed answer. */
export interface RecentDisplayRead {
  select(view: ActionView): boolean;
  slice: WorkEventSliceReader;
  issue(view: ActionView, message: string): void;
}
/** `projectPlugins` asks whether the project reaches a provider's plugin: absent (old callers and tests) keeps the previous rule, turning off only `plugin_disabled`. */
export function createHomeEventReader(client: HostActionClient, recommendations?: ActionReference, projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>, recentOnly: boolean | RecentDisplayRead = false) {
  const isSource = ({ action }: Pick<ActionView, "action">) => action.input_type === WORK_EVENTS_INPUT_TYPE && action.output_type === WORK_EVENTS_OUTPUT_TYPE;
  const collect = async (caller: ActionCallContext, window: WorkEventWindow, pinned?: ActionReference): Promise<HomeEventsResult> => {
    assertWorkEventWindow(window);
    const directory = await matchingActions(client, caller, definition => isSource(definition)
      || !pinned && !!recommendations && definition.capability_id === recommendations.capability_id);
    const display = typeof recentOnly === "object" ? recentOnly : undefined;
    const sources = directory.filter(view => isSource(view) && (!recentOnly || !!view.action.recent_event_kinds?.length)
      && (!display || display.select(view)) && (!pinned || same(pinned, { ...view, provider_id: view.provider.provider_id })));
    if (pinned && sources.length !== 1) throw new ActionError("actions.event_source_changed", "Original home event source unavailable", { text_key: "workbench.home.error.source-changed" });
    const events: HomeEventView[] = [], issues: string[] = [];
    // A source that failed while reading is not reported again as withdrawn: the same reference is one line, by its exact identity.
    const issue = (view: ActionView, message: string) => { issues.push(message); display?.issue(view, message); };
    const reported = new Set<string>(), sourceKey = (source: ActionView) => JSON.stringify([source.provider.provider_id, source.capability_id]);
    // The exposure judgement is only needed for a source that cannot answer; when it is needed and the read fails, the person sees
    // that code (not a plugin silently turned off). A read with no such source never asks for it.
    let reaches: ((pluginId: string) => boolean | undefined) | undefined, judgedFailed = false;
    const reachesOf = async (pluginId: string): Promise<boolean | undefined> => {
      if (!reaches && !judgedFailed && projectPlugins && caller.project_id) {
        try { reaches = await projectPlugins(caller.project_id); }
        catch (error) {
          if (!(error instanceof ActionError && error.code === "host.catalog_unavailable")) throw error;
          judgedFailed = true;
          issues.push(uiText.text("workbench.home-event-actions.catalog-unavailable") + uiText.text("common.punctuation.in-parens", { value: "host.catalog_unavailable" }));
        }
      }
      return reaches?.(pluginId);
    };
    // The registrants are asked by the mainline service's one gatherer (specs/work-line §5): once each, in parallel, each bounded.
    for (const { view: source, events: said, failure } of await gatherWorkEvents(caller, client, window, sources, display?.slice)) {
      if (!source.availability.available) {
        const refusal = refusalFromAvailability(source.availability);
        if (pinned) throw refusal;
        // A source behind a plugin this project reaches that cannot answer (turned off, or refused by policy) is shown; one it does
        // not reach is not installed here and has nothing to report. Without the judgement, the old rule still turns off silently.
        const pluginId = source.provider.plugin_id;
        // Main already showed every unavailable source but `plugin_disabled`; the judgement only decides that ambiguous code.
        const judged = projectPlugins && caller.project_id && pluginId !== undefined ? await reachesOf(pluginId) : undefined;
        if (refusal.code !== "actions.plugin_disabled" || judged === true) {
          issue(source, uiText.text("common.punctuation.label-value", { label: source.action.title, value: localizeWebErrorMessage(refusal, "common.error.unavailable") }));
          reported.add(sourceKey(source));
        }
      } else if (failure?.kind === "failed") {
        if (pinned) throw failure.error;
        issue(source, uiText.text("common.punctuation.label-value", { label: source.action.title,
          value: failure.error instanceof ActionError ? localizeWebErrorMessage(failure.error, "common.error.unavailable") : uiText.text("workbench.home-event-actions.could-not-read-items") }));
        reported.add(sourceKey(source));
      } else events.push(...(said ?? []).map(event => ({ ...event, recent: !!event.event_kind && source.action.recent_event_kinds?.includes(event.event_kind) === true
        && withinWorkEventWindow(event.occurred_at, window) && Date.parse(event.occurred_at) <= Date.parse(window.now), suggested_behavior_ids: [] })));
    }
    if (!pinned && recommendations && directory.some(view => view.capability_id === recommendations.capability_id && view.availability.available)) {
      try {
        const result = await client.invoke(caller, recommendations, {}) as { judgments: Array<{ subject: { kind: string; id: string }; suggested_behavior_ids: string[] }> };
        const bySubject = new Map(result.judgments.map(record => [JSON.stringify([record.subject.kind, record.subject.id]), record.suggested_behavior_ids]));
        for (const event of events) event.suggested_behavior_ids = bySubject.get(JSON.stringify([event.subject.kind, event.subject.id])) ?? [];
      } catch (error) {
        // Recommendations are optional: a failed judgment never hides the original event. It leaves its code, not its content.
        hostLog.warn("home", "recommendations_failed", error, { capability: `${recommendations.capability_id}` });
      }
    }
    const current = await matchingActions(client, caller, isSource);
    // Only sources that were read can have been withdrawn during the read; ones unavailable from the start were handled above.
    const withdrawn = sources.filter(source => source.availability.available && !current.some(view => view.capability_id === source.capability_id && view.provider.provider_id === source.provider.provider_id && view.availability.available));
    if (pinned && withdrawn.length) throw new ActionError("actions.event_source_changed", "Home event source withdrawn during read", { text_key: "workbench.home.error.source-changed" });
    for (const source of withdrawn) if (!reported.has(sourceKey(source))) {
      issue(source, uiText.text("common.punctuation.label-value", { label: source.action.title, value: uiText.text("workbench.home-event-actions.source-unavailable") }));
    }
    return { events: events.filter(event => !withdrawn.some(source => same(event.source, { ...source, provider_id: source.provider.provider_id }))), issues };
  };
  return collect;
}
export function createHomeEventHandlers(client: HostActionClient, recommendations: ActionReference, projectPlugins?: (projectId: string) => Promise<(pluginId: string) => boolean | undefined>): ActionHandlerBinding[] {
  const collect = createHomeEventReader(client, recommendations, projectPlugins);
  const isSource = ({ action }: Pick<ActionView, "action">) => action.input_type === WORK_EVENTS_INPUT_TYPE && action.output_type === WORK_EVENTS_OUTPUT_TYPE;
  return [
    bindActionHandler(homeEventActions.events, (input, caller) => collect(caller, input)),
    bindActionHandler(homeEventActions.openEvent, async (input, caller) => {
      const event = (await collect(caller, input.window, input.source)).events.find(event => event.event_id === input.event_id);
      if (!event?.open || !isDeepStrictEqual(event.open, input.target)) throw new ActionError("actions.event_changed", "Home event or open target changed", { text_key: "workbench.home.error.item-changed" });
      await caller.validate_authority?.(input.source);
      if (!(await matchingActions(client, caller, isSource)).some(view => same(input.source, { ...view, provider_id: view.provider.provider_id }) && view.availability.available)) {
        throw new ActionError("actions.event_source_changed", "Original home event source unavailable", { text_key: "workbench.home.error.source-changed" });
      }
      return { target: event.open };
    }),
  ];
}

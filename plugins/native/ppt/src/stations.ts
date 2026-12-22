import type { ActionReference, ActionView, WorkflowContentRole, WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { actionReferenceOf, readPages } from "@molis-ai/molis-work-plugin-sdk";
import { PPT_PLUGIN_ID, type OutlineDocument } from "./contract.js";

/** Another plugin's content station: what it lists, and the one thing asked of it here. */
export interface ContentStation {
  readonly id: string;
  readonly provider_id: string;
  readonly list: ActionView;
  readonly asked: ActionView;
}

/** The stations in this space that serve a role and that the caller can use, found by what they declare. */
export async function contentStations(directory: PluginActionDirectory, role: WorkflowContentRole): Promise<ContentStation[]> {
  const found = new Map<string, { id: string; list?: ActionView; asked?: ActionView }>();
  for (const view of await directory.discover()) {
    const station = view.action.workflow_content;
    if (!station || !view.availability.available || view.provider.plugin_id === PPT_PLUGIN_ID || station.role !== "list" && station.role !== role) continue;
    const key = JSON.stringify([view.provider.provider_id, station.id]);
    found.set(key, { id: station.id, ...found.get(key), [station.role === "list" ? "list" : "asked"]: view });
  }
  return [...found.values()].flatMap(({ id, list, asked }) => list && asked ? [{ id, provider_id: asked.provider.provider_id, list, asked }] : [])
    .sort((left, right) => left.id.localeCompare(right.id));
}

/** Everything one station lists, each item with the exact action that serves it. */
export async function stationItems(directory: PluginActionDirectory, station: ContentStation, signal: AbortSignal): Promise<OutlineDocument[]> {
  const items: OutlineDocument[] = [];
  for await (const page of readPages(request => directory.invoke<Page<WorkflowStartItem>>(actionReferenceOf(station.list), request), signal)) {
    for (const item of page.items) items.push({ id: item.item_id, title: item.title, updated_at: item.at, page_source: actionReferenceOf(station.asked), provider_title: station.asked.provider.title });
  }
  return items;
}

/** The station a chosen item names, or nothing when it is no longer offered. */
export const stationOf = (stations: readonly ContentStation[], source: ActionReference): ContentStation | undefined =>
  stations.find(({ asked }) => asked.provider.provider_id === source.provider_id && asked.capability_id === source.capability_id);

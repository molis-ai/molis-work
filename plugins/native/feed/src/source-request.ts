import type { PluginConnectorSourceClient, SourceConfiguration, SourceValues } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { feedErrors } from "./contract/feed.js";
import type { FeedSourceRecord } from "./projection.js";
import type { FeedSourceRegistration } from "./action-schema.js";
import { checkedQuery, sameHttpsUrl } from "./source-input.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export function configurationOf(source: FeedSourceRecord): SourceConfiguration {
  const { values, preset_id } = source.config;
  return { integration_id: source.definition_id!, values: values as SourceValues, ...(typeof preset_id === "string" ? { preset_id } : {}) };
}

export async function normalizeRegistration(input: FeedSourceRegistration, connector?: PluginConnectorSourceClient): Promise<{
  kind: string;
  definitionId: string;
  config: Record<string, unknown>;
  matches(config: FeedSourceRecord["config"]): boolean;
  name: string;
  description: string;
}> {
  if (input.kind === "web_query") {
    const query = checkedQuery(input.query);
    return {
      kind: "web_query",
      definitionId: "web-search",
      config: { query },
      matches: c => c.query === query,
      name: input.name?.trim() || (tryUiText("feed.source.web-query-name", { query }) ?? `Web query: ${query}`),
      description: tryUiText("feed.source.web-query-description") ?? "Fixed public web query; searches again on each manual sync.",
    };
  }
  const { integration_id, preset_id } = input;
  const entry = (await connector?.catalog())?.find(item => item.integration_id === integration_id);
  if (!connector || !entry?.setup) throw feedErrors.source_definition_unavailable("Source definition is unavailable", { key: "feed.error.source-unavailable" });
  const { presets, target } = entry.setup;
  const preset = presets?.find(item => item.id === preset_id);
  const original = Object.fromEntries(Object.entries(input.values).map(([key, v]) => [key, v.trim()]));
  if (!preset && "url_field" in target && presets?.some(item => sameHttpsUrl(item.values[target.url_field]!, original[target.url_field]!))) {
    throw feedErrors.source_use_catalog("Source URL matches a catalog preset", { key: "feed.error.source-use-catalog" });
  }
  const { values } = await connector.configure({ integration_id, values: original, ...(preset_id ? { preset_id } : {}) });
  return { kind: entry.service_id, definitionId: integration_id, config: { input: original, values, ...(preset ? { preset_id } : {}) },
    matches: config => config.preset_id === preset_id && (preset !== undefined || Object.entries(values).every(([key, value]) => (config.values as SourceValues)[key] === value)),
    name: input.name?.trim() || preset?.label || entry.title!, description: preset?.limitations?.join(" · ") ?? "" };
}

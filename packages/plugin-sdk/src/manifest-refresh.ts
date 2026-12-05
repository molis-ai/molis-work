import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isRecord } from "./json-value.js";

const MAX_TIMER_MS = 2 ** 31 - 1;
const topics = {
  self: true, home: true, overview: true, search: true, mainline: true, badges: true,
} satisfies Record<Exclude<InvalidateTopic, `view:${string}`>, true>;

type Reader = (value: unknown) => unknown;
const string = (value: unknown) => typeof value === "string" ? value : undefined;
const boolean = (value: unknown) => typeof value === "boolean" ? value : undefined;
/** Author checks and the effective manifest recognize exactly the same topics. */
export function isInvalidateTopic(value: unknown): value is InvalidateTopic {
  return typeof value === "string" && (Object.hasOwn(topics, value) || value.startsWith("view:"));
}

/** Read only the optional refresh controls. Preserve extension fields and share unchanged declarations with the original manifest. */
function fields(value: unknown, readers: Readonly<Record<string, Reader>>): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  let result = value;
  for (const [key, read] of Object.entries(readers)) {
    if (!Object.hasOwn(value, key)) continue;
    const next = read(value[key]);
    if (next === value[key]) continue;
    if (result === value) result = { ...value };
    if (next === undefined) delete result[key];
    else result[key] = next;
  }
  return result;
}

function list(value: unknown, read: Reader): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  let result: unknown[] | undefined;
  for (const [index, entry] of value.entries()) {
    const next = read(entry);
    if (!result && (next !== entry || next === undefined)) result = value.slice(0, index);
    if (result && next !== undefined) result.push(next);
  }
  return result ?? value;
}

const strings = (value: unknown) => list(value, string);

function refresh(value: unknown) {
  return fields(value, {
    interval_ms: interval => typeof interval === "number" && !Number.isNaN(interval) ? Math.min(interval, MAX_TIMER_MS) : undefined,
    revalidate_on_visible: boolean,
    revalidate_on_focus: boolean,
    triggers: strings,
    action: string,
  });
}

function view(value: unknown) {
  return fields(value, { refresh, keep_alive: boolean, deep_link_aliases: strings });
}

function searchKind(value: unknown) {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.title !== "string" || typeof value.surface !== "string") return undefined;
  return fields(value, { glyph: string });
}

function searchSource(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.kinds)) return undefined;
  return fields(value, { refresh, list_action: string, query_action: string, kinds: kinds => list(kinds, searchKind) });
}

function search(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.sources)) return undefined;
  return fields(value, { sources: sources => list(sources, searchSource) });
}

/** Existing view/action/overview requirements have already been checked by parsePluginManifest. */
export function readManifestRefreshFields(manifest: Record<string, unknown>): unknown {
  return fields(manifest, {
    ui: ui => fields(ui, { views: views => list(views, view) }),
    home: home => fields(home, { refresh }),
    overview_projection: overview => fields(overview, { refresh }),
    search,
    mainline: mainline => fields(mainline, { refresh, events_action: string, tasks_action: string }),
    badges: badges => fields(badges, { refresh, query_action: string }),
    actions: actions => list(actions, definition => fields(definition, {
      action: action => fields(action, {
        invalidates: targets => list(targets, target => isInvalidateTopic(target) ? target : undefined),
        search_source: searchSource,
      }),
    })),
  });
}

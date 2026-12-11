import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { isInvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { sanitizePluginFrameStyleFeatures, sanitizeUiRecordRow } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";


type Reader = (value: unknown) => unknown;
const string = (value: unknown) => typeof value === "string" ? value : undefined;
const boolean = (value: unknown) => typeof value === "boolean" ? value : undefined;
const yes = (value: unknown) => value === true ? true : undefined;
/** Author checks and the effective manifest recognize exactly the same topics: the contracts' one recognizer. */
export { isInvalidateTopic };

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
    interval_ms: interval => typeof interval === "number" && Number.isFinite(interval) && interval > 0 ? Math.min(interval, MAX_TIMER_MS) : undefined,
    revalidate_on_visible: boolean,
    revalidate_on_focus: boolean,
    triggers: strings,
    action: string,
  });
}

/** The optional shell-facing view fields (S11): an unusable value is dropped on its own, the view stays. */
function view(value: unknown) {
  return fields(value, { refresh, keep_alive: boolean, deep_link_aliases: strings, record_kinds: strings, embeddable: yes, keys: string });
}

function searchKind(value: unknown) {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.title !== "string" || typeof value.surface !== "string") return undefined;
  return fields(value, { glyph: string });
}

function searchSource(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.kinds)) return undefined;
  return fields(value, { refresh, kinds: kinds => list(kinds, searchKind) });
}

/** Existing view/action/overview requirements have already been checked by parsePluginManifest. */
export function readManifestRefreshFields(manifest: Record<string, unknown>): unknown {
  return fields(manifest, {
    ui: ui => fields(ui, {
      views: views => list(views, view),
      search_row: sanitizeUiRecordRow,
      record_row: sanitizeUiRecordRow,
      style_features: sanitizePluginFrameStyleFeatures,
    }),
    home: home => fields(home, { refresh }),
    overview_projection: overview => fields(overview, { refresh }),
    mainline: mainline => fields(mainline, { refresh }),
    badges: badges => fields(badges, { refresh }),
    actions: actions => list(actions, definition => fields(definition, {
      action: action => fields(action, {
        invalidates: targets => list(targets, target => isInvalidateTopic(target) ? target : undefined),
        search_source: searchSource,
      }),
    })),
  });
}

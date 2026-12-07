import { isInvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { PLUGIN_FRAME_STYLE_FEATURES, type PluginFrameStyleFeature, type UiRecordRowDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";

const MAX_TIMER_MS = 2 ** 31 - 1;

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
    interval_ms: interval => typeof interval === "number" && !Number.isNaN(interval) ? Math.min(interval, MAX_TIMER_MS) : undefined,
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

const VALID_STYLE_FEATURES = new Set<string>(PLUGIN_FRAME_STYLE_FEATURES);
const DATASET_KEY = /^[A-Za-z][A-Za-z0-9]*$/u;
const CONTROL = /[\u0000-\u001f\u007f]/u;

function recordRow(value: unknown): UiRecordRowDeclaration | undefined {
  if (!isRecord(value)) return undefined;
  const selector = typeof value.selector === "string" ? value.selector.trim() : "";
  const id_dataset = typeof value.id_dataset === "string" ? value.id_dataset.trim() : "";
  if (!selector || CONTROL.test(selector) || !DATASET_KEY.test(id_dataset)) return undefined;
  return { selector, id_dataset };
}

function styleFeatures(value: unknown): readonly PluginFrameStyleFeature[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<PluginFrameStyleFeature>();
  for (const item of value) {
    if (typeof item === "string" && VALID_STYLE_FEATURES.has(item)) seen.add(item as PluginFrameStyleFeature);
  }
  return seen.size > 0 ? [...seen] : undefined;
}

/** Existing view/action/overview requirements have already been checked by parsePluginManifest. */
export function readManifestRefreshFields(manifest: Record<string, unknown>): unknown {
  return fields(manifest, {
    ui: ui => fields(ui, {
      views: views => list(views, view),
      search_row: recordRow,
      record_row: recordRow,
      style_features: styleFeatures,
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

import { HOST_EVENT_TYPES } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OwnedTextRef, UiFileProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";
import { isInvalidateTopic } from "./manifest-refresh.js";
import { PLATFORM_TEXT_OWNER } from "./ui/text-keys.js";

/** Build tools use the same file and field locations as other author diagnostics. The presenter resolves the message. */
export interface ManifestAdvisory extends Pick<UiFileProblem, "file" | "path"> {
  readonly code: "query-invalidates" | "unsubscribed-trigger" | "undeclared-refresh-action" | "short-refresh-interval"
    | "invalidate-without-receiver" | "unknown-invalidate-topic";
  readonly message: Extract<OwnedTextRef, { key: string }>;
}

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown) => isRecord(value) ? value : undefined;
const SUGGESTED_MIN_INTERVAL_MS = 1_000;

// Look for a direct call in code, including optional chaining. Quoted examples and comments are not calls.
const commentsAndStrings = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/gu;
const invalidateCall = /(?<![\w$])(?:services\s*\??\.\s*ui|host)\s*\??\.\s*invalidate\s*(?:\?\.\s*)?\(/u;
function callsInvalidate(source: string): boolean {
  return source.includes("invalidate") && invalidateCall.test(source.replace(commentsAndStrings, token => token.startsWith("/") ? " " : "#"));
}

/**
 * Inspect the author's JSON-parsed manifest (for a validated package, parsePluginPackageManifest preserves it).
 * parsePluginManifest's effective result can also be inspected, but it has already discarded unrecognized topics.
 * Optional files are package-relative paths and their decoded source text. This pass never loads or executes plugin code.
 */
export function manifestAdvisories(manifest: unknown, files?: ReadonlyMap<string, string>): ManifestAdvisory[] {
  const notes: ManifestAdvisory[] = [];
  if (!isRecord(manifest)) return notes;
  const note = (code: ManifestAdvisory["code"], path: string, file: string = PLUGIN_PACKAGE_FILES.manifest) => {
    notes.push({ code, file, path, message: { owner: PLATFORM_TEXT_OWNER, key: `common.plugin-refresh.${code}` } });
  };
  const actions = list(manifest.actions);
  const actionIds = new Set(actions.map(definition => record(definition)?.capability_id));
  const events = new Set(HOST_EVENT_TYPES.map(event => event.event_type_id));
  for (const entry of list(record(manifest.events)?.subscribes)) {
    if (isRecord(entry) && typeof entry.event_type_id === "string") events.add(entry.event_type_id);
  }

  const search = record(manifest.search);
  let hasReceiver = Array.isArray(search?.sources);
  function inspectSurface(value: unknown, path: string): void {
    if (!isRecord(value)) return;
    hasReceiver = true;
    const refresh = record(value.refresh);
    if (!refresh) return;
    for (const [index, trigger] of list(refresh.triggers).entries()) {
      if (typeof trigger === "string" && !events.has(trigger)) note("unsubscribed-trigger", `${path}.refresh.triggers[${index}]`);
    }
    if (typeof refresh.action === "string" && !actionIds.has(refresh.action)) note("undeclared-refresh-action", `${path}.refresh.action`);
    if (typeof refresh.interval_ms === "number" && refresh.interval_ms < SUGGESTED_MIN_INTERVAL_MS) note("short-refresh-interval", `${path}.refresh.interval_ms`);
  }

  for (const key of ["home", "overview_projection", "mainline", "badges"]) inspectSurface(manifest[key], key);
  for (const [index, view] of list(record(manifest.ui)?.views).entries()) inspectSurface(view, `ui.views[${index}]`);
  for (const [index, source] of list(search?.sources).entries()) inspectSurface(source, `search.sources[${index}]`);
  for (const [index, definition] of actions.entries()) {
    if (!isRecord(definition) || !isRecord(definition.action)) continue;
    const { action } = definition;
    const path = `actions[${index}].action`;
    inspectSurface(action.search_source, `${path}.search_source`);
    if (definition.operation === "query" && Object.hasOwn(action, "invalidates")) note("query-invalidates", `${path}.invalidates`);
    if (!Array.isArray(action.invalidates)) continue;
    for (const [i, topic] of action.invalidates.entries()) {
      if (!isInvalidateTopic(topic)) note("unknown-invalidate-topic", `${path}.invalidates[${i}]`);
    }
  }
  if (!hasReceiver && files) {
    for (const [file, source] of files) {
      if (/\.[cm]?[jt]sx?$/iu.test(file) && callsInvalidate(source)) note("invalidate-without-receiver", file, file);
    }
  }
  return notes;
}

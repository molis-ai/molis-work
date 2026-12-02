import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

export const DECLARATION_PLUGIN_ID = "b442d637-76e3-4d7f-b123-87f99b193c4b";
/** The first segment of its keys, which `DECLARATION_UI` declares: a Manifest without it keys its words by its UUID. */
export const DECLARATION_TEXT_PREFIX = "declaration-rules";
/** `ui` declaring Chinese words keyed `declaration-rules.*`, for a test of declarations that name the plugin's own keys. */
export const DECLARATION_UI = { contributions: [], locales: { default: "zh", available: ["zh"], text_prefix: DECLARATION_TEXT_PREFIX } } as const;
export const DECLARATION_TEXT_OWNER = pluginTextOwner({ plugin_uuid: DECLARATION_PLUGIN_ID, ui: DECLARATION_UI });

/**
 * The smallest Manifest that parses, with `parts` laid over it field by field (a part replaces the field it names,
 * it is not merged into it). A test names exactly the declarations it wants checked: `agent`, `methods`, `actions`,
 * `action_scenes`, `ports`, `events`, `routes`, `requires`, `ui`, `permissions`, `artifacts`, `capabilities`.
 */
export function declarationManifest(parts: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    plugin_uuid: DECLARATION_PLUGIN_ID,
    version: "1.0.0",
    name: "Declaration rules",
    kind: "native",
    publisher: { publisher_id: "molis", signature: "declaration-rules-binding" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: { provides: [], consumes: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...parts,
  };
}

/**
 * What the author is told about a Manifest: "" when it parses, the whole message of the Manifest error when it does not
 * (every declaration problem, in the order the checks ran, joined by the Manifest's own separator). Any other error is
 * not a verdict about the Manifest and propagates.
 */
export function manifestProblems(input: unknown): string {
  try {
    parsePluginManifest(input);
    return "";
  } catch (error) {
    if ((error instanceof ActionError && ["plugin.manifest_invalid","plugin.entrypoint_missing","plugin.permission_invalid","plugin.declaration_invalid"].includes(error.code) && error.kind === "invalid")) return error.message;
    throw error;
  }
}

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
 * `judgment_uses`, `ports`, `events`, `routes`, `requires`, `ui`, `permissions`, `artifacts`, `capabilities`.
 */
export function declarationManifest(parts: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    plugin_uuid: DECLARATION_PLUGIN_ID,
    name: "Declaration rules",
    publisher: { publisher_id: "molis" },
    entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [],
    capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] },
    ...parts,
  };
}

/** Compare the ordered validator findings independently of the diagnostic and of the reader's language. */
export function declarationIssues(error: ActionError): string {
  if (error.kind !== "invalid" || error.text_key !== "common.error.invalid") throw error;
  const problems = error.details?.problems;
  if (Array.isArray(problems)) return problems.map(({ path, reason }) => path === undefined ? reason : `${JSON.stringify(path)}：${reason}`).join("；");
  if (Array.isArray(error.cause)) return error.cause.join("；");
  return error.message;
}

export function declarationRefusal(pattern: RegExp, code = "plugin.declaration_invalid") {
  return (error: unknown) => error instanceof ActionError && error.code === code && pattern.test(declarationIssues(error));
}

/** No findings on success. Other failures propagate. */
export function manifestProblems(input: unknown): string {
  try {
    parsePluginManifest(input);
    return "";
  } catch (error) {
    if (error instanceof ActionError && ["plugin.manifest_invalid", "plugin.entrypoint_missing", "plugin.permission_invalid", "plugin.declaration_invalid"].includes(error.code)) return declarationIssues(error);
    throw error;
  }
}

import { PLUGIN_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { signPluginPackage } from "@molis-ai/molis-work-plugin-runtime";
import { newPublisher } from "./plugin-publisher.js";

export { fixturePublisher, newPublisher } from "./plugin-publisher.js";

/**
 * A signed code package (`PLUGIN_PACKAGE_FILES`) that keeps notes in its private storage: the plugin isolated test Homes install as a
 * person installs any plugin, preview then confirm. Its code runs in the ExtensionHost like every plugin's.
 */
export const PACKAGE_PLUGIN_ID = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";

/** The fixture's actions, as its Manifest declares them; a test names one by the part after `fixture.`. */
export const PACKAGE_ACTIONS = { list: "fixture.notes.list", add: "fixture.notes.add" } as const;

const note = { type: "object", properties: { id: { type: "string" }, text: { type: "string" } }, required: ["id", "text"] };

function declaredActions(): NonNullable<PluginManifest["actions"]> {
  const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: ["storage:private"], subject_kinds: [] } as const;
  return [
    { capability_id: PACKAGE_ACTIONS.list, version: 1, operation: "query", action: { ...common, title: "List notes", description: "Read the notes this plugin keeps.",
      kind: "query", effect: "read", input_schema: { type: "object", properties: {} }, output_schema: { type: "array", items: note } } },
    { capability_id: PACKAGE_ACTIONS.add, version: 1, operation: "command", action: { ...common, title: "Add a note", description: "Keep one more note.",
      kind: "operation", effect: "local_write", input_schema: { type: "object", properties: { text: { type: "string", maxLength: 200 } }, required: ["text"] },
      output_schema: { type: "boolean" } } },
  ] as unknown as NonNullable<PluginManifest["actions"]>;
}

/** The code: storage reads and writes are synchronous calls to the Host from the worker. `access`, when given, is kept with the note. */
export const PACKAGE_CODE = `const LIST = ${JSON.stringify(PACKAGE_ACTIONS.list)}, ADD = ${JSON.stringify(PACKAGE_ACTIONS.add)};
export default {
  start(context) {
    const storage = context.services.storage;
    const read = () => JSON.parse(storage.get("notes") ?? "[]");
    return { kind: "app", views: [], actions: [
      { capability_id: LIST, version: 1, handle: () => read() },
      { capability_id: ADD, version: 1, handle: (_caller, input) => {
        const notes = read();
        notes.push({ id: String(notes.length + 1), text: input.text, ...(input.access === undefined ? {} : { access: input.access }) });
        storage.set("notes", JSON.stringify(notes));
        return true;
      } },
    ] };
  },
};\n`;

export interface PackageFiles { [path: string]: string | undefined }

export interface PackageOptions { pluginId?: string; version?: string; name?: string; memoryScene?: PluginManifest["memory_scene"]; scope?: "home" | "project" }

/** The fixture's Manifest. */
export function packageManifest(publisher: string, options: PackageOptions = {}): PluginManifest {
  return { plugin_uuid: options.pluginId ?? PACKAGE_PLUGIN_ID, version: options.version ?? "1.0.0", name: options.name ?? "Example notes", kind: "app",
    publisher: { publisher_id: "example", signature: publisher }, entrypoints: [{ deployment: "local", entrypoint: "./" + PLUGIN_PACKAGE_FILES.entry }],
    permissions: [{ permission: "storage:private", reason: "Keep the notes" }], capabilities: { provides: [], consumes: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: declaredActions(),
    ...(options.scope === "home" ? { runtime: { scope: "home" } } : {}), ...(options.memoryScene === undefined ? {} : { memory_scene: options.memoryScene }) } as PluginManifest;
}

/** The files of the package; `change` edits them (undefined removes one) and the Manifest in place, or returns the Manifest that replaces it. */
export function packageFiles(publisher: string, change?: (files: PackageFiles, manifest: PluginManifest) => void | PluginManifest, options: PackageOptions = {}): { files: PackageFiles; manifest: PluginManifest } {
  const manifest = packageManifest(publisher, options);
  const files: PackageFiles = { [PLUGIN_PACKAGE_FILES.entry]: PACKAGE_CODE };
  const replaced = change?.(files, manifest);
  return { files, manifest: replaced && typeof replaced === "object" ? replaced : manifest };
}

/** The payload: the files with `manifest.json` written from the Manifest. */
export function payloadOf(manifest: PluginManifest, files: PackageFiles): PluginPackagePayload {
  const all: PackageFiles = { ...files, [PLUGIN_PACKAGE_FILES.manifest]: JSON.stringify(manifest) };
  return { manifest, files: Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([path, content]) => ({ path, content_base64: Buffer.from(content).toString("base64") })) };
}

/** A signed code package made by `publisher`; `change` edits its files and Manifest before signing. */
export function signedPackage(publisher = newPublisher(), change?: (files: PackageFiles, manifest: PluginManifest) => void | PluginManifest, options: PackageOptions = {}): PluginPackageBundle {
  const { files, manifest } = packageFiles(publisher.identity, change, options);
  return signPluginPackage({ payload: payloadOf(manifest, files), signature: null, publisher_key: null }, publisher.signer);
}

/** A packaged method (SKP-08, SKC-03): a complete Skill declaration, with `description` and `applies_to`, its body at `skills/<skill_id>/SKILL.md`. */
export function packageMethod(skillId: string, name: string, summary: string, over: Partial<PluginMethodDeclaration> = {}): PluginMethodDeclaration {
  return { skill_id: skillId, version: 1, name, summary, tools: [], description: `用户要${name}时使用。`, applies_to: "assistant",
    body: `skills/${skillId}/SKILL.md`, ...over };
}

/** The fixture with packaged methods (Skills), each body under `skills/<skill_id>/SKILL.md`; `broken` code fails to start. */
export function signedMethodPackage(publisher = newPublisher(), options: PackageOptions & { broken?: boolean; methods?: PluginMethodDeclaration[]; bodies?: Record<string, string> } = {}): PluginPackageBundle {
  const methods = options.methods ?? [packageMethod("proofread", "校对", "逐项核对事实")];
  return signedPackage(publisher, (files, manifest) => {
    for (const entry of methods) files[entry.body!] = options.bodies?.[entry.body!] ?? "逐条核对可验证的事实。";
    if (options.broken) files[PLUGIN_PACKAGE_FILES.entry] = "throw new Error('signed-method startup failed');\n";
    return { ...manifest, methods };
  }, options);
}

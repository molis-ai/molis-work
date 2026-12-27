import { build } from "esbuild";
import { type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ARTIFACT_PRODUCER, DOCUMENT_ARTIFACT_TYPE } from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";
import { pinnedArtifact } from "./artifacts.js";
import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { codeBundle, packageAuthor, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./code-package.js";
import { person, ref } from "./home-sandbox.js";
import { installProducers } from "./installed-producers.js";
import { keepLibraryVersion } from "./library-versions.js";

/** A signed project package asks for A. B belongs to a different subject. Only A's first version is linked to A. */
export async function installStageContext(host: MolisWorkLocalHost, reference: LocalHostProjectReference, kind: "report" | "image", imageTitle = "Report A") {
  const { project_id } = reference, client = host.actionClient(reference), caller = person(project_id);
  const { outputFiles } = await build({ platform: "browser", format: "esm", bundle: true, minify: true, write: false,
    stdin: { resolveDir: process.cwd(), contents: `
      import { renderSubjectArtifacts } from "@molis-ai/molis-work-plugin-sdk/ui";
      import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
      export default function mount(host) {
        setHtmlIfChanged(host.root, renderSubjectArtifacts(host.view.initial.context.artifacts));
      }` } });
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    const contribution_id = PACKAGE_PLUGIN_ID + ".main";
    manifest.permissions = [{ permission: "artifacts:read", reason: "Display the linked versions" }];
    manifest.ui = { contributions: [contribution_id], views: [{ view_id: "notes", slot: "stage", title: "Notes", contribution_id,
      stage_data: { action: PACKAGE_ACTIONS.list, context: ["artifacts", "creatable_kinds"] } }] };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action, output_schema: { type: "object", properties: { artifact_subject_id: { type: "string" } } } } }];
    const descriptor = { contribution_id, kind: "primary-page", label: "Notes", slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: () => ({ artifact_subject_id: "A" }) }
    ], views: [{ descriptor: ${JSON.stringify(descriptor)} }] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = outputFiles[0]!.text;
  });
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  return host.withProject(reference, async ({ store, artifacts }) => {
    // The 成果库 keeps each version's body in the Home the project lives in, which the Host reads (batch 111-3b).
    const home = partitionOfDatabasePath(store.path)?.homeDirectory;
    if (!home) throw new Error("installStageContext needs a project database inside a Home");
    const goals = builtinPluginUuid("goals"), scope = { kind: "personal" as const, id: project_id };
    const ledger = createContextLedger(store.db, { authorize: () => true });
    const link = (id: string, version_uuid: string) => {
      ledger.commands.put({ actor_id: "owner", scope }, { key: "link:" + id, type: "goal.output", cause: "Linked version",
        source: { module: "plugins", plugin_id: goals, object_type: "goal", id, version: null, scope },
        target: { module: "artifacts", id: version_uuid, version: null, scope } });
      return version_uuid;
    };
    if (kind === "image") {
      const image = async (id: string, version: number) => {
        const title = id === "A" && version === 1 ? imageTitle : "Report " + id + (version === 1 ? "" : " updated");
        const filename = id + ".png";
        const original_file = { filename, mime: "image/png", data_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==" };
        return (await keepLibraryVersion(home, artifacts, { project_id, actor_id: caller.actor_id, artifact_id: id, version,
          artifact_type_id: DOCUMENT_ARTIFACT_TYPE, schema_version: 1, producer: ARTIFACT_PRODUCER, title,
          scope: "personal", media_type: original_file.mime, origin: { kind: "imported", file_name: filename },
          supersedes_version: version === 1 ? null : version - 1,
          payload: { source: "file", source_id: id, source_url: null, title,
            content: title + " v" + version, format: "file", warnings: [], original_file } })).artifact.version_uuid;
      };
      link("B", await image("B", 1));
      const selected = link("A", await image("A", 1));
      await image("A", 2);
      return selected;
    }
    const plugin_id = "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_type_id = "io.example.report";
    const release = installProducers(store.db, { plugin_id, artifact_types: [artifact_type_id] });
    try {
      const pin = async (id: string) => {
        const { artifact } = await keepLibraryVersion(home, artifacts, { project_id, actor_id: "owner", artifact_id: id, version: 1,
          artifact_type_id, schema_version: 1, producer: { plugin_id }, ...pinnedArtifact("Report " + id),
          payload: { private: "not part of the card" } });
        return link(id, artifact.version_uuid);
      };
      await pin("B");
      return await pin("A");
    } finally { release(); }
  });
}

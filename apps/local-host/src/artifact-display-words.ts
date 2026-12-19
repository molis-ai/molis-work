import { isImportedDocumentVersion, type ArtifactVersionRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { ARTIFACT_PRODUCER, ARTIFACTS_HOST_PRODUCER } from "@molis-ai/molis-work-module-artifacts";
import { pluginTextOwner, t, tryOwnedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import type { LocalProjectDatabase } from "./project-database.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { scopedMolisWorkHome } from "@molis-ai/molis-work-storage";
import { directoryWordResolver, installedPluginWords } from "./ui-text-provider.js";
import { runningPluginTextIn, type RunningPluginText } from "./running-plugin-text.js";

type Identity = Pick<ArtifactVersionRecord, "producer_plugin_id" | "producer_binding_signature" | "artifact_type_id" | "schema_version">;
type Source = RunningPluginText;
type Words = { readonly title?: string; readonly pluginTitle?: string };
export type ReadArtifactDisplay = (versions: readonly Identity[]) => Promise<(version: Identity) => Words | undefined>;

const producerKey = (version: Identity) => JSON.stringify([version.producer_plugin_id, version.producer_binding_signature]);
const typeKey = (version: Identity) => JSON.stringify([producerKey(version), version.artifact_type_id, version.schema_version]);

function hostImportedVersion(version: Identity): boolean {
  return version.producer_plugin_id === ARTIFACT_PRODUCER.plugin_id
    && version.producer_binding_signature === ARTIFACT_PRODUCER.binding_signature && isImportedDocumentVersion(version);
}

/** Imports bind their own text keys. */
export function importedDocumentWarnings(version: ArtifactVersionRecord): OwnedTextRef[] {
  const payload = version.payload;
  if (!hostImportedVersion(version) || !payload || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.warnings)) return [];
  return payload.warnings.flatMap(warning => {
    const ref = tryOwnedTextRef(warning, WORKBENCH_TEXT_OWNER);
    return ref && "key" in ref ? [ref] : [];
  });
}

function hostWords(version: Identity): Words | undefined {
  if (hostImportedVersion(version)) return { title: t.text("workbench.browser-ui.imported-file-type"), pluginTitle: ARTIFACTS_HOST_PRODUCER.name };
  return undefined;
}

function pluginWords(source: Source | null, version: Identity): Words | undefined {
  if (!source) return undefined;
  const { manifest, reader } = source;
  const type = manifest.artifacts.produces.find(row => row.artifact_type_id === version.artifact_type_id && row.schema_version === version.schema_version);
  if (!type?.title) return undefined;
  const ref = tryOwnedTextRef(type.title_text, pluginTextOwner(manifest));
  const resolve = reader ? directoryWordResolver(reader) : undefined;
  return { title: ref && "key" in ref ? resolve?.(ref, type.title) ?? type.title : type.title,
    pluginTitle: pluginNameWords(manifest, resolve).name };
}

/** A request's type words are independent of the global type map used for actions. */
export function readArtifactDisplayFor({ store, localHost, hostReference, homeDirectory = scopedMolisWorkHome() }: {
  store: LocalProjectDatabase; localHost: MolisWorkLocalHost; hostReference: { project_id: string }; homeDirectory?: string;
}): ReadArtifactDisplay {
  const projectId = hostReference.project_id;
  return async versions => {
    if (!versions.length) return () => undefined;
    const running = runningPluginTextIn({ store, localHost, projectId });
    const sourceFor = async (version: Identity): Promise<Source | null> => {
      // The platform binds every version to its producer's plugin UUID; one bound otherwise is no producer's, and borrows no words (PG-107).
      if (version.producer_binding_signature !== version.producer_plugin_id) return null;
      // A producer that does not run here still names its types in its installation's package's words, the same for every plugin, for as
      // long as that package can be read (user decision 2026-12-18, 129.md 「用户已定」; S-running-plugin-text).
      return await running({ plugin_id: version.producer_plugin_id }) ?? installedPluginWords(version.producer_plugin_id, homeDirectory);
    };
    const sources = new Map<string, Promise<Source | null>>(), words = new Map<string, Words | undefined>();
    for (const version of versions) {
      const key = typeKey(version);
      if (words.has(key)) continue;
      const own = hostWords(version);
      if (own) { words.set(key, own); continue; }
      const producer = producerKey(version);
      let source = sources.get(producer);
      if (!source) { source = sourceFor(version); sources.set(producer, source); }
      words.set(key, pluginWords(await source, version));
    }
    return version => words.get(typeKey(version));
  };
}

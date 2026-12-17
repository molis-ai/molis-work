import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { ActionError, isArtifactDocumentAction, type ActionCallContext, type ActionDefinition, type ActionProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { pluginArtifactErrors } from "@molis-ai/molis-work-module-artifacts";
import { assertIssuedArtifactReader } from "./plugin-callers.js";
import { setOffByPluginPage } from "./plugin-page-commands.js";
import type { ProjectVersionStores } from "./project-version-stores.js";

/**
 * BL-566: an action grant grants the call, not every producer's body. The registered document role reads a fixed version, so the Host
 * resolves that version in the caller's project and asks every plugin in the chain about its type/schema. Neither caller input nor a
 * dependency's declaration can lend a type to another plugin. The kernel repeats this synchronous check before returning the body.
 * Platform parts are not plugins (their identities are reserved): their own policies, e.g. producer `copy_out`, still apply.
 * Preview roles convert a payload already read by the artifact client; they do not fetch a body and keep that client's type check.
 */
export function artifactDocumentAuthority(stores: (projectId: string) => ProjectVersionStores | undefined) {
  return (caller: ActionCallContext, definition: ActionDefinition, provider: ActionProvider, input: unknown) => {
    if (!isArtifactDocumentAction(definition.action)) return;
    const consumers = [...new Set([caller.principal?.kind === "plugin" ? caller.principal.plugin_uuid : undefined,
      ...(caller.artifact_read_callers ?? []).map(installation => installation.plugin_id), caller.delegated_by, setOffByPluginPage(caller), ...(caller.enclosing_plugins ?? [])])].filter(isPluginUuid);
    if (!consumers.length) return;
    const value = input && typeof input === "object" ? (input as { reference?: Partial<ArtifactReference> }).reference : undefined;
    if (!value || !isUuid(value.version_uuid)) throw new ActionError("actions.input_invalid", "Artifact read requires an exact version", { text_key: "common.error.invalid" });
    const ref: ArtifactReference = { version_uuid: value.version_uuid };
    // The provider receives input and can edit it. The final check stays bound to the originally requested fixed version.
    const projectId = caller.project_id;
    return { assertCurrent() {
      const open = projectId ? stores(projectId) : undefined;
      const item = projectId && open?.processItems.query.getArtifactVersion(projectId, ref);
      const artifact = !item && projectId && open?.artifacts.query.getArtifactVersion(projectId, ref);
      const record = item || artifact;
      if (!record || record.project_id !== projectId || record.producer_plugin_id !== provider.plugin_id
        || record.lifecycle_state !== "active" || record.availability !== "available") {
        throw pluginArtifactErrors.plugin_denied("Artifact or provider unavailable in this project", { key: "workbench.artifacts.error.read-denied" });
      }
      for (const pluginId of consumers) {
        if (pluginId === record.producer_plugin_id) continue;
        const installations = [...new Set([...(caller.artifact_read_callers ?? []), ...(caller.host_plugin ? [caller.host_plugin] : [])])]
          .filter(installation => installation.plugin_id === pluginId);
        if (!installations.length) throw pluginArtifactErrors.plugin_denied("Missing artifact installation identity", { key: "common.error.forbidden" });
        for (const installation of installations) assertIssuedArtifactReader(installation, projectId!);
        if (installations.some(({ declaration: { manifest } }) => !(artifact ? manifest.artifacts.consumes : manifest.process_items?.consumes)
          ?.some(type => type.artifact_type_id === record.artifact_type_id && type.schema_version === record.schema_version))) {
          throw pluginArtifactErrors.plugin_denied("Undeclared artifact type or version", { key: "common.error.forbidden" });
        }
      }
    } };
  };
}

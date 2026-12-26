import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteBinding, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPartitionStores, createPluginRouteBinder, createSyncJsonContent } from "@molis-ai/molis-work-plugin-sdk";
import { cogniaActions, createCogniaActionHandlers } from "./actions.js";
import type { CogniaAiPorts } from "./ai.js";
import { scanCogniaDirectory } from "./content.js";
import { cogniaManifest } from "./manifest.js";
import { promptBodies } from "./native-markdown.js";
import { CogniaStore, type CogniaStores } from "./store.js";
import { cogniaCollection, cogniaSyncProjection } from "./sync-validation.js";
import { cogniaErrors, requireCognia } from "./types.js";
import { cogniaUiContribution } from "./ui.js";

/** HTTP maps to the same actions as MCP and onboarding; no separate business path. */
function cogniaRoutes(context: PluginStartContext): PluginRouteBinding[] {
  const { route, body, id, identified, page } = createPluginRouteBinder(context, {
    invalidBody: () => cogniaErrors.invalid("Request body must be a JSON object", { key: "common.error.invalid" }),
  });
  const read = (request: PluginRouteRequest) => ({ ...id(request), ...(request.query.revision !== undefined ? { revision: Number(request.query.revision) } : {}) });
  const upload = route(cogniaActions.preview, "cognia.preview", body), directory = route(cogniaActions.previewDirectory, "cognia.preview", body);
  const synthesis = route(cogniaActions.synthesize, "cognia.ai", (_, input) => ({
    ...(input.material_refs !== undefined ? { material_refs: input.material_refs } : {}),
    ...(input.material_ids !== undefined ? { material_ids: input.material_ids } : {}),
    ...(input.replaces !== undefined ? { replaces: input.replaces } : {}),
    ...(input.question ? { question: input.question } : {}),
  }));
  const question = route(cogniaActions.query, "cognia.ai", (_, input) => ({
    question: input.question, ...(input.domain_id !== undefined ? { domain_id: input.domain_id } : {}),
  }));
  const download = route(cogniaActions.download, "cognia.download", read);
  return [
    route(cogniaActions.workspace, "cognia.workspace", request => ({ cursor: null, ...page(request), query: request.query.q ?? "", domain_id: request.query.domain_id ?? "", source_id: request.query.source_id ?? "" })),
    route(cogniaActions.createDomain, "cognia.domain.create", body), route(cogniaActions.updateDomain, "cognia.domain.update", identified), route(cogniaActions.deleteDomain, "cognia.domain.delete", identified),
    route(cogniaActions.updateSource, "cognia.source.update", identified), route(cogniaActions.deleteSource, "cognia.source.delete", identified),
    route(cogniaActions.createMaterial, "cognia.material.create", body), route(cogniaActions.updateMaterial, "cognia.material.update", identified), route(cogniaActions.deleteMaterial, "cognia.material.delete", identified),
    route(cogniaActions.read, "cognia.material.read", read),
    { ...download, async handle(request) {
      const result = await download.handle(request);
      if (result.status !== 200) return result;
      const file = result.body as { data: string; filename: string; mime: string };
      return { status: 200, bytes: Buffer.from(file.data, "base64"), filename: file.filename, mime: file.mime };
    } },
    { route_id: "cognia.preview", handle: request => (body(request).path !== undefined ? directory : upload).handle(request) },
    route(cogniaActions.commit, "cognia.commit", body), route(cogniaActions.cancel, "cognia.cancel", body),
    { route_id: "cognia.ai", handle(request) {
      const input = body(request);
      requireCognia(input.mode === "synthesize" || input.mode === "query", "Invalid draft mode", { key: "common.error.invalid" });
      return (input.mode === "synthesize" ? synthesis : question).handle(request);
    } },
    route(cogniaActions.draft, "cognia.draft.read", id), route(cogniaActions.saveDraft, "cognia.draft.save", id), route(cogniaActions.archiveDraft, "cognia.draft.archive", id),
    route(cogniaActions.rechecks, "cognia.rechecks", request => ({ cursor: null, ...page(request) })), route(cogniaActions.settleRecheck, "cognia.recheck.settle", identified),
  ];
}

/** Cognia in one partition (specs/unified-partition-plugins §4.2, batch 108): the knowledge library of the personal space or of a project it is enabled in. */
export function createCogniaPlugin(): PluginDefinition {
  return { manifest: cogniaManifest,
    syncProjection: (_id, scope) => ({ records: cogniaCollection(scope.projectId), content: createSyncJsonContent({ ...scope, ...cogniaSyncProjection }) }),
    prompt_bodies: promptBodies, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, actions = context.services?.actions;
    if (!database) throw new ActionError("actions.unredeemed", "Cognia needs its plugin database", { text_key: "common.error.unavailable" });
    if (!actions) throw new ActionError("actions.unredeemed", "Cognia needs the action service", { text_key: "common.error.unavailable" });
    const stores: CogniaStores = createPartitionStores(database, db => new CogniaStore(db), { label: "Cognia", afterWrite: store => store.changes.tell(context.services?.ui) });
    const model = (): CogniaAiPorts => {
      const service = context.services?.model, availability = service?.availability();
      return availability?.available ? { availability,
        complete: (prompt, request) => service!.complete(prompt, { ...request, system: "cognia-evidence" }),
      } : { availability };
    };
    return { views: [cogniaUiContribution], routes: cogniaRoutes(context),
      actions: createCogniaActionHandlers({ ...stores, fixedVersions: context.services.fixedVersions!, model, ai: caller => ({ ...model(), retrieval: context.services?.retrieval, signal: caller.signal, ...(caller.kept_from_ai && { kept: (ids: readonly string[]) => new Set(caller.kept_from_ai!(ids.map(id => ({ kind: "cognia_material", id }))).map(piece => piece.id)) }) }), actions,
        scan: (grantId, path, signal) => scanCogniaDirectory(context.services?.directory, grantId, path, signal) }) };
  } };
}

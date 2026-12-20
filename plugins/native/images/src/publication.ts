import {
  ActionError, bindActionHandler, bindArtifactCompare, bindArtifactContinue, bindArtifactPreview,
  defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction, defineArtifactPreviewAction,
  isFixedArtifact, objectOrMissing, type ActionDefinition, type ActionHandlerBinding,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginArtifactClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePublishedKind, publishedCopyId } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_PLUGIN_ID, type ImageJob } from "./contract.js";
import { imagesErrors } from "./error.js";
import { IMAGES_FILES_READ, IMAGES_FILES_WRITE } from "./owner-files.js";
import { imageExtensions } from "./portable-record.js";
import { checkedImage } from "./providers.js";
import type { ImagesService } from "./service.js";

const read = [IMAGES_FILES_READ], write = ["images:write"];
type Recipe = Pick<ImageJob, "prompt" | "size" | "aspect_ratio"> & { title: string };
const recipe = definePublishedKind<Recipe>({
  kind: "image_job", artifact_type_id: "images.recipe", title: "Image job", title_text: { key: "images.publication.recipe" }, read, write,
});

// A picture is its original bytes. Only its owner's subject identifies it locally, never its filename or generating prompt.
const kind = "generated_image", type = "images.picture", title = "Image";
const schema = { artifact_type_id: type, schema_version: 1 };
const pin = defineArtifactPinAction(type + ".pin", kind, title, [...read, "artifact:write"]);
const preview = defineArtifactPreviewAction(type + ".preview", title, read);
const compare = defineArtifactCompareAction(type + ".compare", title, read);
const resume = defineArtifactContinueAction(type + ".continue", title, [...read, ...write, IMAGES_FILES_WRITE],
  { item_kind: kind, artifact_types: [schema] });

export const imagePublications = {
  produces: [recipe.produces, { ...schema, title, title_text: { key: "images.publication.picture" },
    pin: { capability_id: pin.capability_id }, preview: { capability_id: preview.capability_id }, compare: { capability_id: compare.capability_id } }],
  kinds: [recipe.push, { kind, pin_action: pin.capability_id, preview_action: preview.capability_id, continue_action: resume.capability_id }],
};

// The regular job writer invalidates only after a new copy commits, with its actual record ID.
export const publicationActions: ActionDefinition[] = [...recipe.actions, pin, preview, compare, resume].map(definition => ({
  ...definition, action: { ...definition.action, scheduling: "concurrent",
    ...(definition.operation === "command" ? { delegation: "confirmation-only" as const, invalidates: [] } : {}) },
}));

function checkedRecipe(value: Recipe) {
  if (!value || typeof value.prompt !== "string" || !value.prompt.trim() || typeof value.size !== "string" || typeof value.aspect_ratio !== "string")
    throw imagesErrors.invalid("Stored image recipe is incomplete", { key: "common.error.invalid" });
  return value;
}

const open = (job: ImageJob) => ({ surface: IMAGES_PLUGIN_ID, id: job.id, title: job.prompt });

export function bindImagePublications(service: ImagesService, projectId: string, fixed: PluginFixedVersionsClient,
  artifacts: Pick<PluginArtifactClient, "content">): ActionHandlerBinding[] {
  const readPicture = async (uuid: string) => {
    if (!fixed.get(uuid)) {
      // A bundle restore is kept by the project library. content() checks the producer binding even without a consumes declaration.
      const restored = await artifacts.content({ version_uuid: uuid });
      if (restored !== null) {
        if (!(restored instanceof Uint8Array)) throw new ActionError("actions.input_invalid", "Expected restored image bytes", { text_key: "images.error.fixed-version-required" });
        return checkedImage(Buffer.from(restored.buffer, restored.byteOffset, restored.byteLength));
      }
    }
    // A published picture stays in its source partition. Only open() can verify that publication for this caller and destination.
    const handle = fixed.open(uuid);
    const bytes = await handle.bytes();
    return checkedImage(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), handle.info.media_type);
  };
  const picture = (value: unknown): ReturnType<typeof checkedImage> => {
    if (!value || typeof value !== "object" || !("bytes" in value) || !(value.bytes instanceof Uint8Array) || !("mime" in value) || typeof value.mime !== "string")
      throw new ActionError("actions.input_invalid", "Expected fixed image bytes", { text_key: "images.error.fixed-version-required" });
    // The extension process receives binary values as typed arrays, including Buffers sent by the Host.
    return checkedImage(Buffer.from(value.bytes.buffer, value.bytes.byteOffset, value.bytes.byteLength), value.mime);
  };
  // Shared across both `images.recipe.continue` and `images.picture.continue` so reusing `(projectId, requestId)`
  // for a different version UUID (within or across kinds) fails with 409 instead of returning another artifact's job.
  const requests = new Map<string, { readonly versionUuid: string; active: number; settled: boolean }>();
  const runClaimed = async <T>(versionUuid: string, requestId: string | undefined, run: () => Promise<T>): Promise<T> => {
    if (!requestId) return run();
    const key = JSON.stringify([projectId, requestId]);
    let claim = requests.get(key);
    if (claim) {
      if (claim.versionUuid !== versionUuid) {
        throw new ActionError("actions.conflict", "The copy request was already used for a different version", { text_key: "common.error.conflict" });
      }
      claim.active += 1;
    } else {
      claim = { versionUuid, active: 1, settled: false };
      requests.set(key, claim);
    }
    try {
      const result = await run();
      claim.settled = true;
      return result;
    } finally {
      claim.active -= 1;
      if (!claim.settled && claim.active === 0 && requests.get(key) === claim) requests.delete(key);
    }
  };
  const recipeResume = defineArtifactContinueAction(recipe.push.continue_action, recipe.produces.title, [...read, ...write],
    { item_kind: recipe.push.kind, artifact_types: [{ artifact_type_id: recipe.produces.artifact_type_id, schema_version: recipe.produces.schema_version }] });
  const recipeBindings = recipe.bind(fixed, {
    snapshot(id) {
      const job = service.getJob(projectId, id);
      if (job.status === "saved" && job.images.length) throw imagesErrors.not_found("A saved picture has no generation recipe", { key: "images.error.picture-without-recipe" });
      return { title: recipe.produces.title, prompt: job.prompt, size: job.size, aspect_ratio: job.aspect_ratio };
    },
    preview(value) {
      const { prompt, size, aspect_ratio } = checkedRecipe(value);
      return { media_type: "text/plain", text: [prompt, size, aspect_ratio].filter(Boolean).join("\n\n") };
    },
    save: async (value, caller, id) => open(await service.saveRecipe(id, checkedRecipe(value), caller)),
  }).filter(binding => binding.capability_id !== recipe.push.continue_action);
  return [
    ...recipeBindings,
    bindArtifactContinue(recipeResume, [recipe.produces.artifact_type_id], async (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw new ActionError("actions.input_invalid", "Expected a fixed version", { text_key: "common.error.invalid" });
      const id = publishedCopyId(caller.project_id, artifact.version_uuid, requestId);
      return runClaimed(artifact.version_uuid, requestId, async () => open(await service.saveRecipe(id, checkedRecipe(value as Recipe), caller)));
    }, uuid => fixed.readJson(uuid, recipe.produces.artifact_type_id)),
    bindActionHandler(pin, async ({ subject_id }) => {
      const { bytes, mime } = service.picture(projectId, subject_id);
      const kept = await fixed.fix({ ...schema, object_kind: kind, object_id: subject_id,
        title: "image." + imageExtensions[mime], content: { bytes, media_type: mime } });
      return { artifact: { version_uuid: kept.ref.asset_uuid }, recovered: !kept.created };
    }),
    bindArtifactPreview(preview, type, (_, value) => {
      const { mime, bytes } = picture(value);
      return { media_type: mime, bytes };
    }, readPicture),
    bindArtifactCompare(compare, type, id => objectOrMissing(() => service.picture(projectId, id)),
      (value, current) => picture(value).bytes.equals(picture(current).bytes), undefined, readPicture),
    bindArtifactContinue(resume, [type], async (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw new ActionError("actions.input_invalid", "Continuing an image requires a fixed version", { text_key: "images.error.fixed-version-required" });
      const id = publishedCopyId(projectId, artifact.version_uuid, requestId);
      return runClaimed(artifact.version_uuid, requestId, async () => open(await service.savePicture(id, picture(value), caller)));
    }, readPicture),
  ];
}

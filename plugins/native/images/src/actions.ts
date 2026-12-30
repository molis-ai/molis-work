import { definePresentationBlockAction, type PresentationBlockMedia, type PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import { createHash } from "node:crypto";
import { IMAGE_MODEL_API_FORMATS } from "@molis-ai/molis-work-contracts/services/models";
import {
  ActionError,
  IMAGE_GENERATION_PROTOCOL,
  bindActionHandler,
  bindArtifactCompare,
  bindArtifactContinue,
  bindArtifactPreview,
  defineArtifactCompareAction,
  defineArtifactContinueAction,
  defineArtifactPinAction,
  defineArtifactPreviewAction,
  defineFileContentAction,
  defineFileEntriesAction,
  defineSearchEntriesAction,
  defineSubjectContextAction,
  fileContentOf,
  isFileCopyIntakeAction,
  isFixedArtifact,
  objectOrMissing,
  searchText,
  type ActionAvailability,
  type ActionCallContext,
  type ActionDefinition,
  type ActionHandlerBinding,
  type ActionSchema,
  type ImageGenerationRole,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginArtifactClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import {
  arraySchema as array,
  bindTitleDirectoryHandler,
  bindFileEntriesHandler,
  bindSearchEntriesHandler,
  callerProject,
  createActionDefinition,
  definePublishedKind,
  objectSchema as object,
  publishedCopyId,
  subjectContextPage,
  type ActionShape,
  type InferActionInput, withResultItems, actionReferenceOf, errorCode
} from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { IMAGE_JOB_TOPICS } from "./constants.js";
import { IMAGE_JOB_FAILURES, IMAGES_PLUGIN_ID, type GeneratedImage, type ImageJob, type ImageModel } from "./contract.js";
import { IMAGES_FILES_READ, IMAGES_FILES_WRITE } from "./declarations.js";
import { checkedImage, imagesErrors } from "./providers.js";
import { imageExtensions, pictureId } from "./replication.js";
import type { ImagesService } from "./service.js";
import { imagesBackgroundTasks, imagesBackgroundTasksOf } from "./store.js";

const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const;
const format = { enum: [...IMAGE_MODEL_API_FORMATS] } as const;

const generateInput = object({
  request_id: { ...id, maxLength: 128 }, prompt: id,
  /** Left out, the model the person makes pictures with by default (Settings › Models). */
  model: object({ provider_id: id, model_id: id }),
  /** OpenAI/compatible only. Empty omits it and uses the provider default. */
  size: text,
  /** Gemini only. Empty omits it. */
  aspect_ratio: text,
}, ["request_id", "prompt"]);
export type ImageGenerateInput = InferActionInput<typeof generateInput>;

const pubRead = [IMAGES_FILES_READ], pubWrite = ["images:write"];
type Recipe = Pick<ImageJob, "prompt" | "size" | "aspect_ratio"> & { title: string };
const recipe = definePublishedKind<Recipe>({
  kind: "image_job", artifact_type_id: "images.recipe", title: "Image job", title_text: { key: "images.publication.recipe" }, read: pubRead, write: pubWrite,
});

// A picture is its original bytes. Only its owner's subject identifies it locally, never its filename or generating prompt.
const pictureKind = "generated_image", pictureType = "images.picture", pictureTitle = "Image";
const pictureSchema = { artifact_type_id: pictureType, schema_version: 1 };
const pin = defineArtifactPinAction(`${pictureType}.pin`, pictureKind, pictureTitle, [...pubRead, "artifact:write"]);
const preview = defineArtifactPreviewAction(`${pictureType}.preview`, pictureTitle, pubRead);
const compare = defineArtifactCompareAction(`${pictureType}.compare`, pictureTitle, pubRead);
const resume = defineArtifactContinueAction(`${pictureType}.continue`, pictureTitle, [...pubRead, ...pubWrite, IMAGES_FILES_WRITE],
  { item_kind: pictureKind, artifact_types: [pictureSchema] });

export const imagePublications = {
  produces: [recipe.produces, {
    ...pictureSchema, title: pictureTitle, title_text: { key: "images.publication.picture" },
    pin: { capability_id: pin.capability_id }, preview: { capability_id: preview.capability_id }, compare: { capability_id: compare.capability_id },
  }],
  kinds: [recipe.push, { kind: pictureKind, pin_action: pin.capability_id, preview_action: preview.capability_id, continue_action: resume.capability_id }],
};

// The regular job writer invalidates only after a new copy commits, with its actual record ID.
export const publicationActions: ActionDefinition[] = [...recipe.actions, pin, preview, compare, resume].map(definition => ({
  ...definition,
  action: {
    ...definition.action, scheduling: "concurrent",
    ...(definition.operation === "command" ? { invalidates: [] } : {}),
  },
}));

function checkedRecipe(value: Recipe) {
  if (!value || typeof value.prompt !== "string" || !value.prompt.trim() || typeof value.size !== "string" || typeof value.aspect_ratio !== "string") {
    throw imagesErrors.invalid("Stored image recipe is incomplete", { key: "common.error.invalid" });
  }
  return value;
}

const openJob = (job: ImageJob) => ({ surface: IMAGES_PLUGIN_ID, id: job.id, title: job.prompt });

export function bindImagePublications(
  service: ImagesService,
  projectId: string,
  fixed: PluginFixedVersionsClient,
  artifacts: Pick<PluginArtifactClient, "content">,
): ActionHandlerBinding[] {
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
  const asPicture = (value: unknown): ReturnType<typeof checkedImage> => {
    if (!value || typeof value !== "object" || !("bytes" in value) || !(value.bytes instanceof Uint8Array) || !("mime" in value) || typeof value.mime !== "string") {
      throw new ActionError("actions.input_invalid", "Expected fixed image bytes", { text_key: "images.error.fixed-version-required" });
    }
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
  const recipeResume = defineArtifactContinueAction(recipe.push.continue_action, recipe.produces.title, [...pubRead, ...pubWrite],
    { item_kind: recipe.push.kind, artifact_types: [{ artifact_type_id: recipe.produces.artifact_type_id, schema_version: recipe.produces.schema_version }] });
  const recipeBindings = recipe.bind(fixed, {
    snapshot(subjectId) {
      const job = service.getJob(projectId, subjectId);
      if (job.status === "saved" && job.images.length) throw imagesErrors.not_found("A saved picture has no generation recipe", { key: "images.error.picture-without-recipe" });
      return { title: recipe.produces.title, prompt: job.prompt, size: job.size, aspect_ratio: job.aspect_ratio };
    },
    preview(value) {
      const { prompt, size, aspect_ratio } = checkedRecipe(value);
      return { media_type: "text/plain", text: [prompt, size, aspect_ratio].filter(Boolean).join("\n\n") };
    },
    save: async (value, caller, copyId) => openJob(await service.saveRecipe(copyId, checkedRecipe(value), caller)),
  }).filter(binding => binding.capability_id !== recipe.push.continue_action);
  return [
    ...recipeBindings,
    bindArtifactContinue(recipeResume, [recipe.produces.artifact_type_id], async (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact)) throw new ActionError("actions.input_invalid", "Expected a fixed version", { text_key: "common.error.invalid" });
      const copyId = publishedCopyId(caller.project_id, requestId);
      return runClaimed(artifact.version_uuid, requestId, async () => openJob(await service.saveRecipe(copyId, checkedRecipe(value as Recipe), caller)));
    }, uuid => fixed.readJson(uuid, recipe.produces.artifact_type_id)),
    bindActionHandler(pin, async ({ subject_id }) => {
      const { bytes, mime } = service.picture(projectId, subject_id);
      const kept = await fixed.fix({
        ...pictureSchema, object_kind: pictureKind, object_id: subject_id,
        title: `image.${imageExtensions[mime]}`, content: { bytes, media_type: mime },
      });
      return { artifact: { version_uuid: kept.ref.asset_uuid }, ordinal: kept.version.ordinal, recovered: !kept.created };
    }),
    bindArtifactPreview(preview, pictureType, (_, value) => {
      const { mime, bytes } = asPicture(value);
      return { media_type: mime, bytes };
    }, readPicture),
    bindArtifactCompare(compare, pictureType, subjectId => objectOrMissing(() => service.picture(projectId, subjectId)),
      (value, current) => asPicture(value).bytes.equals(asPicture(current).bytes), undefined, readPicture),
    bindArtifactContinue(resume, [pictureType], async (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact)) throw new ActionError("actions.input_invalid", "Continuing an image requires a fixed version", { text_key: "images.error.fixed-version-required" });
      const copyId = publishedCopyId(projectId, requestId);
      return runClaimed(artifact.version_uuid, requestId, async () => openJob(await service.savePicture(copyId, asPicture(value), caller)));
    }, readPicture),
  ];
}

const subjectReader = defineSubjectContextAction("images.subject.read", "image_job", "image generation record", ["images:read"]);
const searchKinds = [{ kind: "image_job", title: "Generation record", title_text: { key: "images.search.record-title" }, surface: IMAGES_PLUGIN_ID, glyph: "image", watchable: true } as const];
const searchEntries = defineSearchEntriesAction("images.search.entries", searchKinds, "image generation records", ["images:read"]);
const imagesSearchActions = {
  // The source announces its own changes (an empty policy), so the index trusts a listed revision until it is invalidated.
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each generated picture, previewed as itself. */
  files: defineFileEntriesAction("images.files.entries", [{ kind: "generated_image", title: "Generated images", surface: IMAGES_PLUGIN_ID }], "Generated images", ["images:read"]),
  fileContent: defineFileContentAction("images.files.content", [{ kind: "generated_image", title: "Generated images", surface: IMAGES_PLUGIN_ID }], "Generated images", ["images:read"]),
};

/** The newest pictures, for another page to show (decision 132). */
const recentPicturesBlock = definePresentationBlockAction("images.presentation.recent", "media", "最近的图片", ["images:read"]);
export const imagesPresentation = {
  objects: [],
  blocks: [{ id: "recent", title: { key: "images.presentation.recent" }, gives: "media", capability_id: recentPicturesBlock.capability_id }],
} as const satisfies PresentationDeclaration;
const SHOWN_PICTURES = 12;

function recentPictures(jobs: readonly ImageJob[]): PresentationBlockMedia {
  const all = jobs.flatMap(job => job.images.map(image => ({ job, image }))), rest = all.length - SHOWN_PICTURES;
  return { as_of: new Date().toISOString(), ...(rest > 0 ? { rest } : {}), items: all.slice(0, SHOWN_PICTURES).map(({ job, image }) => ({
    path: `/jobs/${encodeURIComponent(job.id)}/images/${encodeURIComponent(image.id)}`, alt: { literal: titleOf(job) }, subject: { kind: "image_job", id: job.id } })) };
}

const revisionOf = (job: ImageJob) => job.status === "saved" ? createHash("sha256").update(job.prompt).digest("hex") : `${job.status}:${job.finished_at ?? ""}:${job.images.length}`;
const titleOf = (job: ImageJob) => searchText(job.prompt, 80) || (tryUiText("images.search.record-title") ?? "Generation record");
const pictureInfo = (job: ImageJob, image: GeneratedImage) => ({
  revision: `${image.id}:${image.byte_length}${job.status === "saved" ? `:${revisionOf(job)}` : ""}`,
  title: `${titleOf(job)}${job.images.length > 1 ? ` (${job.images.indexOf(image) + 1})` : ""}.${imageExtensions[image.mime_type]}`,
});
const summaryOf = (job: ImageJob) => searchText([job.model, job.connection_name, job.size || job.aspect_ratio].filter(Boolean).join(" · "), 400);

function createImagesSearchHandlers(service: () => ImagesService): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(imagesSearchActions.entries, caller => service().listJobs(callerProject(caller)).map(job => ({
      subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job), summary: summaryOf(job), updated_at: job.finished_at ?? job.created_at,
      content: "context" as const, open: { surface: IMAGES_PLUGIN_ID, id: job.id },
    }))),
    bindFileEntriesHandler(imagesSearchActions.files, caller => service().listJobs(callerProject(caller)).flatMap(job => job.images.map(image => ({
      subject: { kind: "generated_image", id: pictureId(job, image) }, ...pictureInfo(job, image),
      folder: [job.model || (tryUiText("images.files.default-folder") ?? "Generated images")], media_type: image.mime_type, size: image.byte_length, updated_at: job.finished_at ?? job.created_at,
      open: { surface: IMAGES_PLUGIN_ID, id: job.id },
    })))),
    bindActionHandler(imagesSearchActions.fileContent, ({ subject }, caller) => {
      const { job, image, bytes, mime } = service().picture(callerProject(caller), subject.id);
      return fileContentOf({ subject, ...pictureInfo(job, image), media_type: mime, bytes });
    }),
    bindActionHandler(imagesSearchActions.subject, (input, caller) => {
      let job: ImageJob;
      try { job = service().getJob(callerProject(caller), input.subject_id); }
      catch (error) {
        if (/not_found/u.test(String(errorCode(error) ?? ""))) throw imagesErrors.not_found("Image job not found for subject", { key: "images.error.job-not-found" });
        throw error;
      }
      return subjectContextPage({
        subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job),
        content: [job.prompt, summaryOf(job)].filter(Boolean).join("\n"), open: { surface: IMAGES_PLUGIN_ID, id: job.id },
      }, input, caller);
    }),
  ];
}

const mime = { enum: ["image/png", "image/jpeg", "image/webp"] };
const modelFields = { provider_id: id, model_id: id, provider_name: text, model_name: text, api_format: format, available: { type: "boolean" }, is_default: { type: "boolean" } };
const modelSchema = object({ ...modelFields, sizes: array(text) }, Object.keys(modelFields));
const imageSchema = object({ id, mime_type: mime, byte_length: { type: "integer", minimum: 0 }, filename: text });
// A restored terminal record has no local service binding; active execution still requires one.
const jobSchema = {
  ...object({
    id, project_id: id, request_id: id, connection_id: { anyOf: [id, { const: "" }] }, connection_name: text, api_format: { anyOf: [format, { const: "" }] },
    model: text, prompt: text, size: text, aspect_ratio: text,
    status: { enum: ["running", "succeeded", "failed", "cancelled", "interrupted", "saved"] },
    images: array(imageSchema), error: { enum: ["", ...IMAGE_JOB_FAILURES] }, created_at: text, finished_at: { type: ["string", "null"] },
  }),
  if: { properties: { status: { const: "running" } } }, then: { properties: { connection_id: id } },
};
const changed = object({ job: jobSchema });
/** A copy's words before an edit, and the revision that edit left: they go back only onto that one. */
const previous = object({ prompt: text, revision: id });
const restoreInput = { ...object({ id, deleted_at: { type: "integer" }, previous }, ["id"]), oneOf: [{ required: ["deleted_at"] }, { required: ["previous"] }] } as const;
const pageRequest = object({ cursor: { type: ["string", "null"] }, page_size: { type: "integer", minimum: 1 } }, []);
const historyPage = object({ items: array(jobSchema), next_cursor: { type: ["string", "null"] } });
type ActionOptions = Partial<Pick<ActionDefinition["action"], "audiences" | "external" | "execution" | "subject_kinds" | "input_subject" | "result_subject" | "removes_subject" | "deletes" | "invalidates" | "undo" | "nothing_to_undo">>;
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, scope: "project", input: S, output: ActionSchema, permissions: readonly string[], options: ActionOptions = {}) =>
  createActionDefinition<InferActionInput<S>, O>(`images.${name}`, operation, {
    title, description,
    ...(name === "jobs.start" ? {
      scheduling: "concurrent" as const,
      background_job: {
        status: { capability_id: "images.jobs.get" }, id: "job.id", input: "id", state: "job.status",
        done: ["succeeded", "cancelled"], failed: ["failed", "interrupted"],
      },
    } : {}),
    scope, audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["image"],
    input_schema: input, output_schema: output, permissions, ...options,
  });
/** Tags one of the four actions with its image-generation role (Role 6), so platform parts find this plugin by what it does, not by name. */
const role = <I, O>(definition: ActionDefinition<I, O>, name: ImageGenerationRole): ActionDefinition<I, O> => ({ ...definition, action: { ...definition.action, ...IMAGE_GENERATION_PROTOCOL[name] } });
const saveCopyInput = { type: "object", properties: { id, image_id: id, filename: text }, required: ["id", "image_id"] } as const;
const saveCopyDef = createActionDefinition<InferActionInput<typeof saveCopyInput>, { item: Record<string, unknown>; surface?: string; subject_kind?: string }>("images.images.save_copy", "local_write", {
  title: "保存图片副本", description: "Save a copy of a generated image through a file intake provider in the current project.",
  scope: "project", audiences: ["user"], scheduling: "concurrent", subject_kinds: ["image"], result_subject: false, // The copy is the file provider's, and `id` is the job the picture came from.
  input_schema: saveCopyInput, output_schema: { type: "object", properties: { item: { type: "object" }, surface: { type: "string" }, subject_kind: { type: "string" } }, required: ["item"] },
  permissions: ["images:read"],
});

export const imagesActions = {
  // The person's own list: an Agent, a workflow or a client starts a job with the default model and is not shown what the person has set up.
  models: role(define<{ models: readonly ImageModel[] }>()("models.list", "生图模型列表", "List the image models saved in the model settings, whether each can be used now and which one is the default. Never an address or a key.", "query", "project", object({}), object({ models: array(modelSchema) }), ["model:read"], { audiences: ["user"] }), "models.list"),
  list: withResultItems(define<Page<ImageJob>>()("jobs.list", "生成记录", "Page through this project's generation jobs and saved copies, newest first, with their status, prompts and image records. A saved copy is not a new generation.", "query", "project", pageRequest, historyPage, ["images:read"], { subject_kinds: ["image_job"] }), { list: "items", id: "id" }),
  get: role(define<{ job: ImageJob }>()("jobs.get", "读取生图任务", "Check the current status and results of a single image generation job without calling the provider again. Read-only.", "query", "project", object({ id }), changed, ["images:read"], { subject_kinds: ["image_job"] }), "generations.get"),
  start: role(define<{ job: ImageJob }>()("jobs.start", "生成图片", "Start a persistent, metered job with the original prompt. Leave out model to use the person's default image model; name one only when the person gave its ids. Generation requires authorization and does not grant access to the model settings. Reuse request_id on retry and check images.jobs.get. Disconnecting does not cancel the job.", "local_write", "project", generateInput, changed, ["images:generate", "model:invoke", IMAGES_FILES_WRITE], { external: true, execution: { cost: "metered" }, subject_kinds: ["image_job"], invalidates: [] }), "generate"),
  cancel: define<{ job: ImageJob }>()("jobs.cancel", "停止本机等待", "Stop waiting locally for the current job without restarting it. The provider may still generate the image or charge for it.", "local_write", "project", object({ id }), changed, ["images:generate"], { subject_kinds: ["image_job"], invalidates: [], nothing_to_undo: true }),
  delete: define<{ deleted: true; job_id: string; deleted_at: number; title: string }>()("jobs.delete", "删除生成记录", "Delete a terminal job. images.jobs.restore brings it back within 30 days, with the job_id and deleted_at returned here; after that its local image files go too. Cancel a running job first.", "local_write", "project", object({ id }), object({ deleted: { const: true }, job_id: id, deleted_at: { type: "integer" }, title: text }), ["images:delete", "images:read", IMAGES_FILES_WRITE], { subject_kinds: ["image_job"], removes_subject: true, deletes: true, invalidates: IMAGE_JOB_TOPICS,
    undo: { capability_id: "images.jobs.restore", input: { id: "job_id", deleted_at: "deleted_at" } } }),
  restore: define<{ job: ImageJob }>()("jobs.restore", "撤销对生图记录的改动", "Take back a deletion with the deleted_at it returned, or an edit of a saved copy with the previous it returned. Refused when the job changed since. Calls no provider.", "local_write", "project", restoreInput, changed, ["images:read", "images:write"], { subject_kinds: ["image_job"], invalidates: [] }),
  image: role(define<{ base64: string; mime_type: string; filename: string }>()("images.read", "读取生成图片", "Read the generated image bytes as Base64, MIME type and file name from the saved job.", "query", "project", object({ id, image_id: id }), object({ base64: text, mime_type: mime, filename: text }), ["images:read"], { subject_kinds: ["image_job"] }), "image.read"),
  editCopy: define<{ job: ImageJob; update?: { id: string; revision: string; previous: { prompt: string; revision: string } } }>()("jobs.edit_copy", "编辑副本", "Update the prompt or caption of a saved copy (status saved). This does not generate an image or call the provider.", "local_write", "project", object({ id, prompt: id }),
    object({ job: jobSchema, update: object({ id, revision: id, previous }) }, ["job"]), ["images:read", "images:write"], {
      subject_kinds: ["image_job", "generated_image"], input_subject: { id: "id" },
      result_subject: { kind: "image_job", id: "update.id", revision: "update.revision" }, invalidates: [],
      undo: { capability_id: "images.jobs.restore", input: { id: "update.id", previous: "update.previous" } },
    }),
  saveCopy: saveCopyDef,
  backgroundTasks: imagesBackgroundTasks,
  searchEntries: imagesSearchActions.entries,
  directoryList: defineDirectoryListAction("images.directory.list", ["images:read"]),
  recentBlock: recentPicturesBlock,
  subject: imagesSearchActions.subject,
  files: imagesSearchActions.files,
  fileContent: imagesSearchActions.fileContent,
};
export const IMAGES_ACTION_PERMISSIONS = [...new Set([...Object.values(imagesActions), ...publicationActions].flatMap(d => d.action.permissions))];
export interface ImagesActionPorts { service(): ImagesService; directory?: PluginActionDirectory }

export function createImagesActionHandlers(ports: ImagesActionPorts): ActionHandlerBinding[] {
  return [
    bindActionHandler(imagesActions.models, () => ({ models: ports.service().listModels() })),
    bindActionHandler(imagesActions.list, (input, caller) => ports.service().historyPage(callerProject(caller), input)),
    bindActionHandler(imagesActions.recentBlock, (_input, caller) => recentPictures(ports.service().listJobs(callerProject(caller)))),
    bindActionHandler(imagesActions.backgroundTasks, (_, caller) => imagesBackgroundTasksOf(ports.service().listJobs(callerProject(caller)))),
    bindActionHandler(imagesActions.get, (input, caller) => ({ job: ports.service().getJob(callerProject(caller), input.id) })),
    bindActionHandler(imagesActions.start, async (input, caller) => ({ job: await ports.service().start(callerProject(caller), input, caller) }), {
      availability: (caller: ActionCallContext): ActionAvailability => {
        if (caller.audience === "user") return { available: true };
        return ports.service().canStartOrReplay(caller.project_id)
          ? { available: true }
          : { available: false, code: "actions.model_required", reason: "No usable image model", text_key: "images.error.service-required" };
      },
    }),
    bindActionHandler(imagesActions.cancel, async (input, caller) => ({ job: await ports.service().cancel(callerProject(caller), input.id, caller) })),
    bindActionHandler(imagesActions.delete, async (input, caller) => { const { job, deleted_at } = await ports.service().deleteJob(callerProject(caller), input.id, caller); return { deleted: true as const, job_id: job.id, deleted_at, title: job.prompt }; }),
    bindActionHandler(imagesActions.restore, async ({ id: jobId, deleted_at, previous }, caller) => ({ job: deleted_at !== undefined
      ? await ports.service().restoreJob(callerProject(caller), jobId, deleted_at, caller)
      : await ports.service().restoreCopy(jobId, previous!.prompt, job => revisionOf(job) === previous!.revision, caller) })),
    bindActionHandler(imagesActions.image, (input, caller) => {
      const img = ports.service().readImage(callerProject(caller), input.id, input.image_id);
      return { base64: img.bytes.toString("base64"), mime_type: img.mime, filename: img.filename };
    }),
    bindActionHandler(imagesActions.editCopy, async ({ id: copyId, prompt }, caller) => {
      const { job, before } = await ports.service().editCopy(copyId, prompt, caller), revision = revisionOf(job);
      return before === undefined ? { job } : { job, update: { id: job.id, revision, previous: { prompt: before, revision } } };
    }),
    bindActionHandler(imagesActions.saveCopy, async (input, caller) => {
      const img = ports.service().readImage(callerProject(caller), input.id, input.image_id);
      if (!ports.directory) throw new ActionError("actions.unavailable", "No action directory for saving an image copy", { text_key: "images.error.file-intake-unavailable" });
      const target = (await ports.directory.discover()).find(view => view.availability.available && isFileCopyIntakeAction(view.action));
      if (!target) throw new ActionError("actions.unavailable", "No available action accepts an image copy", { text_key: "images.error.file-intake-unavailable" });
      const filename = input.filename?.trim() ? input.filename.trim() : img.filename;
      const saved = await ports.directory.invoke<{ item: Record<string, unknown> }>(
        actionReferenceOf(target),
        { filename, mime: img.mime, bytes_base64: img.bytes.toString("base64") },
      );
      const href = target.action.result_view?.link?.href_template;
      const surface = (href ? new URL(href, "http://local").searchParams.get("openPlugin") : null)
        ?? target.provider.provider_id.replace(/^system\./, "");
      const subject_kind = target.action.subject_kinds[0];
      return {
        ...saved,
        ...(surface ? { surface } : {}),
        ...(subject_kind ? { subject_kind } : {}),
      };
    }),
    bindTitleDirectoryHandler(imagesActions.directoryList, caller => [{
      rows: ports.service().listJobs(callerProject(caller)).map(job => ({
        id: job.id, title: job.prompt, kind: "image_job", ...(job.status === "running" ? { state: job.status } : {}),
      })),
    }], { states: ["running"] }),
    ...createImagesSearchHandlers(ports.service),
  ];
}

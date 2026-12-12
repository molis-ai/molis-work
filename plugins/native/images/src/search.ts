import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, fileContentOf, searchText, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash } from "node:crypto";
import { IMAGES_PROJECT_PLUGIN_ID, pictureId, type GeneratedImage, type ImageJob } from "./contract.js";
import { imageExtensions } from "./portable-record.js";
import { imagesErrors } from "./error.js";
import type { ImagesService } from "./service.js";

const subjectReader = defineSubjectContextAction("images.subject.read", "image_job", "生图记录", ["images:read"]);
const searchKinds = [{ kind: "image_job", title: "生成记录", surface: IMAGES_PROJECT_PLUGIN_ID, glyph: "image" }];
const searchEntries = defineSearchEntriesAction("images.search.entries", searchKinds, "生图记录", ["images:read"]);

/** Images' part in the system search: this project's generation records by their description and model. Image bytes are not text. */
export const imagesSearchActions = {
  // The source announces its own changes (an empty policy), so the index trusts a listed revision until it is invalidated.
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each generated picture, previewed as itself. */
  files: defineFileEntriesAction("images.files.entries", [{ kind: "generated_image", title: "生成的图片", surface: IMAGES_PROJECT_PLUGIN_ID }], "生成的图片", ["images:read"]),
  fileContent: defineFileContentAction("images.files.content", [{ kind: "generated_image", title: "生成的图片", surface: IMAGES_PROJECT_PLUGIN_ID }], "生成的图片", ["images:read"]),
};
const revisionOf = (job: ImageJob) => job.status === "saved" ? createHash("sha256").update(job.prompt).digest("hex") : `${job.status}:${job.finished_at ?? ""}:${job.images.length}`;
const titleOf = (job: ImageJob) => searchText(job.prompt, 80) || "生成记录";
const pictureInfo = (job: ImageJob, image: GeneratedImage) => ({
  revision: image.id + ":" + image.byte_length + (job.status === "saved" ? ":" + revisionOf(job) : ""),
  title: titleOf(job) + (job.images.length > 1 ? " (" + (job.images.indexOf(image) + 1) + ")" : "") + "." + imageExtensions[image.mime_type],
});
const summaryOf = (job: ImageJob) => searchText([job.model, job.connection_name, job.size || job.aspect_ratio].filter(Boolean).join(" · "), 400);

export function createImagesSearchHandlers(service: () => ImagesService): ActionHandlerBinding[] {
  const project = (caller: ActionCallContext) => { if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目"); return caller.project_id; };
  return [
    bindSearchEntriesHandler(imagesSearchActions.entries, caller => service().listJobs(project(caller)).map(job => ({
      subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job), summary: summaryOf(job), updated_at: job.finished_at ?? job.created_at,
      content: "context" as const, open: { surface: IMAGES_PROJECT_PLUGIN_ID, id: job.id } }))),
    bindFileEntriesHandler(imagesSearchActions.files, caller => service().listJobs(project(caller)).flatMap(job => job.images.map(image => ({
      subject: { kind: "generated_image", id: pictureId(job, image) }, ...pictureInfo(job, image),
      folder: [job.model || "生成的图片"], media_type: image.mime_type, size: image.byte_length, updated_at: job.finished_at ?? job.created_at,
      open: { surface: IMAGES_PROJECT_PLUGIN_ID, id: job.id } })))),
    bindActionHandler(imagesSearchActions.fileContent, ({ subject }, caller) => {
      const { job, image, bytes, mime } = service().picture(project(caller), subject.id);
      return fileContentOf({ subject, ...pictureInfo(job, image), media_type: mime, bytes });
    }),
    bindActionHandler(imagesSearchActions.subject, (input, caller) => {
      let job: ImageJob;
      try { job = service().getJob(project(caller), input.subject_id); }
      catch (error) {
        if (/not_found/u.test(String((error as { code?: string })?.code ?? ""))) throw imagesErrors.not_found("生成记录已删除");
        throw error;
      }
      return subjectContextPage({ subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job), content: [job.prompt, summaryOf(job)].filter(Boolean).join("\n"),
        open: { surface: IMAGES_PROJECT_PLUGIN_ID, id: job.id } }, input, caller);
    }),
  ];
}

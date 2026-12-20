import { bindFileEntriesHandler, callerProject, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, fileContentOf, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { createHash } from "node:crypto";
import { IMAGES_PLUGIN_ID, type GeneratedImage, type ImageJob } from "./contract.js";
import { imageExtensions, pictureId } from "./portable-record.js";
import { imagesErrors } from "./error.js";
import type { ImagesService } from "./service.js";

const subjectReader = defineSubjectContextAction("images.subject.read", "image_job", "image generation record", ["images:read"]);
const searchKinds = [{ kind: "image_job", title: "Generation record", surface: IMAGES_PLUGIN_ID, glyph: "image" }];
const searchEntries = defineSearchEntriesAction("images.search.entries", searchKinds, "image generation records", ["images:read"]);

/** Images' part in the system search: this project's generation records by their description and model. Image bytes are not text. */
export const imagesSearchActions = {
  // The source announces its own changes (an empty policy), so the index trusts a listed revision until it is invalidated.
  entries: { ...searchEntries, action: { ...searchEntries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each generated picture, previewed as itself. */
  files: defineFileEntriesAction("images.files.entries", [{ kind: "generated_image", title: "Generated images", surface: IMAGES_PLUGIN_ID }], "Generated images", ["images:read"]),
  fileContent: defineFileContentAction("images.files.content", [{ kind: "generated_image", title: "Generated images", surface: IMAGES_PLUGIN_ID }], "Generated images", ["images:read"]),
};
const revisionOf = (job: ImageJob) => job.status === "saved" ? createHash("sha256").update(job.prompt).digest("hex") : `${job.status}:${job.finished_at ?? ""}:${job.images.length}`;
const titleOf = (job: ImageJob) => searchText(job.prompt, 80) || (tryUiText("images.search.record-title") ?? "Generation record");
const pictureInfo = (job: ImageJob, image: GeneratedImage) => ({
  revision: image.id + ":" + image.byte_length + (job.status === "saved" ? ":" + revisionOf(job) : ""),
  title: titleOf(job) + (job.images.length > 1 ? " (" + (job.images.indexOf(image) + 1) + ")" : "") + "." + imageExtensions[image.mime_type],
});
const summaryOf = (job: ImageJob) => searchText([job.model, job.connection_name, job.size || job.aspect_ratio].filter(Boolean).join(" · "), 400);

export function createImagesSearchHandlers(service: () => ImagesService): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(imagesSearchActions.entries, caller => service().listJobs(callerProject(caller)).map(job => ({
      subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job), summary: summaryOf(job), updated_at: job.finished_at ?? job.created_at,
      content: "context" as const, open: { surface: IMAGES_PLUGIN_ID, id: job.id } }))),
    bindFileEntriesHandler(imagesSearchActions.files, caller => service().listJobs(callerProject(caller)).flatMap(job => job.images.map(image => ({
      subject: { kind: "generated_image", id: pictureId(job, image) }, ...pictureInfo(job, image),
      folder: [job.model || (tryUiText("images.files.default-folder") ?? "Generated images")], media_type: image.mime_type, size: image.byte_length, updated_at: job.finished_at ?? job.created_at,
      open: { surface: IMAGES_PLUGIN_ID, id: job.id } })))),
    bindActionHandler(imagesSearchActions.fileContent, ({ subject }, caller) => {
      const { job, image, bytes, mime } = service().picture(callerProject(caller), subject.id);
      return fileContentOf({ subject, ...pictureInfo(job, image), media_type: mime, bytes });
    }),
    bindActionHandler(imagesSearchActions.subject, (input, caller) => {
      let job: ImageJob;
      try { job = service().getJob(callerProject(caller), input.subject_id); }
      catch (error) {
        if (/not_found/u.test(String((error as { code?: string })?.code ?? ""))) throw imagesErrors.not_found("Image job not found for subject", { key: "images.error.job-not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "image_job", id: job.id }, revision: revisionOf(job), title: titleOf(job), content: [job.prompt, summaryOf(job)].filter(Boolean).join("\n"),
        open: { surface: IMAGES_PLUGIN_ID, id: job.id } }, input, caller);
    }),
  ];
}

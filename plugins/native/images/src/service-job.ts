import { randomUUID } from "node:crypto";
import { createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl, PluginImageConnectionState } from "@molis-ai/molis-work-contracts/platform/plugin";
import { imageJobFailure, type GeneratedImage, type ImageJob, type ImageJobFailure } from "./contract.js";
import { imagesErrors, isImagesFailure } from "./error.js";
import { generateProviderImages } from "./providers.js";
import type { ImagesServiceOptions, ImagesControl } from "./service.js";
import { IMAGES_ASSETS } from "./owner-files.js";
import type { ImagesStore, StoredConnection } from "./store.js";

interface JobRun extends Pick<ImagesServiceOptions, "files" | "imageGeneration"> {
  job: ImageJob;
  staging: Set<string>;
  connection: StoredConnection;
  binding: PluginImageConnectionState;
  control: ImagesControl;
  /** Throws when the run is cancelled or the service is closing; it does not compare the connection's settings. */
  current(): void;
  /** Also throws when the service was deleted or its address, protocol or model changed: asked only until the request goes out. */
  unchanged(): void;
  read(): ImageJob;
  write<T>(control: ImagesControl, apply: (store: ImagesStore) => T): Promise<T>;
}

export async function runImageJob(run: JobRun): Promise<"recorded" | "interrupted"> {
  const { job, connection, control } = run;
  const staged: string[] = [];
  const target = { slot_id: connection.id, base_url: connection.base_url };
  let sent = false;
  const check = () => {
    control.signal?.throwIfAborted(); requireSynchronous(control.assert_authority_current?.()); run.current();
    if (!sent) run.unchanged();
    if (run.read().status !== "running") throw imagesErrors.cancelled("Image job is no longer running", { key: "images.status.cancelled" });
    const state = run.imageGeneration.inspect(target);
    if (!state.available || !run.binding.authorization_id || state.authorization_id !== run.binding.authorization_id) throw imagesErrors.connection_changed("Image job authorization is no longer active", { key: "images.error.account-disconnected" });
    if (!sent && state.revision !== run.binding.revision) throw imagesErrors.connection_changed("Image connection changed before dispatch", { key: "images.failure.connection_changed" });
  };
  const lifetime = createExecutionLifetime({ signal: control.signal, monitor: { intervalMs: 200, check } });
  const guarded: PluginExecutionControl = { ...control, signal: lifetime.signal, assert_authority_current: () => { lifetime.assertActive(); check(); },
    beforeEffect: async () => { lifetime.assertActive(); check(); await control.beforeEffect(); lifetime.assertActive(); check(); } };
  try {
    check();
    const images = await generateProviderImages({ ...target, expected_revision: run.binding.revision, protocol: connection.api_format,
      model: connection.model, prompt: job.prompt, ...(job.size ? { size: job.size } : {}), ...(job.aspect_ratio ? { aspect_ratio: job.aspect_ratio } : {}) },
      lifetime.signal, async (request, signal) => {
        check();
        sent = true;
        const result = await run.imageGeneration.generate(request, { signal });
        return result.images;
      });
    await guarded.beforeEffect();
    const saved: GeneratedImage[] = [];
    await run.files.write(writer => {
      for (const image of images) {
        const id = randomUUID(), extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[image.mime];
        const filename = `${id}.${extension}`;
        requireSynchronous(guarded.assert_authority_current?.());
        staged.push(filename);
        run.staging.add(filename);
        writer.writeFile(`${IMAGES_ASSETS}/${filename}`, image.bytes, "create");
        saved.push({ id, filename, mime_type: image.mime, byte_length: image.bytes.length });
      }
    });
    await run.write(guarded, store => store.finish(job.id, "succeeded", saved, ""));
  } catch (error) {
    // Revocation or cancellation also disallows writing a failure for the old run.
    try { await guarded.beforeEffect(); } catch { return "interrupted"; }
    await run.write(guarded, store => store.finish(job.id, "failed", [], failureReason(error)));
  } finally {
    for (const filename of staged) run.staging.delete(filename);
    lifetime.dispose();
  }
  // Unreferenced files from a partial write are reclaimed during the next authorized plugin start.
  return "recorded";
}

/** Why the run failed, as a reason code the page and the task row put into words; the failure's own message is never stored. */
function failureReason(error: unknown): ImageJobFailure {
  const code = error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : "";
  if (error && typeof error === "object" && "kind" in error && error.kind === "timeout") return "timeout";
  if (code === "host.image_provider_failed") return "provider_failed";
  if (code === "host.image_runtime_unavailable") return "runtime_unavailable";
  if (isImagesFailure(error)) return imageJobFailure(code.slice("images.".length)) || "failed";
  return "failed";
}

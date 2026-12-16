import { agentErrors } from "../errors.js";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExactRef, Runtime } from "@prologue/sdk";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES } from "@molis-ai/molis-work-contracts/services/materials";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { type PrologueRuntimePort } from "./prologue.js";

/** The name a picture has while it is taken in (`<uuid>.img`): only such files are cleared from the intake directory. */

/**
 * Pictures a Run shows the model: taken in through the Host's private intake directory (authorized once, on first use, emptied at
 * once) and let go when the Run is over. The picture itself stays the caller's conversation attachment, read again for every Run.
 */
export function createPrologueImageIntake(runtime: Runtime, storageRoot: string | undefined, itemMaxBytes: number): NonNullable<PrologueRuntimePort["images"]> {
  // One picture is one batch of one, so the runtime refuses it either for all it already holds (every Run's pictures together,
  // its own code) or for its own size; any other refusal is passed on as it came.
  const refusal = (error: unknown, input: { bytes: Uint8Array; name: string }) => {
    const reason = refusedFor(error);
    if (reason?.code === "RESOURCE_CAPACITY_FULL") return agentErrors.images_over_runtime_total("Image intake exceeds total resource capacity", { key: "common.error.images-over-runtime-total" }, { reason: reason.message, image: input.name });
    if (reason?.code === "RESOURCE_LIMIT_EXCEEDED" && input.bytes.byteLength > itemMaxBytes) return agentErrors.image_over_runtime_size("Image exceeds the per-item byte limit", { key: "common.error.image-over-runtime-size" }, { reason: reason.message, image: input.name });
    return error;
  };
  let intakeRoot: Promise<{ path: string; ref: ExactRef<"authorized-root"> }> | undefined;
  return {
    intake: async input => {
      // The runtime takes files in only from an authorized directory: a private one of the Host's, emptied at once. It sits beside
      // the runtime's store, never inside it: the runtime refuses to authorize any path within its own store.
      // A directory already there is taken only as a real directory of this user's (never through a link), made private again,
      // and emptied of the pictures a crash left behind. A failure is not remembered: the next picture tries again.
      const dir = await (intakeRoot ??= (async () => {
        const where = storageRoot ? path.join(path.dirname(path.resolve(storageRoot)), "agent-image-intake") : await mkdtemp(path.join(tmpdir(), "molis-image-intake-"));
        await mkdir(where, { recursive: true, mode: 0o700 });
        const found = await lstat(where);
        if (!found.isDirectory() || found.isSymbolicLink() || (process.getuid && found.uid !== process.getuid())) throw agentErrors.capability_unavailable("Image intake directory is unsafe or unavailable", { key: "common.error.invalid" });
        await chmod(where, 0o700);
        for (const left of await readdir(where)) if (left.endsWith(".img") && isUuid(left.slice(0, -".img".length))) await rm(path.join(where, left), { force: true });
        const canonical = await realpath(where);
        return { path: canonical, ref: (await runtime.workspace.authorize({ path: canonical })).ref };
      })().catch((error: unknown) => {
        intakeRoot = undefined;
        throw error;
      }));
      const file = `${randomUUID()}.img`;
      await writeFile(path.join(dir.path, file), input.bytes, { mode: 0o600 });
      try {
        const batch = runtime.beginIntake(dir.ref);
        try {
          const item = await batch.add(file, input.name || "image");
          if (!item.mediaType || !(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(item.mediaType)) throw agentErrors.capability_unavailable("Unsupported image media type", { key: "workbench.assistant-attachments.only-png-jpeg-gif-web-p-images-can" });
          await batch.publish();
          return { resource: { id: item.ref.id, revision: item.ref.revision }, media_type: item.mediaType };
        } catch (error) { await batch.cancel(); throw refusal(error, input); }
      } finally { await rm(path.join(dir.path, file), { force: true }); }
    },
    release: async resource => { await runtime.resources.revoke({ kind: "resource", id: resource.id, revision: resource.revision } as ExactRef<"resource">); },
  };
}

/** The runtime's refusal of what it would hold: the shared pool is full, or one item or batch is over its own limit. */
function refusedFor(error: unknown): { code: "RESOURCE_CAPACITY_FULL" | "RESOURCE_LIMIT_EXCEEDED"; message: string } | null {
  if (typeof error !== "object" || error === null) return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (code === "RESOURCE_CAPACITY_FULL" || code === "RESOURCE_LIMIT_EXCEEDED") && typeof message === "string" ? { code, message } : null;
}
